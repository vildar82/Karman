import { expect, it, vi } from 'vitest';
import { database, uploadCache } from '../trial/testDatabase';
import { attachments, type FileRequest, type FileTarget } from '../trial/backend/lib/attachments';
import { byteLimit, fileLimit, partSize, validFile } from '../trial/backend/lib/file';
import { backups, dailyBackup } from '../trial/backend/lib/backups';
import { decode, maxUpload, sha256, type Page } from '../trial/backend/lib/archive';
import { note } from '../trial/backend/lib/note';
import { tasks } from '../trial/backend/lib/tasks';
import { purge } from '../trial/backend/lib/trash';
import { retention, type Board } from '../trial/backend/lib/taskModel';

const first = { kind: 'first', id: 'same', revision: 1 } as const;
const regular = { ...first, kind: 'note' } as const;
const task = { kind: 'task', id: crypto.randomUUID(), revision: 1 } as const;
const content = '{"version":1,"elements":[]}';

async function sample(value = 'hello') {
  const raw = Buffer.from(value);
  const data = raw.toString('base64');
  const file = { id: crypto.randomUUID(), name: 'sample.txt', type: 'text/plain', size: raw.length };
  return { file, data, digest: await sha256(data) };
}

async function setup() {
  const db = database();
  const cache = uploadCache();
  const send = vi.fn(async () => {});
  for (const owner of [1, 2]) {
    await note(db, owner, { action: 'save', id: first.id, revision: 0, content });
    await note(db, owner, { action: 'put', id: regular.id, revision: 0, content, title: 'Note' });
    await tasks(db, owner, { action: 'create', id: task.id, title: 'Task' });
  }
  const call = (input: FileRequest, owner = 1) => attachments(db, cache, send, owner, input);
  async function add(target: FileTarget, item: Awaited<ReturnType<typeof sample>>) {
    const { file, data, digest } = item;
    for (let i = 0; i < data.length; i += partSize) {
      const result = await call({ ...target, action: 'part', file, digest,
        data: data.slice(i, i + partSize), index: i / partSize });
      if (result.error) return result;
    }
    return call({ ...target, action: 'add', file, digest });
  }
  return { db, call, add, send };
}

it('scopes all attachment operations to the authenticated owner and entry', async () => {
  const { call, db, send } = await setup();
  const other = { ...task, id: crypto.randomUUID() };
  await tasks(db, 1, { action: 'create', id: other.id, title: 'Other' });
  const { file, digest, data } = await sample();
  const part = { ...task, action: 'part', file, digest, data, index: 0 } as const;
  const finish = { ...task, action: 'add', file, digest } as const;
  expect(await call(part, 0)).toEqual({ error: 'invalid' });
  expect(await call(part)).toEqual({ received: 0 });
  expect(await call(finish, 2)).toEqual({ error: 'interrupted' });
  expect(await call({ ...finish, ...other })).toEqual({ error: 'interrupted' });
  expect(await call(finish)).toEqual({ revision: 2 });
  expect(await call(finish)).toEqual({ error: 'changed' });
  const mine = { ...task, revision: 2 };
  expect(await call({ ...mine, action: 'list' })).toEqual({ items: [file] });
  expect(await call({ ...task, action: 'list' }, 2)).toEqual({ items: [] });
  for (const [target, owner] of [[other, 1], [task, 2], [regular, 1]] as const) {
    for (const action of ['read', 'remove', 'sendToMe'] as const) {
      expect(await call({ ...target, action, fileId: file.id, offset: 0 }, owner)).toEqual({ error: 'changed' });
    }
  }
  expect(await call({ ...mine, action: 'read', fileId: file.id, offset: 0 })).toEqual({ data });
  expect(send).not.toHaveBeenCalled();
  const sendInput = { ...mine, action: 'sendToMe', fileId: file.id, chat_id: 2, owner: 2 } as const;
  expect(await call(sendInput)).toEqual({ sent: true });
  expect(send).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining(file), new TextEncoder().encode('hello'));
  send.mockRejectedValueOnce(Error('sensitive'));
  expect(await call(sendInput)).toEqual({ error: 'delivery' });
  expect(await call({ ...mine, action: 'remove', fileId: file.id })).toEqual({ revision: 3 });
  expect(await call({ ...mine, revision: 3, action: 'list' })).toEqual({ items: [] });
});

