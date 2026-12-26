import { removeBrowserLinks } from '../tasks/browser';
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

export interface NotesApi {
  list(query?: string): Note[];
  get(id: string): Note | undefined;
  create(title: string): Note;
  save(id: string, document: NoteDocument, title?: string, expectedRevision?: number): Note;
  remove(id: string, revision: number): boolean;
}

export function createBrowserNotesApi(storage: Storage): NotesApi {
  const key = 'karman.notes.v1';
  const read = (): Note[] => JSON.parse(storage.getItem(key) ?? '[]') as Note[];
  const write = (notes: Note[]) => storage.setItem(key, JSON.stringify(notes));

  function timestamp(notes: Note[]) {
    const latest = notes.reduce((time, item) => Math.max(time, Date.parse(item.updatedAt)), 0);
    return new Date(Math.max(Date.now(), latest + 1)).toISOString();
  }

  return {
    list: (query = '') => read().filter(n => matches(query, n.title, n.document.elements))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    get: (id) => read().find((note) => note.id === id),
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
    remove: (id, revision) => {
      const notes = read();
      const index = notes.findIndex(item => item.id === id && item.revision === revision);
      if (index < 0) return false;
      notes.splice(index, 1);
      write(notes);
      removeBrowserLinks(storage, id);
      return true;
    },
    save: (id, document, title, expectedRevision) => {
      const notes = read();
      const index = notes.findIndex((note) => note.id === id);
      if (index < 0) throw new Error('Note not found');
      const previous = notes[index];
      if (expectedRevision !== undefined && previous.revision !== expectedRevision) throw Error('Conflict');
      const note = { ...previous, title: title ?? previous.title, document,
        updatedAt: timestamp(notes), revision: previous.revision + 1 };
      notes[index] = note;
      write(notes);
      return note;
    },
  };
}