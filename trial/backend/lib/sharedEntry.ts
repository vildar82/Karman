import { validateCanvas } from './archive.js';
import type { Database } from './note.js';
import type { ShareResult } from './sharing.js';
import { isId, prepare, type Card, type Fields, type StoredCard } from './taskModel.js';

export const sources = [
  { kind: 'first', table: 'trial_notes', live: 'deleted IS NULL' },
  { kind: 'note', table: 'notes', live: 'deleted IS NULL' },
  { kind: 'task', table: 'task_cards', live: 'deleted=0' },
] as const;

export type Entry = { kind: typeof sources[number]['kind']; id: string };
export type Access = { owner: number; handle: string };
export type SharedTarget = Entry & Access;
export type SharedNote = { id: string; title: string | null; revision: number; content: string };
export type SharedFields = Pick<Fields, 'title' | 'project' | 'description' | 'proof' | 'milestones'>;
export type SharedRequest = SharedTarget & (
  | { action: 'open' }
  | { action: 'saveNote'; revision: number; title: string; content: string }
  | { action: 'saveTask'; revision: number; fields: SharedFields }
);

const unavailable = { error: 'unavailable' } as const;
const invalid = { error: 'invalid' } as const;
const conflict = { error: 'conflict' } as const;

// This predicate belongs inside each SELECT/UPDATE, including every attachment chunk.
export function sharedScope(actor: number, entry: Entry, access: Access, edit = false) {
  const source = sources.find(s => s.kind === entry.kind);
  if (!source || !access || !isId(access.handle) || !Number.isSafeInteger(access.owner) || access.owner <= 0 ||
      !Number.isSafeInteger(actor) || actor <= 0 || typeof entry.id !== 'string' ||
      !/^[\w-]{1,128}$/.test(entry.id)) return;
  const { table, live, kind } = source;
  const where = `owner=:owner AND id=:id AND ${live} AND EXISTS (
    SELECT 1 FROM entry_shares s WHERE s.recipient=:actor AND s.owner=:owner AND s.kind='${kind}'
      AND s.entry=:id AND s.handle=:handle AND s.epoch=coalesce(${table}.share_epoch,0)
      AND s.state='active' AND s.role ${edit ? "='edit'" : "IN ('view','edit')"})`;
  const params = { ':owner': access.owner, ':id': entry.id, ':actor': actor, ':handle': access.handle };
  return { table, where, params };
}

type Row = Pick<Card, 'id' | 'number' | 'revision' | 'title' | 'project' | 'status' | 'updated'> & { details: string };

function visibleTask({ details, ...row }: Row): Card {
  const { created, completed, description, proof, milestones, history, dueAt, repeat } = JSON.parse(details);
  return { ...row, created, completed, description, proof, milestones, history, dueAt, repeat, links: [] };
}

export async function sharedEntry(db: Database, actor: number, input: SharedRequest): Promise<ShareResult> {
  const scope = sharedScope(actor, input, input, input.action !== 'open');
  if (!scope) return unavailable;
  const { where, table, params } = scope;
  if (input.action !== 'open' && (!Number.isSafeInteger(input.revision) || input.revision < 1)) return invalid;
  const now = Date.now();
  if (table === 'task_cards') {
    if (input.action === 'saveNote') return unavailable;
    const row = await db.get(`SELECT id,number,title,project,status,updated,revision,details
      FROM task_cards WHERE ${where}`, params) as Row | null;
    if (!row) return unavailable;
    if (input.action === 'open') return { task: visibleTask(row) };
    if (!input.fields ||
        Object.keys(input.fields).sort().join(',') !== 'description,milestones,project,proof,title') return invalid;
    if (row.revision !== input.revision) return conflict;
    // Keep the owner's links, delivery, schedule and status untouched, including the successor of a series.
    const details = JSON.parse(row.details);
    const current: StoredCard = { ...visibleTask(row), ...details, operation: '', deleted: false };
    const card = prepare({ action: 'edit', id: row.id, revision: input.revision, operation: crypto.randomUUID(),
      fields: { ...input.fields, status: row.status } }, current, now);
    if ('ok' in card) return invalid;
    const { description, proof, milestones, history } = card;
    const updated = JSON.stringify({ ...details, description, proof, milestones, history });
    const result = await db.run(`UPDATE task_cards SET revision=revision+1,operation='',updated=:now,
      title=:title,project=:project,details=:details WHERE ${where} AND revision=:revision`, {
      ...params, ':revision': input.revision, ':title': card.title, ':project': card.project, ':now': card.updated,
      ':details': updated,
    });
    if (result.rowsAffected === 1) {
      const { title, project, revision } = card;
      const task = visibleTask({ ...row, title, project, revision, updated: card.updated, details: updated });
      return { revision, task };
    }
  } else {
    if (input.action === 'open') {
      const note = await db.get(`SELECT id,title,revision,content FROM ${table} WHERE ${where}`,
        params) as SharedNote | null;
      if (!note) return unavailable;
      try { validateCanvas(note.content, true); } catch { return invalid; }
      return { note };
    }
    if (input.action !== 'saveNote' || typeof input.title !== 'string' || input.title.length > 120 ||
        typeof input.content !== 'string') return invalid;
    try { validateCanvas(input.content, true); } catch { return invalid; }
    const result = await db.run(`UPDATE ${table} SET revision=revision+1,updated=:now,title=:title,content=:content
      WHERE ${where} AND revision=:revision`, {
      ...params, ':revision': input.revision, ':title': input.title, ':content': input.content, ':now': now,
    });
    if (result.rowsAffected === 1) return { revision: input.revision + 1 };
  }
  return await db.get(`SELECT 1 FROM ${table} WHERE ${where}`, params) ? conflict : unavailable;
}