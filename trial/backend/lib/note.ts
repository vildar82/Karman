import { unlinkDeletedNote } from './tasks.js';
import { matches } from './search.js';

type Params = Record<string, string | number>;
export interface Database {
  all(query: string, params: Params): Promise<unknown[]>;
  get(query: string, params: Params): Promise<unknown>;
  run(query: string, params: Params): Promise<{ rowsAffected: number }>;
}

export type Request =
  | { action: 'list'; query?: string; first?: string; untitled?: string }
  | { action: 'delete'; legacy: boolean; id: string; revision: number }
  | { action: 'load'; id?: string }
  | { action: 'open'; id: string }
  | { action: 'save' | 'put' | 'updateFirst'; id: string; revision: number; content: string; title?: string };

export async function note(db: Database, owner: number, input: Request) {
  if (!Number.isSafeInteger(owner) || owner <= 0) throw Error('Invalid user');
  if (input.action === 'list') {
    const query = input.query?.trim() ?? '';
    const data = query ? ', content' : '';
    const rows = await db.all(
      `SELECT id, title, legacy, revision${data} FROM (
         SELECT id, title, 1 AS legacy, updated, revision${data}
         FROM trial_notes WHERE owner = :owner AND deleted IS NULL
         UNION ALL
         SELECT id, title, 0 AS legacy, updated, revision${data}
         FROM notes WHERE owner = :owner AND deleted IS NULL
       ) ORDER BY updated DESC, legacy, id`, { ':owner': owner });
    if (!query) return rows;
    return rows.flatMap(item => {
      const { content, ...entry } = item as {
        id: string; title: string | null; legacy: number; revision: number; content: string;
      };
      const title = (entry.title ?? input.first) || input.untitled || '';
      return matches(query, title, JSON.parse(content).elements) ? [entry] : [];
    });
  }
  if (input.action === 'delete') {
    if (typeof input.legacy !== 'boolean' || typeof input.id !== 'string' || !Number.isSafeInteger(input.revision)) {
      throw Error('Invalid deletion');
    }
    // Reserve the key against replay of a delayed create request, without keeping the document.
    const table = input.legacy ? 'trial_notes' : 'notes';
    const result = await db.run(
      `UPDATE ${table} SET deleted = 1, content = '', title = '', revision = revision + 1
       WHERE owner = :owner AND id = :id AND revision = :revision AND deleted IS NULL`,
      { ':owner': owner, ':id': input.id, ':revision': input.revision });
    if (result.rowsAffected !== 1) return { conflict: true };
    await unlinkDeletedNote(db, owner, (input.legacy ? 'first:' : 'note:') + input.id);
    return { deleted: true };
  }
  if (input.action === 'open') {
    return db.get(
      'SELECT id, title, revision, content FROM notes WHERE owner = :owner AND id = :id AND deleted IS NULL',
      { ':owner': owner, ':id': input.id });
  }
  if (input.action === 'load') {
    return db.get(
      `SELECT id, title, revision, content FROM trial_notes
       WHERE owner = :owner AND (:id = '' OR id = :id) AND deleted IS NULL`,
      { ':owner': owner, ':id': input.id ?? '' });
  }
  const { id, revision, content } = input;
  if ((input.action !== 'save' && input.action !== 'put' && input.action !== 'updateFirst')
    || typeof id !== 'string' || !id || typeof content !== 'string'
    || !Number.isSafeInteger(revision) || revision < 0) throw Error('Invalid request');
  const document = JSON.parse(content);
  if (document.version !== 1 || !Array.isArray(document.elements)) throw Error('Invalid document');

  const params = { ':owner': owner, ':id': id, ':content': content };
  if (input.action !== 'save') {
    if (typeof input.title !== 'string' || input.title.length > 120) throw Error('Invalid title');
    if (input.action === 'updateFirst') {
      const result = await db.run(
        `UPDATE trial_notes SET content = :content, title = :title, updated = :updated, revision = revision + 1
         WHERE owner = :owner AND id = :id AND revision = :revision AND deleted IS NULL`,
        { ...params, ':title': input.title, ':revision': revision, ':updated': Date.now() });
      return result.rowsAffected === 1 ? { id, revision: revision + 1 } : { conflict: true };
    }
    const values = { ...params, ':title': input.title, ':updated': Date.now() };
    const result = revision === 0
      ? await db.run(
        `INSERT INTO notes (owner,id,title,revision,content,updated)
         VALUES (:owner,:id,:title,1,:content,:updated) ON CONFLICT DO NOTHING`, values)
      : await db.run(
        `UPDATE notes SET content = :content, title = :title, updated = :updated, revision = revision + 1
         WHERE owner = :owner AND id = :id AND revision = :revision AND deleted IS NULL`,
        { ...values, ':revision': revision });
    return result.rowsAffected === 1 ? { id, revision: revision + 1 } : { conflict: true };
  }

  // Old clients send a hard-coded title. Never let them overwrite a rename.
  const result = revision === 0
    ? await db.run(
      'INSERT INTO trial_notes (owner,id,revision,content,updated) VALUES (:owner,:id,1,:content,:updated) ' +
      'ON CONFLICT DO NOTHING', { ...params, ':updated': Date.now() })
    : await db.run(
      'UPDATE trial_notes SET content = :content, updated = :updated, revision = revision + 1 ' +
      'WHERE owner = :owner AND id = :id AND revision = :revision AND deleted IS NULL',
      { ...params, ':revision': revision, ':updated': Date.now() });
  return result.rowsAffected === 1 ? { id, revision: revision + 1 } : { conflict: true };
}