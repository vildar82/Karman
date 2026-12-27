import { afterEach, expect, it, vi } from 'vitest';
import { database } from '../trial/testDatabase';
import { note } from '../trial/backend/lib/note';
import { tasks } from '../trial/backend/lib/tasks';
import { newFields, retention, type Board, type Card } from '../trial/backend/lib/taskModel';
import { decode, pageSize, sha256, type Page, type Snapshot } from '../trial/backend/lib/archive';
import { backups, dailyBackup } from '../trial/backend/lib/backups';

const content = JSON.stringify({ version: 1, elements: [
  { id: 'pen', type: 'freedraw', x: 1, y: 1, points: [[1, 2], [3, 4]] },
  { id: 'text', type: 'text', text: 'Пример', x: 1, y: 4 },
] });
const list = { action: 'list' } as const;
const start = Date.UTC(2026, 11, 1, 23, 59);

async function seed() {
  const db = database();
  await note(db, 1, { action: 'save', id: 'same', revision: 0, content });
  await note(db, 1, { action: 'put', id: 'same', title: 'A', revision: 0, content });
  await tasks(db, 1, { action: 'create', id: crypto.randomUUID(), title: 'B',
    source: { key: 'first:same', revision: 1, element: 'pen' } });
  return db;
}

afterEach(() => { vi.restoreAllMocks(); });

async function manual(db: ReturnType<typeof database>) {
  const create = { action: 'create', id: crypto.randomUUID() } as const;
  const snapshot = await backups(db, 1, create) as Snapshot;
  expect(await backups(db, 1, create)).toEqual(snapshot);
  const restore = { ...snapshot, action: 'restore', language: 'ru' } as const;
  const page = await backups(db, 1, { action: 'read', id: snapshot.id, offset: 0 }) as Page;
  return { restore, page };
}

it('copies the full graph once, preserves newer originals and resumes a failed second write', async () => {
  const db = await seed();
  const { restore, page } = await manual(db);
  expect(page.part).not.toMatch(/operation|managed_bots|permission|token|owner/);
  await note(db, 1, { action: 'save', id: 'same', revision: 1, content: '{"version":1,"elements":[]}' });
  const broken = { ...db, run: async (sql: string, params: Record<string, string | number>) => {
    if (sql.includes('INSERT INTO task_cards')) throw Error('Quota');
    return db.run(sql, params);
  } };
  await expect(backups(broken, 1, restore)).rejects.toThrow('Quota');
  await expect(backups(db, 2, restore)).rejects.toThrow();
  await expect(backups(db, 1, restore)).resolves.toMatchObject({ ok: true });
  await expect(backups(db, 1, restore)).resolves.toMatchObject({ ok: true, replay: true });
  const board = await tasks(db, 1, { action: 'board' }) as Board;
  expect(board.notes).toHaveLength(4);
  expect(board.tasks).toHaveLength(2);
  const copy = board.tasks.find(t => t.number === 2)!;
  const card = await tasks(db, 1, { action: 'read', id: copy.id }) as Card;
  expect(card.links).toEqual([{ key: expect.stringMatching(/^note:/), revision: 1, element: 'pen' }]);
  const id = card.links[0].key.slice(5);
  expect(await note(db, 1, { action: 'open', id })).toMatchObject({ content });
  expect(await note(db, 1, { action: 'load' })).toMatchObject({ revision: 2, content: '{"version":1,"elements":[]}' });
  await note(db, 1, { action: 'put', id, revision: 1, title: 'New', content });
  await expect(backups(db, 1, restore)).rejects.toThrow();
  expect(await note(db, 1, { action: 'open', id })).toMatchObject({ title: 'New' });
});

it('creates one daily snapshot per owner and UTC day, expires exactly after 30 days', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(start);
  const db = await seed();
  await Promise.all([dailyBackup(db), dailyBackup(db)]);
  const [first] = await backups(db, 1, list);
  expect(first.created).toBe(start);
  expect(await backups(db, 1, list)).toHaveLength(1);
  expect(await backups(db, 2, list)).toEqual([]);
  const read = { action: 'read', id: first.id, offset: 0 } as const;
  await expect(backups(db, 2, read)).rejects.toThrow();
  now.mockReturnValue(start + 60000);
  await dailyBackup(db);
  expect(await backups(db, 1, list)).toHaveLength(2);
  now.mockReturnValue(start + retention - 1);
  expect(await backups(db, 1, read)).toHaveProperty('part');
  now.mockReturnValue(start + retention);
  await expect(backups(db, 1, read)).rejects.toThrow();
  await dailyBackup(db);
  expect(await db.get('SELECT 1 FROM snapshots WHERE created = :start', { ':start': start })).toBeNull();
});

