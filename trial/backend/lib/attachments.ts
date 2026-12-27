import { sha256 } from './archive.js';
import { byteLimit, bytes, fileLimit, format, partSize, storageLimit, storageUsed, validFile } from './file.js';
import type { FileInfo, StoredFile } from './file.js';
import type { Database } from './note.js';
import { isId } from './taskModel.js';
import { sharedScope, type Entry, type Access } from './sharedEntry.js';

export type FileTarget = Entry & { revision: number; access?: Access };
type Upload = { file: FileInfo; digest: string };
export type FileRequest = FileTarget & (
  | { action: 'list' }
  | { action: 'part'; index: number; data: string } & Upload
  | { action: 'add' } & Upload
  | { action: 'read'; fileId: string; offset: number }
  | { action: 'remove' | 'sendToMe'; fileId: string }
);
export type UploadCache = {
  set(key: string, value: string, options: { ttl: number }): Promise<boolean>;
  getMany(keys: string[]): Promise<(string | null)[]>;
};
type Deliver = (owner: number, file: FileInfo, content: Uint8Array) => Promise<void>;
export type FileResponse = {
  error?: 'changed' | 'invalid' | 'full' | 'interrupted' | 'delivery' | 'quota';
  items?: FileInfo[];
  data?: string;
  received?: number;
  revision?: number;
  sent?: boolean;
};

const changed = { error: 'changed' } as const;
const invalid = { error: 'invalid' } as const;
const full = { error: 'full' } as const;
const interrupted = { error: 'interrupted' } as const;

export async function attachments(db: Database, cache: UploadCache, deliver: Deliver,
  owner: number, input: FileRequest): Promise<FileResponse> {
  const { kind, id, revision, action } = input;
  if (!Number.isSafeInteger(owner) || owner <= 0 || !Number.isSafeInteger(revision) || revision < 1 ||
    (kind !== 'task' && kind !== 'note' && kind !== 'first') ||
    typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) return invalid;

  const table = kind === 'task' ? 'task_cards' : kind === 'first' ? 'trial_notes' : 'notes';
  const shared = input.access && sharedScope(owner, input, input.access);
  if ('access' in input && (!shared || (action !== 'list' && action !== 'read'))) return invalid;
  const scope = shared?.where ?? `owner=:owner AND id=:id AND deleted ${kind === 'task' ? '=0' : 'IS NULL'}`;
  const where = `${scope} AND revision=:revision`;
  const params = { ':owner': owner, ':id': id, ':revision': revision, ...shared?.params };
  const touch = `revision=revision+1, updated=:now${kind === 'task' ? ", operation=''" : ''}`;

  if (action === 'list') {
    const row = await db.get(`SELECT (SELECT json_group_array(json_remove(value,'$.data')) FROM json_each(files))
      AS items FROM ${table} WHERE ${where}`, params) as { items: string } | null;
    return row ? { items: JSON.parse(row.items) as FileInfo[] } : changed;
  }

  if (action === 'part' || action === 'add') {
    const { file, digest } = input;
    if (!file || !isId(file.id) || !file.type || format(file.name) !== file.type ||
        !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > byteLimit ||
        typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) return invalid;
    const row = await db.get(`SELECT coalesce(json_array_length(files),0) AS total FROM ${table}
      WHERE ${where} AND NOT EXISTS (SELECT 1 FROM json_each(files) WHERE json_extract(value,'$.id')=:file)`,
      { ...params, ':file': file.id }) as { total: number } | null;
    if (!row) return changed;
    if (row.total >= fileLimit) return full;
    const length = Math.ceil(file.size / 3) * 4;
    const count = Math.ceil(length / partSize);
    const key = await sha256(JSON.stringify([owner, kind, id, revision, file.id, file.name, file.size, digest]));
    if (action === 'part') {
      const { index, data } = input;
      if (!Number.isInteger(index) || index < 0 || index >= count || typeof data !== 'string' ||
        data.length !== Math.min(partSize, length - index * partSize) || !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) {
        return invalid;
      }
      await cache.set('files:' + key + ':' + index, data, { ttl: 300 });
      return { received: index };
    }
    const parts = await cache.getMany(Array.from({ length: count }, (_, i) => 'files:' + key + ':' + i));
    const data = parts.join('');
    if (data.length !== length || await sha256(data) !== digest) return interrupted;
    const stored = { id: file.id, name: file.name, type: file.type, size: file.size, data };
    if (!validFile(stored)) return invalid;
    // The parent revision also protects the count and ID checks from competing uploads.
    const result = await db.run(`UPDATE ${table} SET ${touch},
      files=json_insert(coalesce(files,'[]'),'$[#]',json(:file)) WHERE ${where}
      AND ${storageUsed}+length(CAST(:file AS BLOB))+2<=:limit`,
      { ...params, ':now': Date.now(), ':file': JSON.stringify(stored), ':limit': storageLimit });
    if (result.rowsAffected === 1) return { revision: revision + 1 };
    return await db.get(`SELECT 1 FROM ${table} WHERE ${where}`, params) ? { error: 'quota' } : changed;
  }

  if (!isId(input.fileId)) return invalid;
  const find = { ...params, ':file': input.fileId };
  const match = "json_extract(value,'$.id')=:file";
  if (action === 'remove') {
    const result = await db.run(`UPDATE ${table} SET ${touch},
      files=nullif((SELECT json_group_array(json(value)) FROM json_each(files) WHERE NOT (${match})),'[]')
      WHERE ${where} AND EXISTS (SELECT 1 FROM json_each(files) WHERE ${match})`, { ...find, ':now': Date.now() });
    return result.rowsAffected === 1 ? { revision: revision + 1 } : changed;
  }

  const selected = `SELECT value FROM json_each((SELECT files FROM ${table} WHERE ${where})) WHERE ${match}`;
  if (action === 'read') {
    if (!Number.isSafeInteger(input.offset) || input.offset < 0 || input.offset > byteLimit * 4 / 3) return invalid;
    const row = await db.get(`SELECT substr(json_extract(value,'$.data'),:start,:size) AS data FROM (${selected})`,
      { ...find, ':start': input.offset + 1, ':size': partSize }) as { data: string } | null;
    return row?.data ? row : changed;
  }
  if (action !== 'sendToMe') return invalid;
  const row = await db.get(selected, find) as { value: string } | null;
  if (!row) return changed;
  const file: StoredFile = JSON.parse(row.value);
  if (!validFile(file)) return invalid;
  try { await deliver(owner, file, bytes(file.data)); }
  catch { return { error: 'delivery' } as const; }
  return { sent: true };
}