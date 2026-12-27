import { retention, type TrashItem } from '../../trial/backend/lib/taskModel';
import { browserTrash, updateBrowserLinks } from '../tasks/browser';
import { matches } from '../../trial/backend/lib/search';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';

export interface NoteDocument {
  version: 1;
  elements: readonly ExcalidrawElement[];
}

export interface Note {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
  document: NoteDocument;
}

export const notesKey = 'karman.notes.v1';

export function hasNoteLocks() {
  return typeof globalThis.navigator?.locks?.request === 'function';
}

export function checkContent(title: string, document: NoteDocument) {
  if (typeof title !== 'string' || title.length > 120 || document?.version !== 1 ||
      !Array.isArray(document.elements) || !document.elements.every(element =>
        typeof element?.id === 'string' && element.id && typeof element.type === 'string' &&
        (element.type !== 'text' || typeof element.text === 'string'))) {
    throw Error('Invalid note content');
  }
}

export interface NotesApi {
  list(query?: string): Note[];
  get(id: string): Note | undefined;
  create(title: string, document?: NoteDocument, id?: string): Promise<Note>;
  save(id: string, document: NoteDocument, title: string, expectedRevision: number): Promise<Note | { conflict: true }>;
  trash(): Promise<TrashItem[]>;
  restore(id: string, revision: number): Promise<boolean>;
  remove(id: string, revision: number): Promise<boolean>;
}

export function createBrowserNotesApi(storage: Storage): NotesApi {
  type StoredNote = Note & { deleted?: number };
  const write = (notes: StoredNote[]) => storage.setItem(notesKey, JSON.stringify(notes));

  function read(): StoredNote[] {
    return JSON.parse(storage.getItem(notesKey) ?? '[]');
  }

  // The entire collection shares one storage key. Even purging Trash must take the same lock.
  async function locked<T>(work: () => T): Promise<T> {
    if (!hasNoteLocks()) {
      if (typeof window === 'undefined') return work();
      throw Error('Web Locks unavailable');
    }
    return navigator.locks.request(notesKey, async () => work());
  }

  function move(id: string, revision: number, restore: boolean) {
    const notes = read();
    const row = notes.find(n => n.id === id && n.revision === revision);
    if (!row || !!row.deleted !== restore || (row.deleted && row.deleted <= Date.now() - retention)) return false;
    if (restore) delete row.deleted;
    else row.deleted = Date.now();
    row.revision++;
    write(notes);
    updateBrowserLinks(storage, id);
    return true;
  }

  function timestamp(notes: Note[]) {
    const latest = notes.reduce((time, item) => Math.max(time, Date.parse(item.updatedAt)), 0);
    return new Date(Math.max(Date.now(), latest + 1)).toISOString();
  }

  return {
    list: (query = '') => read().filter(n => !n.deleted && matches(query, n.title, n.document.elements))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    get: (id) => read().find((note) => !note.deleted && note.id === id),
    create: (title, document = { version: 1, elements: [] }, id: string = crypto.randomUUID()) => locked(() => {
      checkContent(title, document);
      if (!id || typeof id !== 'string') throw Error('Invalid note ID');
      const notes = read();
      const existing = notes.find(n => n.id === id);
      if (existing) {
        if (existing.deleted || existing.revision !== 0 || existing.title !== title ||
            JSON.stringify(existing.document) !== JSON.stringify(document)) throw Error('Note already exists');
        return existing;
      }
      const now = timestamp(notes);
      const note: Note = { id, title, createdAt: now, updatedAt: now, revision: 0, document };
      write([...notes, note]);
      return note;
    }),
    remove: (id, revision) => locked(() => move(id, revision, false)),
    restore: (id, revision) => locked(() => move(id, revision, true)),
    trash: async () => {
      const kept = !hasNoteLocks() && typeof window !== 'undefined' ? read() : await locked(() => {
        const all = read();
        const cutoff = Date.now() - retention;
        const retained = all.filter(n => !n.deleted || n.deleted > cutoff);
        if (retained.length !== all.length) write(retained);
        return retained;
      });
      const rows: TrashItem[] = kept.flatMap(({ id, title, revision, deleted }) =>
        deleted ? [{ kind: 'note', id, title, revision, deleted }] : []);
      const tasks = await browserTrash(storage, () => new Set(read().map(n => 'note:' + n.id)));
      return [...rows, ...tasks].sort((a, b) => b.deleted - a.deleted);
    },
    save: (id, document, title, expectedRevision) => locked(() => {
      const notes = read();
      const index = notes.findIndex((note) => !note.deleted && note.id === id);
      const previous = notes[index];
      if (!previous || !Number.isSafeInteger(expectedRevision) || previous.revision !== expectedRevision) {
        return { conflict: true } as const;
      }
      checkContent(title, document);
      const note = { ...previous, title, document,
        updatedAt: timestamp(notes), revision: previous.revision + 1 };
      notes[index] = note;
      write(notes);
      return note;
    }),
  };
}