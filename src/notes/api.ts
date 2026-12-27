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

export class NoteConflict extends Error {}

export interface NotesApi {
  list(query?: string): Note[];
  get(id: string): Note | undefined;
  create(title: string): Note;
  save(id: string, document: NoteDocument, title?: string, expectedRevision?: number): Note;
  trash(): Promise<TrashItem[]>;
  restore(id: string, revision: number): boolean;
  remove(id: string, revision: number): boolean;
}

export function createBrowserNotesApi(storage: Storage): NotesApi {
  const key = 'karman.notes.v1';
  type StoredNote = Note & { deleted?: number };
  const write = (notes: StoredNote[]) => storage.setItem(key, JSON.stringify(notes));

  function read() {
    const rows: StoredNote[] = JSON.parse(storage.getItem(key) ?? '[]');
    const cutoff = Date.now() - retention;
    const expired = rows.filter(n => n.deleted && n.deleted <= cutoff);
    if (!expired.length) return rows;
    const kept = rows.filter(n => !n.deleted || n.deleted > cutoff);
    write(kept);
    return kept;
  }

  function move(id: string, revision: number, restore: boolean) {
    const notes = read();
    const row = notes.find(n => n.id === id && n.revision === revision);
    if (!row || !!row.deleted !== restore) return false;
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
    create: (title) => {
      const notes = read();
      const now = timestamp(notes);
      const note: Note = {
        id: crypto.randomUUID(), title, createdAt: now, updatedAt: now, revision: 0,
        document: { version: 1, elements: [] },
      };
      write([...notes, note]);
      return note;
    },
    remove: (id, revision) => move(id, revision, false),
    restore: (id, revision) => move(id, revision, true),
    trash: async () => {
      const rows: TrashItem[] = read().flatMap(({ id, title, revision, deleted }) =>
        deleted ? [{ kind: 'note', id, title, revision, deleted }] : []);
      const tasks = await browserTrash(storage, () => new Set(read().map(n => 'note:' + n.id)));
      return [...rows, ...tasks].sort((a, b) => b.deleted - a.deleted);
    },
    save: (id, document, title, expectedRevision) => {
      const notes = read();
      const index = notes.findIndex((note) => !note.deleted && note.id === id);
      if (index < 0) throw new NoteConflict('Note not found');
      const previous = notes[index];
      if (expectedRevision !== undefined && previous.revision !== expectedRevision) throw new NoteConflict('Conflict');
      const note = { ...previous, title: title ?? previous.title, document,
        updatedAt: timestamp(notes), revision: previous.revision + 1 };
      notes[index] = note;
      write(notes);
      return note;
    },
  };
}