import { sha256, validateCanvas } from './archive.js';
import type { Database } from './note.js';
import { isId } from './taskModel.js';
import { sharedEntry, sources, type Entry, type SharedNote, type SharedRequest, type SharedTarget }
  from './sharedEntry.js';
import type { Card } from './taskModel.js';

export type Role = 'view' | 'edit';
export type Grant = { handle: string; role: Role; recipient: number; state: 'invited' | 'accepted' | 'active';
  expires: number };
export type Invitation = { owner: number; kind: Entry['kind']; role: Role; expires: number };
export type SharedItem = SharedTarget & { role: Role; title: string | null; revision: number };
export type ShareRequest =
  | SharedRequest
  | { action: 'incoming' }
  | { action: 'inspect' | 'accept'; token: string }
  | Entry & { action: 'manage' }
  | Entry & { action: 'invite'; revision: number; recipient: number; role: Role }
  | Entry & { action: 'approve' | 'revoke'; recipient: number; handle: string };
export type ShareResult = {
  revision?: number;
  note?: SharedNote;
  task?: Card;
  me?: number;
  items?: SharedItem[];
  waiting?: Invitation[];
  grants?: Grant[];
  token?: string;
  handle?: string;
  invitation?: Invitation;
  ok?: true;
  error?: 'unavailable' | 'duplicate' | 'conflict' | 'invalid';
};

const unavailable = { error: 'unavailable' } as const;

// Test the epoch on the live parent, including in the mutation itself. Restoring a row never restores grants.
const liveEntry = sources.map(({ kind, table, live }) =>
  `(s.kind='${kind}' AND EXISTS (SELECT 1 FROM ${table} e WHERE e.owner=s.owner AND e.id=s.entry
    AND e.${live} AND coalesce(e.share_epoch,0)=s.epoch))`).join(' OR ');

const incoming = sources.map(({ kind, table, live }) =>
  `SELECT s.owner,s.kind,s.handle,s.role,e.id,e.title,e.revision,e.updated
    FROM entry_shares s JOIN ${table} e ON e.owner=s.owner AND e.id=s.entry
    WHERE s.recipient=:actor AND s.kind='${kind}' AND s.state='active' AND e.${live}
      AND coalesce(e.share_epoch,0)=s.epoch`).join(' UNION ALL ');

export async function sharing(db: Database, actor: number, input: ShareRequest): Promise<ShareResult> {
  if (!Number.isSafeInteger(actor) || actor <= 0 || !input || typeof input !== 'object') return unavailable;
  if (input.action === 'open' || input.action === 'saveNote' || input.action === 'saveTask') {
    return sharedEntry(db, actor, input);
  }
  if (input.action === 'incoming') {
    const waiting = await db.all(`SELECT owner,kind,role,expires FROM entry_shares s
      WHERE recipient=:actor AND state='accepted' AND expires>:now AND (${liveEntry}) ORDER BY expires DESC`,
      { ':actor': actor, ':now': Date.now() }) as Invitation[];
    const items = await db.all(incoming + ' ORDER BY updated DESC', { ':actor': actor }) as SharedItem[];
    return { me: actor, items, waiting };
  }
  if (input.action === 'inspect' || input.action === 'accept') {
    if (typeof input.token !== 'string' || !/^[a-f0-9]{64}$/.test(input.token)) return unavailable;
    const params = { ':actor': actor, ':digest': await sha256(input.token), ':now': Date.now() };
    const pending = `recipient=:actor AND digest=:digest AND state='invited' AND expires>:now AND (${liveEntry})`;
    if (input.action === 'inspect') {
      const invitation = await db.get(`SELECT owner,kind,role,expires FROM entry_shares s WHERE ${pending}`,
        params) as Invitation | null;
      return invitation ? { invitation } : unavailable;
    }
    const result = await db.run(`UPDATE entry_shares AS s SET state='accepted',digest=NULL WHERE ${pending}`, params);
    return result.rowsAffected === 1 ? { ok: true } : unavailable;
  }
  if (!('kind' in input) || typeof input.id !== 'string' || !/^[\w-]{1,128}$/.test(input.id)) return unavailable;
  const source = sources.find(s => s.kind === input.kind);
  if (!source) return unavailable;
  const { kind, table, live } = source;
  const target = { ':owner': actor, ':kind': kind, ':id': input.id };
  const match = 's.owner=:owner AND s.kind=:kind AND s.entry=:id';
  if (input.action === 'manage') {
    const grants = await db.all(`SELECT recipient,handle,role,state,expires FROM entry_shares s
      WHERE ${match} AND (s.state='active' OR expires>:now) AND (${liveEntry})
      ORDER BY state='accepted' DESC, expires DESC`,
      { ...target, ':now': Date.now() }) as Grant[];
    return { grants };
  }
  const { recipient } = input;
  if (!Number.isSafeInteger(recipient) || recipient <= 0 || recipient === actor) return unavailable;
  const params = { ...target, ':recipient': recipient };
  if (input.action === 'invite') {
    if ((input.role !== 'edit' && input.role !== 'view') || !Number.isSafeInteger(input.revision)) return unavailable;
    if (kind !== 'task') {
      const row = await db.get(`SELECT content FROM ${table}
        WHERE owner=:owner AND id=:id AND ${live} AND revision=:revision`,
        { ':owner': actor, ':id': input.id, ':revision': input.revision }) as { content: string } | null;
      if (!row) return unavailable;
      try { validateCanvas(row.content, true); } catch { return { error: 'invalid' }; }
    }
    const token = (crypto.randomUUID() + crypto.randomUUID()).replaceAll('-', '');
    const handle = crypto.randomUUID();
    const digest = await sha256(token);
    const now = Date.now();
    const result = await db.run(`INSERT INTO entry_shares
        (recipient,owner,kind,entry,epoch,handle,role,state,digest,expires)
      SELECT :recipient,:owner,:kind,:id,coalesce(share_epoch,0),:handle,:role,'invited',:digest,:expires
      FROM ${table} WHERE owner=:owner AND id=:id AND ${live} AND revision=:revision
      ON CONFLICT(recipient,owner,kind,entry) DO UPDATE SET epoch=excluded.epoch,handle=excluded.handle,
        role=excluded.role,state='invited',digest=excluded.digest,expires=excluded.expires
      WHERE epoch<>excluded.epoch OR (state<>'active' AND expires<=:now)`,
      { ...params, ':revision': input.revision, ':handle': handle, ':role': input.role, ':digest': digest,
        ':expires': now + 86400000, ':now': now });
    return result.rowsAffected === 1 ? { token, handle } : { error: 'duplicate' };
  }
  if (!isId(input.handle)) return unavailable;
  const key = `${match} AND s.recipient=:recipient AND s.handle=:handle`;
  const identity = { ...params, ':handle': input.handle };
  if (input.action === 'approve') {
    const result = await db.run(`UPDATE entry_shares AS s SET state='active'
      WHERE ${key} AND state='accepted' AND expires>:now AND (${liveEntry})`, { ...identity, ':now': Date.now() });
    return result.rowsAffected === 1 ? { ok: true } : unavailable;
  }
  if (input.action !== 'revoke') return unavailable;
  const result = await db.run(`DELETE FROM entry_shares AS s WHERE ${key}`, identity);
  return result.rowsAffected === 1 ? { ok: true } : unavailable;
}

export async function purgeShares(db: Database) {
  await db.run(`DELETE FROM entry_shares AS s WHERE (state<>'active' AND expires<=:now)
    OR NOT (${liveEntry})`, { ':now': Date.now() });
}