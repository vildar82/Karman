import { decode, maxUpload, pageSize, sha256 } from './archive.js';
import { restore } from './restore.js';
import type { BackupRequest, Page, Snapshot } from './archive.js';
import type { Database } from './note.js';
import { isId, retention } from './taskModel.js';

const uploadLifetime = 15 * 60000;
const live = "owner = :owner AND id = :id AND created > :cutoff";
const visible = "digest <> '' AND id NOT LIKE 'u:%'";
const chunk = `SELECT id, created, digest, substr(payload,:offset+1,:size) AS part,
  CASE WHEN length(payload) > :offset+:size THEN :offset+:size END AS next
  FROM snapshots WHERE ${live}`;

function scope(owner: number, id: string) {
  return { ':owner': owner, ':id': id, ':cutoff': Date.now() - (id.startsWith('u:') ? uploadLifetime : retention) };
}

async function read(db: Database, owner: number, id: string, offset: number, sealed: boolean) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error('Invalid offset');
  // Internal reads can fit 250k Unicode scalars even at four bytes each. Keep the Mini App protocol unchanged.
  const row = await db.get(chunk + (sealed ? ' AND ' + visible : ''),
    { ...scope(owner, id), ':offset': offset, ':size': sealed ? pageSize : 250000 }) as Page | null;
  if (!row?.part) throw Error('Unavailable');
  return row;
}

async function load(db: Database, owner: number, id: string) {
  const first = await read(db, owner, id, 0, false);
  let { part: payload, next } = first;
  while (next !== null) {
    const page = await read(db, owner, id, next, false);
    if (page.created !== first.created) throw Error('Changed');
    payload += page.part;
    next = page.next;
  }
  return { payload, created: first.created, digest: first.digest };
}

// Capture all three tables in one SQLite statement. Do not copy managed bots or operation tokens.
// Deleted rows have their own trash deadline. Only links visible at capture time are included.
const filePatch = "CASE WHEN files IS NULL THEN '{}' ELSE json_object('files',json(files)) END";
const capture = `INSERT INTO snapshots (owner,id,created,digest,payload)
  SELECT :owner,:id,:now,'',json_object('version',CASE WHEN EXISTS (
    SELECT 1 FROM task_cards WHERE owner=:owner AND deleted=0
      AND (json_extract(details,'$.repeat') IS NOT NULL OR json_extract(details,'$.nextId') IS NOT NULL)
  ) THEN 4 WHEN EXISTS (
    SELECT 1 FROM task_cards WHERE owner=:owner AND deleted=0 AND files IS NOT NULL
    UNION ALL SELECT 1 FROM notes WHERE owner=:owner AND deleted IS NULL AND files IS NOT NULL
    UNION ALL SELECT 1 FROM trial_notes WHERE owner=:owner AND deleted IS NULL AND files IS NOT NULL
  ) THEN 3 WHEN EXISTS (
    SELECT 1 FROM task_cards WHERE owner=:owner AND deleted=0 AND json_extract(details,'$.dueAt') IS NOT NULL
  ) THEN 2 ELSE 1 END,'created',CAST(:now AS INTEGER),'account',:account,
    'notes',json((SELECT json_group_array(json_patch(json_object('key',key,'title',title,'revision',revision,
      'updated',updated,'content',content),${filePatch})) FROM (
      SELECT 'first:' || id AS key,title,revision,updated,content,files FROM trial_notes
        WHERE owner=:owner AND deleted IS NULL
      UNION ALL SELECT 'note:' || id,title,revision,updated,content,files FROM notes
        WHERE owner=:owner AND deleted IS NULL ORDER BY key))),
    'tasks',json((SELECT json_group_array(json_patch(json_object('id',id,'number',number,'title',title,
      'project',project,'status',status,'details',details,'revision',revision,'updated',updated,
      'links',json((SELECT json_group_array(json(value)) FROM json_each(c.links)
        WHERE json_extract(value,'$.key') IN (
          SELECT 'first:' || id FROM trial_notes WHERE owner=:owner AND deleted IS NULL
          UNION ALL SELECT 'note:' || id FROM notes WHERE owner=:owner AND deleted IS NULL)))),${filePatch}))
      FROM (SELECT * FROM task_cards WHERE owner=:owner AND deleted=0 ORDER BY number) c)))
  WHERE :daily=1 OR (SELECT COUNT(*) FROM snapshots WHERE owner=:owner AND id LIKE 'm:%'
    AND created>:cutoff) < 30
  ON CONFLICT DO NOTHING`;