it('refuses spoofed data, unsafe names, external sources, oversized files and incomplete parts', async () => {
  const { add, call } = await setup();
  const item = await sample('<svg onload="alert(1)"/>');
  for (const change of [
    { name: 'x.svg', type: 'image/svg+xml' }, { name: 'https://example.invalid/test.txt' },
    { name: 'a.pdf', type: 'application/pdf' }, { name: 'a.png', type: 'image/png' },
    { name: '../a.txt' }, { name: 'a\u202etxt.exe.txt' }, { size: byteLimit + 1 },
  ]) {
    expect(await add(task, { ...item, file: { ...item.file, ...change } })).toEqual({ error: 'invalid' });
  }
  expect(await add(task, { ...item, digest: 'a'.repeat(64) })).toEqual({ error: 'interrupted' });
  expect(await call({ ...task, action: 'read', fileId: 'https://example.invalid', offset: 0 }))
    .toEqual({ error: 'invalid' });
  expect(await call({ ...task, action: 'list' })).toEqual({ items: [] });
});

it('accepts a multi-part file at the size limit and enforces the per-entry count atomically', async () => {
  const { call, add } = await setup();
  const item = await sample('a'.repeat(byteLimit));
  expect(await add(first, item)).toEqual({ revision: 2 });
  expect(await call({ ...first, revision: 2, action: 'read', fileId: item.file.id, offset: partSize }))
    .toEqual({ data: item.data.slice(partSize, 2 * partSize) });
  for (let revision = 2; revision < fileLimit; revision++) {
    expect(await add({ ...first, revision }, await sample())).toEqual({ revision: revision + 1 });
  }
  const last = { ...first, revision: fileLimit };
  const race = await Promise.all([add(last, await sample()), add(last, await sample())]);
  expect(race.filter(result => result.revision)).toHaveLength(1);
  expect(await add({ ...first, revision: fileLimit + 1 }, await sample())).toEqual({ error: 'full' });
  expect(await call({ ...regular, action: 'list' })).toEqual({ items: [] });
});

it('hides trash, restores files, purges expired bytes and restores portable v3 copies into a fresh DB', async () => {
  const { db, call, add } = await setup();
  for (const target of [first, regular, task]) {
    expect(await add(target, await sample(target.kind))).toEqual({ revision: 2 });
  }
  await dailyBackup(db);
  const [snapshot] = await backups(db, 1, { action: 'list' });
  const { part, digest } = await backups(db, 1, { action: 'read', id: snapshot.id, offset: 0 }) as Page;
  const archive = await decode(part, digest);
  expect(archive.version).toBe(3);
  expect(part).not.toMatch(/file_id|https:|cache|operation/);
  const target = database();
  await backups(target, 1, { action: 'upload', part, digest, offset: 0 });
  const restore = { action: 'restore', id: 'u:' + digest, digest, language: 'ru' } as const;
  await backups(target, 1, restore);
  expect(await backups(target, 1, restore)).toEqual({ ok: true, replay: true });
  const board = await tasks(target, 1, { action: 'board' }) as Board;
  const copies = board.notes.map(n => ({ ...regular, id: n.key.slice(5) }));
  const copyTask = { ...task, id: board.tasks[0].id };
  const rows = [...archive.notes, ...archive.tasks];
  for (const [i, entry] of rows.entries()) {
    const file = entry.files![0];
    const copy = i === 2 ? copyTask : copies.find(n => n.id.endsWith('-' + i))!;
    expect(await attachments(target, uploadCache(), vi.fn(), 1,
      { ...copy, action: 'read', offset: 0, fileId: file.id })).toEqual({ data: file.data });
  }
  archive.notes[0].files![0].name = 'test.html';
  const bad = JSON.stringify(archive);
  await expect(decode(bad, await sha256(bad))).rejects.toThrow();
  for (const [action, revision] of [['delete', 2], ['restore', 3], ['delete', 4]] as const) {
    await tasks(db, 1, { action, id: task.id, revision, operation: crypto.randomUUID() });
    await note(db, 1, { action, id: first.id, legacy: true, revision });
    for (const entry of [first, task]) {
      const result = await call({ ...entry, action: 'list', revision: revision + 1 });
      if (action === 'delete') expect(result).toEqual({ error: 'changed' });
      else expect(result.items).toHaveLength(1);
    }
  }
  for (const table of ['task_cards', 'trial_notes']) {
    await db.run(`UPDATE ${table} SET deleted=:old WHERE owner=1`, { ':old': Date.now() - retention });
  }
  await purge(db, 1);
  for (const table of ['task_cards', 'trial_notes']) {
    expect(await db.get(`SELECT files FROM ${table} WHERE owner=1`, {})).toEqual({ files: null });
  }
  expect(await call({ ...regular, action: 'list', revision: 2 })).toHaveProperty('items.0.name', 'sample.txt');
});

