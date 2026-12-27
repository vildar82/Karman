import { isId, validMutation } from './taskModel.js';
import type { Card } from './taskModel.js';
import { fileLimit, validFile, type StoredFile } from './file.js';

export type Snapshot = { id: string; created: number; digest: string };
export type Page = Snapshot & { part: string; next: number | null };
export type BackupRequest =
  | { action: 'list' }
  | { action: 'create'; id: string }
  | { action: 'read'; id: string; offset: number }
  | { action: 'upload'; digest: string; offset: number; part: string }
  | { action: 'restore'; id: string; digest: string; language: 'ru' | 'en' };
export type Archive = {
  version: 1 | 2 | 3 | 4;
  account: string;
  created: number;
  notes: { key: string; title: string | null; revision: number; updated: number | null; content: string;
    files?: StoredFile[] }[];
  tasks: (Pick<Card, 'id' | 'number' | 'title' | 'project' | 'status' | 'links' | 'revision' | 'updated'> &
    { details: string; files?: StoredFile[] })[];
};
export const pageSize = 100000;
export const maxUpload = 16 * 1024 * 1024;

export async function sha256(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

function check(condition: unknown): asserts condition {
  if (!condition) throw Error('Invalid archive');
}

function shape(value: object, keys: string) {
  check(value && Object.keys(value).sort().join(' ') === keys);
}

function positive(value: number) {
  return Number.isSafeInteger(value) && value > 0;
}

function unique<T>(set: Set<T>, value: T) {
  check(!set.has(value));
  set.add(value);
}

export function validateCanvas(content: string, shared = false) {
  const doc = JSON.parse(content);
  shape(doc, 'elements version');
  check(doc.version === 1 && Array.isArray(doc.elements));
  const ids = new Set<string>();
  for (const e of doc.elements) {
    check(e && typeof e.id === 'string' && e.id && Number.isFinite(e.x) && Number.isFinite(e.y));
    unique(ids, e.id);
    check(['text', 'freedraw', 'rectangle', 'diamond', 'ellipse', 'arrow', 'line', 'frame', 'magicframe',
      'image', 'embeddable', 'iframe'].includes(e.type));
    if (shared) {
      check(!['iframe', 'embeddable', 'magicframe'].includes(e.type));
      check(!e.link || (typeof e.link === 'string' && /^https?:\/\//i.test(e.link)));
    }
    if (e.type === 'text') check(typeof e.text === 'string' &&
      (e.originalText === undefined || typeof e.originalText === 'string'));
    if (['line', 'arrow', 'freedraw'].includes(e.type)) {
      check(Array.isArray(e.points) && e.points.every((p: unknown) =>
        Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])));
    }
  }
}

function checkEntry(entry: { files?: StoredFile[] }, fields: string, version: number) {
  const { files, ...rest } = entry;
  shape(rest, fields);
  if (files === undefined) return;
  check(version >= 3 && Array.isArray(files) && files.length > 0 && files.length <= fileLimit);
  const ids = new Set<string>();
  for (const file of files) {
    check(validFile(file));
    unique(ids, file.id);
  }
}

// The same version gate is used for scheduled snapshots, previews and untrusted uploads.
export async function decode(payload: string, digest: string): Promise<Archive> {
  check(typeof payload === 'string' && await sha256(payload) === digest);
  const data: Archive = JSON.parse(payload);
  // SQLite reads the first duplicate property, JSON.parse the last. Require the writer's representation.
  check(JSON.stringify(data) === payload);
  shape(data, 'account created notes tasks version');
  check([1, 2, 3, 4].includes(data.version) && positive(data.created) && typeof data.account === 'string' &&
    Array.isArray(data.notes) && Array.isArray(data.tasks));
  const keys = new Set<string>();
  let first = false;
  for (const n of data.notes) {
    checkEntry(n, 'content key revision title updated', data.version);
    check(typeof n.key === 'string' && /^(first|note):[\w-]{1,128}$/.test(n.key));
    unique(keys, n.key);
    if (n.key.startsWith('first:')) {
      check(!first);
      first = true;
    }
    check(positive(n.revision) && (n.updated === null || positive(n.updated)) &&
      ((n.title === null && n.key.startsWith('first:')) || (typeof n.title === 'string' && n.title.length <= 120)));
    check(typeof n.content === 'string');
    validateCanvas(n.content);
  }
  const ids = new Set<string>();
  const numbers = new Set<number>();
  let hasSeries = false;
  for (const t of data.tasks) {
    checkEntry(t, 'details id links number project revision status title updated', data.version);
    check(isId(t.id) && positive(t.revision) && positive(t.number) && positive(t.updated) && Array.isArray(t.links));
    unique(ids, t.id);
    unique(numbers, t.number);
    check(typeof t.details === 'string');
    const details = JSON.parse(t.details);
    check(JSON.stringify(details) === t.details);
    const { dueAt, reminder, repeat, nextId, ...original } = details;
    shape(original, 'completed created description history milestones proof');
    if (repeat !== undefined || nextId !== undefined) {
      check(data.version === 4 && repeat !== null && (nextId === undefined || isId(nextId)));
      hasSeries = true;
    }
    check(dueAt !== null && reminder !== null);
    if (data.version === 1) check(dueAt === undefined && reminder === undefined);
    check(validMutation({ action: 'edit', id: t.id, operation: t.id, revision: t.revision,
      fields: { ...details, title: t.title, project: t.project, status: t.status } }));
    check(positive(details.created) && (t.status === 'archive' ? positive(details.completed) :
      details.completed === null) && Array.isArray(details.history));
    for (const entry of details.history) {
      shape(entry, 'at proof');
      check(positive(entry.at) && typeof entry.proof === 'string' && entry.proof.length <= 2000);
    }
    const linked = new Set<string>();
    for (const link of t.links) {
      shape(link, link.element === undefined ? 'key revision' : 'element key revision');
      check(keys.has(link.key) && positive(link.revision) && link.revision <= t.revision &&
        validMutation({ action: 'attach', id: t.id, operation: t.id, revision: t.revision, source: link }));
      unique(linked, link.key);
    }
  }
  if (data.version === 3) check(data.notes.some(n => n.files) || data.tasks.some(t => t.files));
  if (data.version === 4) check(hasSeries);
  return data;
}