it('restores a portable file into an empty database, including archive history and both kinds of links', async () => {
  const db = await seed();
  const { tasks: [task] } = await tasks(db, 1, { action: 'board' }) as Board;
  const id = task.id;
  await tasks(db, 1, { action: 'attach', id, revision: 1, operation: crypto.randomUUID(),
    source: { key: 'note:same', revision: 1 } });
  await tasks(db, 1, { action: 'edit', id, revision: 2, operation: crypto.randomUUID(),
    fields: { ...newFields(), title: 'Done', status: 'archive', proof: 'Accepted', milestones: ['merged'] } });
  const active = crypto.randomUUID();
  await tasks(db, 1, { action: 'create', id: active, title: 'In progress' });
  await tasks(db, 1, { action: 'edit', id: active, revision: 1, operation: crypto.randomUUID(),
    fields: { ...newFields(), title: 'In progress', status: 'doing' } });
  const { page } = await manual(db);
  const target = database();
  const upload = { action: 'upload', digest: page.digest, offset: 0, part: page.part } as const;
  const restore = { action: 'restore', digest: page.digest, id: 'u:' + page.digest, language: 'en' } as const;
  await backups(target, 2, upload);
  await expect(backups(target, 2, restore)).rejects.toThrow();
  await backups(target, 1, upload);
  await expect(backups(target, 1, restore)).resolves.toMatchObject({ ok: true });
  const board = await tasks(target, 1, { action: 'board' }) as Board;
  expect(board.notes.map(n => n.title).sort()).toEqual(['A', 'First drawing']);
  expect(board.tasks.map(t => t.status).sort()).toEqual(['archive', 'inbox']);
  const archived = board.tasks.find(t => t.status === 'archive')!;
  expect(archived.links.map(l => l.key).sort()).toEqual(board.notes.map(n => n.key).sort());
  expect(await tasks(target, 1, { action: 'read', id: archived.id })).toMatchObject({
    proof: 'Accepted', milestones: ['merged'], history: [{ proof: 'Accepted' }],
  });
});

it('restores series as independent copies with deadlines, files and history but no live schedule', async () => {
  const db = database();
  const id = crypto.randomUUID();
  const dueAt = Date.UTC(2035, 5, 1);
  const repeat = { unit: 'week', interval: 1, zone: 'Asia/Tbilisi' } as const;
  await tasks(db, 1, { action: 'create', id, title: 'Check', dueAt, repeat, reminder: { at: dueAt, language: 'ru' } });
  const files = [{ id: crypto.randomUUID(), name: 'test.txt', type: 'text/plain', size: 3, data: 'YWJj' }];
  await db.run('UPDATE task_cards SET files=:files WHERE owner=1', { ':files': JSON.stringify(files) });
  const complete = { action: 'edit', id, revision: 1, operation: crypto.randomUUID(),
    fields: { ...newFields(), title: 'Check', status: 'archive', proof: 'Checked' } } as const;
  await tasks(db, 1, complete);
  const { restore, page } = await manual(db);
  const data = await decode(page.part, page.digest);
  expect(data.version).toBe(4);
  expect(data.tasks[0].files).toEqual(files);
  expect(data.tasks[1].files).toBeUndefined();
  expect(JSON.parse(data.tasks[1].details).repeat).toEqual(repeat);
  await backups(db, 1, restore);
  expect(await backups(db, 1, restore)).toMatchObject({ replay: true });
  const board = await tasks(db, 1, { action: 'board' }) as Board;
  const copies = board.tasks.filter(t => t.number > 2);
  expect(copies).toHaveLength(2);
  for (const copy of copies) {
    const task = await tasks(db, 1, { action: 'read', id: copy.id }) as Card;
    expect(task.dueAt).toBe(copy.status === 'archive' ? dueAt : dueAt + 7 * 86400000);
    expect(task.reminder ?? task.repeat ?? task.nextId).toBeUndefined();
    if (task.status === 'archive') expect(task.history[0].proof).toBe('Checked');
    const result = await tasks(db, 1, { ...complete, id: copy.id, operation: crypto.randomUUID() });
    expect(result).toMatchObject({ ok: true });
  }
  expect((await tasks(db, 1, { action: 'board' }) as Board).tasks).toHaveLength(4);
});

