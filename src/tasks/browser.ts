import { hasElement, prepare, publicCard, sourceOf, summary, visible } from '../../trial/backend/lib/taskModel';
import type { Mutation, Result, StoredCard, TaskApi } from '../../trial/backend/lib/taskModel';
import type { NotesApi } from '../notes/api';

export const taskKey = 'karman.tasks.v1';

async function withTaskLock<T>(work: () => T) {
  return globalThis.navigator?.locks ? navigator.locks.request(taskKey, work) : work();
}

export function browserTasks(storage: Storage, notes: NotesApi): TaskApi {
  const read = (): StoredCard[] => JSON.parse(storage.getItem(taskKey) ?? '[]');
  const refs = () => notes.list().map(({ id, title, revision }) => ({ key: 'note:' + id, title, revision }));

  function change(input: Mutation): Result {
    const all = read();
    const current = all.find(item => item.id === input.id);
    const next = prepare(input, current, Date.now());
    if ('ok' in next) return next.ok && next.card ? { ...next, card: visible(next.card, refs()) } : next;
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
    if (!current) next.number = all.reduce((max, item) => Math.max(max, item.number), 0) + 1;
    const saved = visible(next, refs());
    storage.setItem(taskKey, JSON.stringify([...others, saved]));
    return { ok: true, card: publicCard(saved) };
  }

  return {
    async board() {
      const notes = refs();
      const tasks = read().filter(c => !c.deleted).map(c => visible(summary(c), notes))
        .sort((a, b) => b.updated - a.updated || b.number - a.number);
      return { tasks, notes };
    },
    async read(id) {
      const card = read().find(c => c.id === id && !c.deleted);
      return card ? publicCard(visible(card, refs())) : null;
    },
    async change(input) {
      return withTaskLock(() => change(input));
    },
  };
}

// The note is removed synchronously. Readers hide its links even if a reload interrupts cleanup.
export function removeBrowserLinks(storage: Storage, id: string) {
  if (globalThis.navigator?.locks) {
    void navigator.locks.request(taskKey, () => prune(storage, id));
  } else prune(storage, id);
}

function prune(storage: Storage, id: string) {
  const all: StoredCard[] = JSON.parse(storage.getItem(taskKey) ?? '[]');
  let changed = false;
  for (const item of all) {
    const links = item.links.filter(link => link.key !== 'note:' + id);
    if (links.length === item.links.length) continue;
    changed = true;
    item.links = links;
    item.revision++;
    item.operation = '';
    item.updated = Date.now();
  }
  if (changed) storage.setItem(taskKey, JSON.stringify(all));
}