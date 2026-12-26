type Params = Record<string, string | number>;
export interface Database {
  all(query: string, params: Params): Promise<unknown[]>;
  get(query: string, params: Params): Promise<unknown>;
  run(query: string, params: Params): Promise<{ rowsAffected: number }>;
}

export type Request =
  | { action: 'list' }
  | { action: 'load'; id?: string }
  | { action: 'open'; id: string }
  | { action: 'save' | 'put' | 'updateFirst'; id: string; revision: number; content: string; title?: string };

export async function note(db: Database, owner: number, input: Request) {
  if (!Number.isSafeInteger(owner) || owner <= 0) throw Error('Invalid user');
  if (input.action === 'list') {
    return db.all(
      `SELECT id, title, legacy FROM (
         SELECT id, title, 1 AS legacy, 0 AS updated FROM trial_notes WHERE owner = :owner
         UNION ALL
         SELECT id, title, 0 AS legacy, updated FROM notes WHERE owner = :owner
       ) ORDER BY legacy DESC, updated DESC, id`, { ':owner': owner });
  }
  if (input.action === 'open') {
    return db.get('SELECT id, title, revision, content FROM notes WHERE owner = :owner AND id = :id',
      { ':owner': owner, ':id': input.id });
  }
  if (input.action === 'load') {
    return db.get(
      "SELECT id, title, revision, content FROM trial_notes WHERE owner = :owner AND (:id = '' OR id = :id)",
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
        `UPDATE trial_notes SET content = :content, title = :title, revision = revision + 1
         WHERE owner = :owner AND id = :id AND revision = :revision`,
        { ...params, ':title': input.title, ':revision': revision });
      return result.rowsAffected === 1 ? { id, revision: revision + 1 } : { conflict: true };
    }
    const values = { ...params, ':title': input.title, ':updated': Date.now() };
    const result = revision === 0
      ? await db.run(
        `INSERT INTO notes (owner,id,title,revision,content,updated)
         VALUES (:owner,:id,:title,1,:content,:updated) ON CONFLICT DO NOTHING`, values)
      : await db.run(
        `UPDATE notes SET content = :content, title = :title, updated = :updated, revision = revision + 1
         WHERE owner = :owner AND id = :id AND revision = :revision`, { ...values, ':revision': revision });
    return result.rowsAffected === 1 ? { id, revision: revision + 1 } : { conflict: true };
  }

  // Old clients send a hard-coded title. Never let them overwrite a rename.
  const result = revision === 0
    ? await db.run(
      'INSERT INTO trial_notes (owner,id,revision,content) VALUES (:owner,:id,1,:content) ON CONFLICT DO NOTHING',
      params)
    : await db.run(
      'UPDATE trial_notes SET content = :content, revision = revision + 1 ' +
      'WHERE owner = :owner AND id = :id AND revision = :revision',
      { ...params, ':revision': revision });
  return result.rowsAffected === 1 ? { id, revision: revision + 1 } : { conflict: true };
}