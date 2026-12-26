type Params = Record<string, string | number>;
export interface Database {
  get(query: string, params: Params): Promise<unknown>;
  run(query: string, params: Params): Promise<{ rowsAffected: number }>;
}

export type Request = { action: 'load'; id?: string } | {
  action: 'save'; id: string; revision: number; content: string;
};

export async function note(db: Database, owner: number, input: Request) {
  if (!Number.isSafeInteger(owner) || owner <= 0) throw Error('Invalid user');
  if (input.action === 'load') {
    return db.get(
      "SELECT id, revision, content FROM trial_notes WHERE owner = :owner AND (:id = '' OR id = :id)",
      { ':owner': owner, ':id': input.id ?? '' });
  }
  const { id, revision, content } = input;
  if (input.action !== 'save' || typeof id !== 'string' || !id || typeof content !== 'string'
    || !Number.isSafeInteger(revision) || revision < 0) throw Error('Invalid request');
  const document = JSON.parse(content);
  if (document.version !== 1 || !Array.isArray(document.elements)) throw Error('Invalid document');

  const params = { ':owner': owner, ':id': id, ':content': content };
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