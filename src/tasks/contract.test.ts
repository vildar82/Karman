import { describe, expect, it, vi } from 'vitest';
import { purgeExpiredOwners } from '../../trial/backend/lib/maintenance';
import { note } from '../../trial/backend/lib/note';
import type { Database } from '../../trial/backend/lib/note';
import { tasks } from '../../trial/backend/lib/tasks';
import { newFields, retention, type TrashItem } from '../../trial/backend/lib/taskModel';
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

async function browser() {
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
  await notes.create('First');
  await notes.create('Second');
  return {
    storage,
    trash: notes.trash,
    restore: (source: Source) => notes.restore(source.key.slice(5), source.revision + 1),
    api: browserTasks(storage, notes),
    reopen: () => browserTasks(storage, createBrowserNotesApi(storage)),
    remove: (source: Source) => notes.remove(source.key.slice(5), source.revision),
  };
}

async function sqlite() {
  const db = database(true);
  await note(db, 7, { action: 'put', id: 'sketch', title: 'Second', revision: 0, content });
  return {
    db,
    trash: () => note(db, 7, { action: 'trash' }) as Promise<TrashItem[]>,
    restore: (source: Source) => note(db, 7, {
      action: 'restore', id: source.key.split(':')[1], revision: source.revision + 1,
      legacy: source.key.startsWith('first:'),
    }),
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
    it('preserves a rule on old edits and rejects stale changes to a recurring deadline', async () => {
      const { api } = await factory();
      const dueAt = Date.UTC(2034, 0, 10, 6);
      const repeat = { unit: 'day', interval: 3, zone: 'UTC' } as const;
      const first = await save(api, { ...create('Check'), dueAt, repeat });
      const updated = await save(api, edit(first, { title: 'Edited', dueAt }));
      expect(updated.repeat).toEqual(repeat);
      expect(await api.change(edit(updated, { dueAt: null }))).toMatchObject({ error: 'conflict' });
      const moved = dueAt + 3600000;
      const done = await save(api, edit(updated, { status: 'archive', proof: 'Done', repeat,
        dueAt: moved, reminder: { at: moved - 900000, language: 'en' } }));
      const next = moved + 3 * 86400000;
      expect(await api.read(done.nextId!)).toMatchObject({ dueAt: next, reminder: { at: next - 900000 } });
      expect(await api.change(edit(updated, { status: 'archive', proof: 'Late' }))).toMatchObject({
        error: 'conflict',
      });
      expect((await api.board()).tasks).toHaveLength(2);
    });

    it('never resurrects a deleted successor via retries, archive edits, reopening or trash restoration', async () => {
      const { api } = await factory();
      const dueAt = Date.UTC(2032, 0, 1);
      const repeat = { unit: 'day', interval: 1, zone: 'UTC' } as const;
      const first = await save(api, { ...create('Review'), dueAt, repeat });
      const done = edit(first, { status: 'archive', proof: 'Done' });
      const archived = await save(api, done);
      const child = archived.nextId!;
      expect(await api.change({ action: 'delete', id: child, operation: uuid(), revision: 1 })).toMatchObject({
        ok: true,
      });
      expect(await api.change(done)).toMatchObject({ ok: true, replay: true, card: { nextId: child } });
      const updated = await save(api, edit(archived, { status: 'archive', proof: 'More' }));
      await api.change({ action: 'delete', id: first.id, operation: uuid(), revision: updated.revision });
      const restored = await save(api, { action: 'restore', id: first.id, operation: uuid(), revision: 4 });
      const open = await save(api, edit(restored, { status: 'next' }));
      expect((await api.change(edit(open, { dueAt, repeat, status: 'archive', proof: 'Again' }))).ok).toBe(false);
      const last = await save(api, edit(open, { status: 'archive', proof: 'Again' }));
      expect(last.history).toHaveLength(3);
      expect(await api.read(child)).toBeNull();
      expect((await api.board()).tasks).toHaveLength(1);
    });

    it('archives once across concurrent editors, retaining month end, links and reminder lead', async () => {
      const { api, reopen } = await factory();
      const [source] = (await api.board()).notes;
      const dueAt = Date.UTC(2032, 0, 31, 7);
      const repeat = { unit: 'month', interval: 1, zone: 'Asia/Tbilisi' } as const;
      const reminder = { at: dueAt - 3600000, language: 'ru' as const };
      const first = await save(api, { ...create('Review', source), dueAt, reminder, repeat });
      const done = edit(first, { project: 'P', description: 'D', status: 'archive', proof: 'Done',
        milestones: ['accepted'] });
      const results = await Promise.all([api.change(done), reopen().change({ ...done, operation: uuid() })]);
      expect(results.filter(r => !r.ok)).toEqual([{ ok: false, error: 'conflict' }]);
      const archived = (await api.read(first.id))!;
      expect(archived.history).toHaveLength(1);
      expect((await api.board()).tasks).toHaveLength(2);
      const second = (await api.read(archived.nextId!))!;
      expect(second).toMatchObject({ title: 'Review', number: 2, status: 'inbox', proof: '', history: [],
        milestones: [], project: 'P', description: 'D', revision: 1, links: first.links, repeat,
        dueAt: Date.UTC(2032, 1, 29, 7), reminder: { at: Date.UTC(2032, 1, 29, 6), language: 'ru' } });
      const march = await save(api, edit(second, { status: 'archive', proof: 'OK' }));
      expect((await api.read(march.nextId!))!.dueAt).toBe(Date.UTC(2032, 2, 31, 7));
    });

    it('preserves dates through legacy edits and only clears reminders on explicit changes', async () => {
      const { api, reopen } = await factory();
      const dueAt = Math.ceil(Date.now() / 60000) * 60000 + 3600000;
      const reminder = { at: dueAt, language: 'ru' as const };
      const first = await save(api, { ...create('One'), dueAt, reminder });
      const second = await save(api, edit(first, { title: 'Two' }));
      expect(await reopen().read(first.id)).toMatchObject({ dueAt, reminder, title: 'Two' });
      expect((await api.board()).tasks[0]).toMatchObject({ dueAt });
      const third = await save(api, edit(second, { reminder: null }));
      expect(third.dueAt).toBe(dueAt);
      expect(third.reminder).toBeFalsy();
      const last = await save(api, edit(third, { dueAt: null }));
      expect(last.dueAt).toBeFalsy();
      expect(last.reminder).toBeFalsy();
    });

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

    for (const noteFirst of [true, false]) for (const restoreNoteFirst of [true, false]) {
      it(`keeps links across trash, note first on delete=${noteFirst}, restore=${restoreNoteFirst}`, async () => {
        const { api, remove, restore, trash, reopen } = await factory();
        const [a, b] = (await api.board()).notes;
        const card = await save(api, create('Linked', a));
        const pair = await save(api, { action: 'attach', source: b, id: card.id, revision: 1, operation: uuid() });
        await save(api, { action: 'detach', key: b.key, linkRevision: pair.links[1].revision,
          revision: 2, id: card.id, operation: uuid() });
        if (noteFirst) {
          await remove(a);
          const hidden = (await api.read(card.id))!;
          expect(hidden.links).toEqual([]);
          await save(api, edit(hidden, { description: 'Edited while hidden' }));
        }
        const revision = (await api.read(card.id))!.revision;
        await api.change({ action: 'delete', id: card.id, operation: uuid(), revision });
        if (!noteFirst) await remove(a);
        expect(await reopen().board()).toEqual({ tasks: [], notes: [b] });
        expect(await trash()).toHaveLength(2);
        const request = { action: 'restore', operation: uuid(), id: card.id, revision: revision + 1 } as const;
        expect(await api.change({ ...request, revision })).toMatchObject({ error: 'conflict' });
        if (restoreNoteFirst) {
          await restore(a);
          expect(await api.read(card.id)).toBeNull();
        }
        const restored = await save(api, request);
        expect(await reopen().change(request)).toMatchObject({ replay: true, card: restored });
        if (!restoreNoteFirst) {
          expect(restored.links).toEqual([]);
          expect((await api.board()).notes).toEqual([b]);
          await restore(a);
        }
        expect((await reopen().read(card.id))?.links).toEqual(card.links);
        expect(await trash()).toEqual([]);
      });
    }

    it('keeps a blocked restore in trash until there is room in Doing', async () => {
      const { api, trash } = await factory();
      const doing = async (title: string) => save(api, edit(await save(api, create(title)), { status: 'doing' }));
      const first = await doing('First');
      await api.change({ action: 'delete', id: first.id, revision: 2, operation: uuid() });
      const second = await doing('Second');
      await doing('Third');
      const restore = { action: 'restore', id: first.id, revision: 3, operation: uuid() } as const;
      expect(await api.change(restore)).toEqual({ ok: false, error: 'limit' });
      expect(await trash()).toHaveLength(1);
      await save(api, edit(second, { status: 'waiting' }));
      expect(await save(api, restore)).toMatchObject({ status: 'doing', number: 1 });
    });

    it('expires at 30 days exactly without freeing numbers or allowing late creates', async () => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
      try {
        const session = await factory();
        const { api, trash, remove, restore } = session;
        const [source] = (await api.board()).notes;
        const input = create('Sensitive', source);
        const card = await save(api, input);
        const survivor = await save(api, create('Keep', source));
        await api.change({ action: 'delete', id: card.id, revision: 1, operation: uuid() });
        await remove(source);
        clock.mockReturnValue(1700000000000 + 30 * 86400000 - 1);
        expect(await trash()).toHaveLength(2);
        clock.mockReturnValue(1700000000000 + retention);
        expect(await api.change({ action: 'restore', id: card.id, revision: 2, operation: uuid() }))
          .toMatchObject({ error: 'missing' });
        await restore(source);
        expect(await trash()).toEqual([]);
        expect((await api.board()).notes).toHaveLength(1);
        expect((await api.read(survivor.id))?.links).toEqual([]);
        expect(await api.change(input)).toMatchObject({ error: 'conflict' });
        expect((await save(api, create('Later'))).number).toBe(3);
        if ('db' in session) {
          expect(await session.db.get('SELECT title,details,links,deleted FROM task_cards WHERE number=1', {}))
            .toMatchObject({ title: '', details: '{}', links: '[]', deleted: 1 });
          expect(await session.db.get('SELECT links FROM task_cards WHERE number=2', {}))
            .toMatchObject({ links: '[]' });
        } else {
          expect(session.storage.getItem('karman.tasks.v1')).not.toContain('Sensitive');
          expect(session.storage.getItem('karman.notes.v1')).not.toContain(source.key.slice(5));
        }
      } finally { clock.mockRestore(); }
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
    .toMatchObject({ links: JSON.stringify(card.links), revision: 2 });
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

it('restores the migrated first drawing and fragment only for its owner, rejecting stale requests', async () => {
  const db = database(true);
  const api = client(db, 7);
  const saved = await note(db, 7, { action: 'load' });
  const source = { key: 'first:sketch', revision: 6, element: 'stroke' };
  const card = await save(api, create('Fragment', source));
  const target = { id: 'sketch', legacy: true };
  const remove = { ...target, action: 'delete', revision: 6 } as const;
  await note(db, 7, remove);
  expect(await note(db, 7, remove)).toEqual({ conflict: true });
  expect(await note(db, 8, { action: 'trash' })).toEqual([]);
  const restore = { ...target, action: 'restore', revision: 7 } as const;
  expect(await note(db, 8, restore)).toEqual({ conflict: true });
  expect(await note(db, 7, { ...restore, revision: 6 })).toEqual({ conflict: true });
  expect(await note(db, 7, restore)).toEqual({ restored: true });
  expect(await note(db, 7, restore)).toEqual({ conflict: true });
  expect(await note(db, 7, { action: 'load' })).toEqual({ ...saved as object, revision: 8 });
  expect((await api.read(card.id))?.links).toEqual(card.links);
  await db.run("UPDATE trial_notes SET deleted=1,content='',title=''", {});
  await db.run("UPDATE task_cards SET deleted=1,details='{}',title='',links='[]'", {});
  expect(await note(db, 7, { action: 'trash' })).toEqual([]);
  expect(await note(db, 7, { ...restore, revision: 8 })).toEqual({ conflict: true });
  expect(await api.change({ action: 'restore', id: card.id, revision: 3, operation: uuid() }))
    .toMatchObject({ error: 'missing' });
});

it('sweeps inactive owners independently and retries after interrupted cleanup', async () => {
  const db = database();
  const now = 1700000000000;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  try {
    const id = uuid();
    for (const owner of [1, 2, 3]) {
      clock.mockReturnValue(now + owner);
      const api = client(db, owner);
      await note(db, owner, { action: 'put', id, revision: 0, title: 'Secret', content });
      const source = { key: 'note:' + id, revision: 1 };
      await save(api, { ...create('Linked', source), id });
      const card = await save(api, create('Private'));
      await api.change({ action: 'delete', id: card.id, operation: uuid(), revision: 1 });
      await note(db, owner, { action: 'delete', id, legacy: false, revision: 1 });
    }
    clock.mockReturnValue(now + retention + 2);
    const interrupted = { ...db, run: (sql: string, params: Record<string, number | string>) => {
      if (sql.includes('UPDATE notes SET')) throw Error('Interrupted');
      return db.run(sql, params);
    } };
    await expect(purgeExpiredOwners(interrupted)).rejects.toThrow('Interrupted');
    await purgeExpiredOwners(db);
    await purgeExpiredOwners(db);
    expect(await db.all('SELECT owner,content FROM notes ORDER BY owner', {})).toEqual([
      { owner: 1, content: '' }, { owner: 2, content: '' }, { owner: 3, content },
    ]);
    expect(await db.all("SELECT owner FROM task_cards WHERE links != '[]' OR title = 'Private'", {}))
      .toEqual([{ owner: 3 }, { owner: 3 }]);
    expect(await note(db, 1, { action: 'put', id, revision: 0, title: 'Replay', content }))
      .toEqual({ conflict: true });
    expect(await note(db, 3, { action: 'restore', id, legacy: false, revision: 2 })).toEqual({ restored: true });
    expect((await client(db, 3).read(id))?.links).toHaveLength(1);
  } finally { clock.mockRestore(); }
});