async function create(db: Database, owner: number, id: string) {
  const now = Date.now();
  const params = scope(owner, id);
  await db.run(capture, { ...params, ':now': now, ':daily': Number(id.startsWith('d:')),
    ':account': await sha256(owner + ':' + now) });
  const { payload, created, digest: saved } = await load(db, owner, id);
  const digest = saved || await sha256(payload);
  try {
    const data = await decode(payload, digest);
    if (data.created !== created || data.account !== await sha256(owner + ':' + created)) throw Error('Invalid');
  } catch {
    // A corrected source must be eligible on the next tick. Never remove a sealed snapshot.
    await db.run(`DELETE FROM snapshots WHERE ${live} AND created=:created AND digest=''`,
      { ...params, ':created': created });
    throw Error('Invalid snapshot');
  }
  if (!saved) {
    const result = await db.run(`UPDATE snapshots SET digest=:digest WHERE ${live} AND created=:created AND digest=''`,
      { ...params, ':digest': digest, ':created': created });
    if (!result.rowsAffected && !await db.get(`SELECT 1 FROM snapshots WHERE ${live} AND digest=:digest`,
      { ...params, ':digest': digest })) throw Error('Unconfirmed');
  }
  return { id, created, digest };
}

export async function dailyBackup(db: Database, after = 0) {
  const now = Date.now();
  const id = 'd:' + new Date(now).toISOString().slice(0, 10);
  await db.run(`DELETE FROM snapshots WHERE created <= :cutoff
    OR (id LIKE 'u:%' AND created <= :upload)`,
    { ':cutoff': now - retention, ':upload': now - uploadLifetime });
  const due = await db.all(`SELECT owner FROM (
    SELECT owner FROM trial_notes WHERE deleted IS NULL UNION SELECT owner FROM notes WHERE deleted IS NULL
    UNION SELECT owner FROM task_cards WHERE deleted=0) a
    WHERE owner>:after AND NOT EXISTS (
      SELECT 1 FROM snapshots s WHERE s.owner=a.owner AND id=:id AND digest<>'')
    ORDER BY owner LIMIT 10`, { ':after': after, ':id': id }) as { owner: number }[];
  let failed = 0;
  for (const row of due) {
    try { await create(db, row.owner, id); }
    catch { failed++; }
    if (Date.now() - now >= 1200 && row !== due.at(-1)) return { failed, next: row.owner };
  }
  return { failed, next: due.length === 10 ? due[9].owner : null };
}

async function upload(db: Database, owner: number, input: Extract<BackupRequest, { action: 'upload' }>) {
  const { offset, part, digest } = input;
  if (!Number.isSafeInteger(offset) || offset < 0 || typeof part !== 'string' ||
    !part || part.length > pageSize * 2 || part.includes('\0')) throw Error('Invalid upload');
  const id = 'u:' + digest;
  const params = scope(owner, id);
  if (!offset) {
    await db.run(`DELETE FROM snapshots WHERE owner=:owner AND id LIKE 'u:%'`, { ':owner': owner });
    await db.run(`INSERT INTO snapshots (owner,id,created,digest,payload) VALUES (:owner,:id,:now,'',:part)`,
      { ':owner': owner, ':id': id, ':now': Date.now(), ':part': part });
  } else {
    const write = await db.run(`UPDATE snapshots SET payload=payload || :part WHERE ${live} AND digest=''
      AND length(payload)=:offset AND length(CAST(payload AS BLOB))+length(CAST(:part AS BLOB))<=:max`,
      { ...params, ':part': part, ':offset': offset, ':max': maxUpload });
    if (!write.rowsAffected) throw Error('Interrupted upload');
  }
  return { next: offset + Array.from(part).length };
}

export function backups(db: Database, owner: number, input: { action: 'list' }): Promise<Snapshot[]>;
export function backups(db: Database, owner: number, input: BackupRequest): Promise<unknown>;
export async function backups(db: Database, owner: number, input: BackupRequest) {
  if (!Number.isSafeInteger(owner) || owner <= 0) throw Error('Invalid owner');
  if (input.action === 'list') {
    return await db.all(`SELECT id,created,digest FROM snapshots WHERE owner=:owner
      AND created>:cutoff AND ${visible} ORDER BY created DESC`,
      { ':owner': owner, ':cutoff': Date.now() - retention }) as Snapshot[];
  }
  if (input.action === 'create' && isId(input.id)) return create(db, owner, 'm:' + input.id);
  if (input.action === 'read') return read(db, owner, input.id, input.offset, true);
  if ((input.action === 'upload' || input.action === 'restore') &&
      typeof input.digest === 'string' && /^[a-f0-9]{64}$/.test(input.digest)) {
    if (input.action === 'upload') return upload(db, owner, input);
    const { id, digest, language } = input;
    const file = id === 'u:' + digest;
    const row = await load(db, owner, id);
    if (row.digest !== digest && !(file && !row.digest)) throw Error('Changed');
    const data = await decode(row.payload, digest);
    if (data.account !== await sha256(owner + ':' + data.created) ||
      (!file && data.created !== row.created)) throw Error('Invalid owner or date');
    const params = scope(owner, id);
    if (!row.digest) {
      const result = await db.run(`UPDATE snapshots SET digest=:digest WHERE ${live}
        AND digest='' AND created=:created AND length(payload)=:size`,
        { ...params, ':digest': digest, ':created': row.created, ':size': Array.from(row.payload).length });
      if (!result.rowsAffected) throw Error('Changed');
    }
    return restore(db, data, owner, id, digest, params[':cutoff'], language);
  }
  throw Error('Invalid request');
}