it('rejects tampered, ambiguous or dangling data before restoring anything', async () => {
  const db = await seed();
  const { page, restore } = await manual(db);
  await db.run("UPDATE snapshots SET payload=payload || ' '", {});
  await expect(backups(db, 1, restore)).rejects.toThrow();
  const data = await decode(page.part, page.digest);
  const link = data.tasks[0].links[0];
  for (const payload of [
    page.part.replace('{"version":1', '{"version":2,"version":1'),
    JSON.stringify({ ...data, version: 3 }),
    JSON.stringify({ ...data, version: 4 }),
    JSON.stringify({ ...data, notes: data.notes.slice(1) }),
    JSON.stringify({ ...data, notes: [...data.notes, data.notes[1]] }),
    JSON.stringify({ ...data, tasks: [{ ...data.tasks[0], links: [link, link] }] }),
    JSON.stringify({ ...data, tasks: [{ ...data.tasks[0], permission: 1 }] }),
    JSON.stringify({ ...data, notes: [{ ...data.notes[0], content: '{"version":1,"elements":[null]}' }] }),
  ]) {
    const digest = await sha256(payload);
    await backups(db, 1, { action: 'upload', offset: 0, part: payload, digest });
    await expect(backups(db, 1, { ...restore, id: 'u:' + digest, digest })).rejects.toThrow();
  }
  expect(await note(db, 1, list)).toHaveLength(2);
});

it('keeps v1 readable and restores dates from v2 without opting copies into delivery', async () => {
  const db = await seed();
  const legacy = await manual(db);
  expect((await decode(legacy.page.part, legacy.page.digest)).version).toBe(1);
  const dueAt = Math.ceil(Date.now() / 60000) * 60000 + 3600000;
  await tasks(db, 1, { action: 'create', id: crypto.randomUUID(), title: 'Later',
    dueAt, reminder: { at: dueAt, language: 'en' } });
  const { page } = await manual(db);
  const data = await decode(page.part, page.digest);
  expect(data.version).toBe(2);
  expect(JSON.parse(data.tasks[1].details).reminder.at).toBe(dueAt);
  const target = database();
  await backups(target, 1, { action: 'upload', digest: page.digest, offset: 0, part: page.part });
  await backups(target, 1, { action: 'restore', digest: page.digest, id: 'u:' + page.digest, language: 'ru' });
  const board = await tasks(target, 1, { action: 'board' }) as Board;
  const copy = board.tasks.find(t => t.title === 'Later')!;
  expect(copy.dueAt).toBe(dueAt);
  expect(await tasks(target, 1, { action: 'read', id: copy.id })).not.toHaveProperty('reminder');
});

it('round trips paged Unicode data above one MiB and refuses partial or out-of-order uploads', async () => {
  const db = database();
  const scene = JSON.stringify({ version: 1, elements: [
    { type: 'text', id: 'label', x: 1, y: 2, text: '🌞й'.repeat(100000) },
  ] });
  for (const id of ['a', 'b']) {
    await note(db, 1, { action: 'put', id, title: id, revision: 0, content: scene });
  }
  await dailyBackup(db);
  const [row] = await backups(db, 1, list);
  const target = database();
  const restore = { ...row, id: 'u:' + row.digest, action: 'restore', language: 'ru' } as const;
  let offset: number | null = 0;
  do {
    const page: Page = await backups(db, 1, { action: 'read', id: row.id, offset }) as Page;
    const upload = { action: 'upload', offset, part: page.part, digest: row.digest } as const;
    await backups(target, 1, upload);
    if (!offset) {
      await expect(backups(target, 1, { ...upload, offset: pageSize + 1 })).rejects.toThrow();
      await expect(backups(target, 1, restore)).rejects.toThrow();
    }
    offset = page.next;
  } while (offset !== null);
  await expect(backups(target, 1, restore)).resolves.toMatchObject({ ok: true });
  expect(await note(target, 1, { action: 'open', id: 'copy-' + row.digest + '-1' }))
    .toMatchObject({ content: scene });
});

it('isolates a failed owner, retries incomplete snapshots and excludes trash and its hidden links', async () => {
  const db = await seed();
  await note(db, 1, { action: 'delete', legacy: true, id: 'same', revision: 1 });
  await note(db, 2, { action: 'save', id: 'z', revision: 0, content });
  const faulty = { ...db, run: vi.fn(db.run).mockImplementation(async (sql, params) => {
    if (sql.includes('SET digest') && params[':owner'] === 1) throw Error('Full');
    return db.run(sql, params);
  }) };
  expect(await dailyBackup(faulty)).toMatchObject({ failed: 1 });
  expect(await backups(db, 1, list)).toHaveLength(0);
  expect(await backups(db, 2, list)).toHaveLength(1);
  expect(await dailyBackup(db)).toMatchObject({ failed: 0 });
  const [row] = await backups(db, 1, list);
  const page = await backups(db, 1, { action: 'read', id: row.id, offset: 0 }) as Page;
  expect(page.part).not.toContain('first:same');
  expect((await decode(page.part, row.digest)).tasks[0].links).toEqual([]);
});