import { newFields, retention } from '../../trial/backend/lib/taskModel';
import { hasElement, planChange, publicCard, sourceOf, summary, visible } from '../../trial/backend/lib/taskModel';
import type { Mutation, Result, StoredCard, TaskApi, TrashItem } from '../../trial/backend/lib/taskModel';
import type { NotesApi } from '../notes/api';

export const taskKey = 'karman.tasks.v1';

async function withTaskLock<T>(work: () => T) {
  return globalThis.navigator?.locks ? navigator.locks.request(taskKey, work) : work();
}

export function browserTasks(storage: Storage, notes: NotesApi): TaskApi {
  const refs = () => notes.list().map(({ id, title, revision }) => ({ key: 'note:' + id, title, revision }));

  function change(input: Mutation): Result {
    const all = purgeCards(storage);
    const current = all.find(item => item.id === input.id);
    const plan = planChange(input, current, Date.now());
    if ('ok' in plan) return plan.ok && plan.card ? { ...plan, card: visible(plan.card, refs()) } : plan;
    const { card: next, following } = plan;
    const source = sourceOf(input);
    if (source) {
      const note = source.key.startsWith('note:') && notes.get(source.key.slice(5));
      if (!note || note.revision !== source.revision ||
          (source.element && !hasElement([...note.document.elements], source.element))) {
        return { ok: false, error: 'note' };
      }
    }
    const others = all.filter(item => item.id !== input.id);
    if (next.status === 'doing' && others.filter(item => !item.deleted && item.status === 'doing').length >= 2) {
      return { ok: false, error: 'limit' };
    }
    if (!current || following) {
      (following ?? next).number = all.reduce((max, item) => Math.max(max, item.number), 0) + 1;
    }
    if (following) others.push(following);
    const saved = visible(next, refs());
    storage.setItem(taskKey, JSON.stringify([...others, next]));
    return { ok: true, card: publicCard(saved) };
  }

  return {
    async board() {
      const notes = refs();
      const tasks = cards(storage).filter(c => !c.deleted).map(c => visible(summary(c), notes))
        .sort((a, b) => b.updated - a.updated || b.number - a.number);
      return { tasks, notes };
    },
    async read(id) {
      const card = cards(storage).find(c => c.id === id && !c.deleted);
      return card ? publicCard(visible(card, refs())) : null;
    },
    async change(input) {
      return withTaskLock(() => change(input));
    },
  };
}

export function browserTrash(storage: Storage, retained: () => Set<string>): Promise<TrashItem[]> {
  return withTaskLock(() => purgeCards(storage, retained()).flatMap<TrashItem>(
    ({ id, title, number, revision, deleted }) =>
      typeof deleted === 'number' && deleted > 1 ? [{ kind: 'task', id, title, number, revision, deleted }] : []));
}

function cards(storage: Storage): StoredCard[] {
  return JSON.parse(storage.getItem(taskKey) ?? '[]');
}

function purgeCards(storage: Storage, retained?: Set<string>) {
  const all = cards(storage);
  const now = Date.now();
  let changed = false;
  for (const item of all) {
    if (retained) {
      const links = item.links.filter(link => retained.has(link.key));
      if (links.length !== item.links.length) {
        item.links = links;
        item.revision++;
        item.operation = '';
        changed = true;
      }
    }
    if (typeof item.deleted !== 'number' || item.deleted <= 1 || item.deleted + retention > now) continue;
    changed = true;
    delete item.dueAt;
    delete item.reminder;
    delete item.repeat;
    delete item.nextId;
    Object.assign(item, newFields(), { links: [], history: [], completed: null, operation: '',
      revision: item.revision + 1, deleted: true });
  }
  if (changed) storage.setItem(taskKey, JSON.stringify(all));
  return all;
}

export function updateBrowserLinks(storage: Storage, id: string) {
  const update = () => {
    const all = purgeCards(storage);
    let changed = false;
    for (const item of all) {
      if (item.deleted || !item.links.some(link => link.key === 'note:' + id)) continue;
      changed = true;
      item.revision++;
      item.operation = '';
      item.updated = Date.now();
    }
    if (changed) storage.setItem(taskKey, JSON.stringify(all));
  };
  if (globalThis.navigator?.locks) void withTaskLock(update);
  else update();
}