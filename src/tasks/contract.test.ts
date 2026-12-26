import { describe, expect, it } from 'vitest';
import { note } from '../../trial/backend/lib/note';
import type { Database } from '../../trial/backend/lib/note';
import { tasks } from '../../trial/backend/lib/tasks';
import { newFields } from '../../trial/backend/lib/taskModel';
import type { Board, Card, Fields, Mutation, Result, Source, TaskApi } from '../../trial/backend/lib/taskModel';
import { database } from '../../trial/testDatabase';
import { createBrowserNotesApi } from '../notes/api';
import { browserTasks } from './browser';
import { selectedFragment } from './canvas';

const uuid = () => crypto.randomUUID();
const create = (title: string, source?: Source) => ({ action: 'create', title, id: uuid(), source } as const);
const edit = (card: Card, fields: Partial<Fields>) => ({
  action: 'edit', id: card.id, revision: card.revision, operation: uuid(),
  fields: { ...newFields(), title: card.title, ...fields },
} as const);
const content = '{"version":1,"elements":[]}';

function client(db: Database, owner: number): TaskApi {
  return {
    board: () => tasks(db, owner, { action: 'board' }) as Promise<Board>,
    read: id => tasks(db, owner, { action: 'read', id }) as Promise<Card | null>,
    change: input => tasks(db, owner, input) as Promise<Result>,
  };
}

function browser() {
  const data = new Map<string, string>();
  const storage: Storage = {
    get length() { return data.size; },
    clear: () => data.clear(),
    key: index => [...data.keys()][index] ?? null,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: key => { data.delete(key); },
  };
  const notes = createBrowserNotesApi(storage);
  notes.create('First');
  notes.create('Second');
  return {
    api: browserTasks(storage, notes),
    reopen: () => browserTasks(storage, createBrowserNotesApi(storage)),
    remove: (source: Source) => notes.remove(source.key.slice(5), source.revision),
  };
}

async function sqlite() {
  const db = database(true);
  await note(db, 7, { action: 'put', id: 'sketch', title: 'Second', revision: 0, content });
  return {
    api: client(db, 7), reopen: () => client(db, 7),
    remove: (source: Source) => note(db, 7, {
      action: 'delete', id: source.key.split(':')[1], revision: source.revision,
      legacy: source.key.startsWith('first:'),
    }),
  };
}

async function save(api: TaskApi, input: Mutation) {
  const result = await api.change(input);
  if (!result.ok || !result.card) throw Error(JSON.stringify(result));
  return result.card;
}

for (const factory of [browser, sqlite]) {
  describe(factory.name, () => {
    it('creates once, keeps stable numbers and separately records completion and delivery', async () => {
      const { api, reopen } = await factory();
      const input = create('One');
      const [first, retry] = await Promise.all([save(api, input), save(api, input)]);
      expect(first).toEqual(retry);
      expect(first).toMatchObject({ id: input.id, number: 1, status: 'inbox', revision: 1 });
      const [second, third] = await Promise.all([save(api, create('Two')), save(api, create('Three'))]);
      expect([second.number, third.number].sort()).toEqual([2, 3]);
      await expect(api.change(edit(first, { status: 'archive' }))).resolves.toEqual({ ok: false, error: 'invalid' });
      const done = edit(first, { title: 'Релиз', status: 'archive', proof: 'CI 42', project: 'Карман',
        description: '## Notes', milestones: ['merged', 'implemented'] });
      const changed = await save(api, done);
      expect(changed).toMatchObject({ ...done.fields, id: first.id, number: 1, revision: 2,
        completed: expect.any(Number), history: [{ at: expect.any(Number), proof: 'CI 42' }] });
      expect(await save(api, done)).toEqual(changed);
      expect(await reopen().read(first.id)).toEqual(changed);
      expect(await api.change(edit(first, { title: 'Stale' }))).toEqual({ ok: false, error: 'conflict' });
      const reopened = await save(api, edit(changed, { status: 'next' }));
      expect(reopened.completed).toBeNull();
      expect(reopened.history).toEqual(changed.history);
      const remove = { action: 'delete', id: third.id, revision: 1, operation: uuid() } as const;
      expect(await api.change(remove)).toEqual({ ok: true, card: null });
      expect(await api.change(remove)).toMatchObject({ ok: true, replay: true });
      expect(await reopen().read(third.id)).toBeNull();
      expect(await api.change(edit(third, { title: 'Late write' }))).toEqual({ ok: false, error: 'missing' });
      expect(await api.change({ ...input, id: third.id })).toEqual({ ok: false, error: 'conflict' });
      expect((await save(api, create('Four'))).number).toBe(4);
    });

    it('enforces the limit across sessions and a single winner per revision', async () => {
      const { api, reopen } = await factory();
      const cards = await Promise.all(['A', 'B', 'C'].map(title => save(api, create(title))));
      const results = await Promise.all(cards.map(card => reopen().change(edit(card, { status: 'doing' }))));
      expect(results.filter(r => !r.ok)).toEqual([{ ok: false, error: 'limit' }]);
      const working = (await api.board()).tasks.filter(t => t.status === 'doing');
      expect(working).toHaveLength(2);
      const first = (await api.read(working[0].id))!;
      const changes = await Promise.all(['waiting', 'backlog'].map(status =>
        reopen().change(edit(first, { status: status as Fields['status'] }))));
      expect(changes.filter(r => !r.ok)).toEqual([{ ok: false, error: 'conflict' }]);
      const blocked = cards[results.findIndex(r => !r.ok)];
      expect((await save(api, edit(blocked, { status: 'doing' }))).status).toBe('doing');
    });

    it('preserves many-to-many links on retry, detach, note deletion and task deletion', async () => {
      const { api, remove, reopen } = await factory();
      const [a, b] = (await api.board()).notes;
      const input = create('First task', a);
      const first = await save(api, input);
      expect(await save(api, input)).toEqual(first);
      const second = await save(api, create('Second task', a));
      const attach = { action: 'attach', id: first.id, revision: 1, operation: uuid(), source: b } as const;
      const pair = await save(api, attach);
      expect(await save(api, attach)).toEqual(pair);
      expect(pair.links.map(l => l.key)).toEqual([a.key, b.key]);
      expect((await save(api, { ...attach, revision: 2, operation: uuid() })).links).toHaveLength(2);
      expect((await reopen().board()).tasks.filter(t => t.links.some(l => l.key === a.key))).toHaveLength(2);
      const detach = { action: 'detach', id: first.id, revision: 2, key: a.key, operation: uuid(), linkRevision: 1 };
      expect(await api.change({ ...detach, action: 'detach', linkRevision: 2 })).toMatchObject({ error: 'conflict' });
      const detached = await save(api, { ...detach, action: 'detach' });
      expect(detached.links).toEqual([pair.links[1]]);
      expect((await api.board()).notes).toHaveLength(2);
      const restored = await save(api, { ...attach, revision: detached.revision, operation: uuid(), source: a });
      expect(restored.links[1].revision).toBeGreaterThan(1);
      await remove(a);
      expect((await reopen().read(first.id))?.links).toEqual([pair.links[1]]);
      expect((await api.read(second.id))?.links).toEqual([]);
      expect(await api.change(create('Stale', a))).toEqual({ ok: false, error: 'note' });
      expect(await api.change(edit(restored, { title: 'Stale' }))).toMatchObject({ error: 'conflict' });
      const latest = (await api.read(first.id))!;
      await api.change({ action: 'delete', id: first.id, operation: uuid(), revision: latest.revision });
      expect(await reopen().board()).toMatchObject({ tasks: [{ id: second.id, links: [] }], notes: [b] });
    });
  });
}