it('keeps PDF opaque and rejects mismatched UTF-8 and extra backup fields', async () => {
  const { file, data } = await sample('%PDF-1.7\n%%EOF');
  const pdf = { ...file, name: 'test.pdf', type: 'application/pdf', data };
  expect(validFile(pdf)).toBe(true);
  expect(validFile({ ...pdf, data: 'not a PDF' })).toBe(false);
  expect(validFile({ ...file, data: '/w==', size: 1 })).toBe(false);
  const extras = { ...pdf, url: 'https://example.invalid/' };
  expect(validFile(extras)).toBe(false);
});

it('reserves room for restored copies and keeps the next daily export importable', async () => {
  const { db, add } = await setup();
  for (let revision = 1; revision <= fileLimit; revision++) {
    expect(await add({ ...task, revision }, await sample('A'.repeat(byteLimit)))).toEqual({ revision: revision + 1 });
  }
  expect(await add(regular, await sample('B'.repeat(240000)))).toEqual({ revision: 2 });
  expect(await add(first, await sample('C'.repeat(10000)))).toEqual({ error: 'quota' });
  expect((await dailyBackup(db)).failed).toBe(0);
  const [row] = await backups(db, 1, { action: 'list' });
  const restore = { action: 'restore', id: row.id, digest: row.digest, language: 'en' } as const;
  expect(await backups(db, 1, restore)).toMatchObject({ ok: true });
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86400000);
  try {
    expect((await dailyBackup(db)).failed).toBe(0);
    const [next] = await backups(db, 1, { action: 'list' });
    expect(next.id).not.toEqual(row.id);
    const target = database();
    let offset: number | null = 0;
    let payload = '';
    do {
      const page = await backups(db, 1, { action: 'read', offset, id: next.id }) as Page;
      payload += page.part;
      await backups(target, 1, { action: 'upload', offset, part: page.part, digest: next.digest });
      offset = page.next;
    } while (offset !== null);
    expect(Buffer.byteLength(JSON.stringify({ digest: next.digest, payload }))).toBeLessThan(maxUpload);
    const file = { ...restore, digest: next.digest, id: 'u:' + next.digest };
    expect(await backups(target, 1, file)).toMatchObject({ ok: true });
    expect(await backups(db, 1, { ...restore, ...next })).toEqual({ ok: false, error: 'quota' });
    expect((await tasks(target, 1, { action: 'board' }) as Board).tasks).toHaveLength(2);
  } finally { clock.mockRestore(); }
}, 30000);