it('keeps the original drawing intact and checks element, type, note revision and owner in SQLite', async () => {
  const db = database(true);
  const api = client(db, 7);
  const other = client(db, 8);
  const original = await note(db, 7, { action: 'load' });
  const source = { key: 'first:sketch', revision: 6, element: 'stroke' };
  const input = create('Private title', source);
  const card = await save(api, input);
  expect(await note(db, 7, { action: 'load' })).toEqual(original);
  expect(await other.board()).toEqual({ notes: [], tasks: [] });
  expect(await other.read(card.id)).toBeNull();
  expect(await other.change(input)).toEqual({ ok: false, error: 'note' });
  expect(await other.change(edit(card, { title: 'bad' }))).toEqual({ ok: false, error: 'missing' });
  const foreign = await save(other, { ...input, source: undefined, title: 'Other' });
  expect(foreign.number).toBe(1);
  await note(db, 8, { action: 'put', id: 'other', revision: 0, title: 'Other', content });
  for (const invalid of [{ ...source, element: 'missing' }, { ...source, key: 'note:sketch' },
    { ...source, revision: 5 }, { key: 'note:other', revision: 1 }]) {
    expect(await api.change(create('Invalid', invalid))).toEqual({ ok: false, error: 'note' });
    const attach: Mutation = { action: 'attach', id: card.id, revision: 1, operation: uuid(), source: invalid };
    if (invalid.key !== source.key) expect(await api.change(attach)).toEqual({ ok: false, error: 'note' });
  }
  expect((await api.board()).tasks).toHaveLength(1);
  await note(db, 7, { action: 'updateFirst', id: 'sketch', revision: 6, title: 'Edited', content });
  expect((await api.read(card.id))?.links).toEqual([{ key: source.key, element: 'stroke', revision: 1 }]);
  await note(db, 7, { action: 'delete', id: 'sketch', revision: 7, legacy: true });
  expect(await db.get('SELECT links,revision FROM task_cards WHERE owner=7', {}))
    .toMatchObject({ links: '[]', revision: 2 });
  expect(await other.read(foreign.id)).toEqual(foreign);
  await expect(tasks(db, 0, { action: 'board' })).rejects.toThrow();
});

it('cannot race a note deletion between checking a selected element and saving its card', async () => {
  const db = database(true);
  const racing = client({
    ...db,
    async run(query, params) {
      await note(db, 7, { action: 'delete', legacy: true, id: 'sketch', revision: 6 });
      return db.run(query, params);
    },
  }, 7);
  const source = { key: 'first:sketch', revision: 6, element: 'stroke' };
  expect(await racing.change(create('Too late', source))).toEqual({ ok: false, error: 'note' });
  expect((await racing.board()).tasks).toEqual([]);
});

it('proposes the original bound label and ignores deleted text or an empty selection', () => {
  const elements = [
    { type: 'rectangle', id: 'shape' },
    { type: 'text', id: 'old', containerId: 'shape', isDeleted: true, text: 'Deleted' },
    { type: 'text', id: 'label', containerId: 'shape', originalText: 'Проверить освещение', text: 'Проверить\nсвет' },
  ];
  expect(selectedFragment(elements, { shape: true })).toEqual({ element: 'label', title: 'Проверить освещение' });
  expect(selectedFragment(elements, {})).toEqual({ element: undefined, title: '' });
  expect(selectedFragment(elements.slice(0, 1), { shape: true })).toEqual({ element: 'shape', title: '' });
});