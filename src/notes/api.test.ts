import { describe, expect, it } from 'vitest';
import { createBrowserNotesApi } from './api';
import type { NoteDocument, NotesApi } from './api';

function notesApiContract(createApi: () => NotesApi) {
  describe('notes API contract', () => {
    it('orders edits first, renames and rejects stale deletes and saves', () => {
      const api = createApi();
      const first = api.create('A');
      const second = api.create('B');
      expect(api.list()).toEqual([second, first]);
      const changed = api.save(first.id, first.document, 'C', first.revision);
      expect(api.list()).toEqual([changed, second]);
      expect(api.get(first.id)?.title).toBe('C');
      expect(api.remove(first.id, first.revision)).toBe(false);
      expect(api.remove(first.id, changed.revision)).toBe(true);
      expect(() => api.save(first.id, first.document)).toThrow();
      expect(api.list()).toEqual([second]);
    });

    it('matches Cyrillic titles, text and bound labels but excludes deleted text', () => {
      const api = createApi();
      const note = api.create('Двор');
      const saved = api.save(note.id, { version: 1, elements: [
        { type: 'text', text: 'Скамья' },
        { type: 'text', containerId: 'rect', text: 'Зона\\nотдыха', originalText: 'Зона отдыха' },
        { type: 'text', text: 'Скрыто', isDeleted: true },
      ] } as unknown as NoteDocument);
      for (const query of ['вОр', 'КАМ', 'НА ОТ', '']) expect(api.list(query)).toEqual([saved]);
      expect(api.list('скрыто')).toEqual([]);
    });

    it('creates, reads and lists notes', () => {
      const api = createApi();
      const note = api.create('First');
      expect(note.document).toEqual({ version: 1, elements: [] });
      expect(note.revision).toBe(0);
      expect(api.get(note.id)).toEqual(note);
      expect(api.list()).toEqual([note]);
    });

    it('saves a document and increments its revision', () => {
      const api = createApi();
      const note = api.create('First');
      const saved = api.save(note.id, { version: 1, elements: [] });
      expect(saved.revision).toBe(1);
      expect(api.get(note.id)).toEqual(saved);
      expect(api.save(note.id, saved.document).revision).toBe(2);
    });
  });
}

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key); },
    setItem: (key, value) => { values.set(key, value); },
  };
}

notesApiContract(() => createBrowserNotesApi(memoryStorage()));

it('restores a pre-trash browser document without accepting old saves or showing hidden text', () => {
  const storage = memoryStorage();
  const original = { id: 'old', revision: 8, title: 'Plan', updatedAt: '2026-11-01T00:00:00Z',
    createdAt: '2026-11-01T00:00:00Z', document: { version: 1, elements: [{ type: 'text', text: 'Lamp' }] } };
  storage.setItem('karman.notes.v1', JSON.stringify([original]));
  const api = createBrowserNotesApi(storage);
  const saved = api.get(original.id)!;
  expect(api.remove(saved.id, saved.revision)).toBe(true);
  expect(api.remove(saved.id, saved.revision)).toBe(false);
  expect(api.list('Lamp')).toEqual([]);
  expect(api.get(saved.id)).toBeUndefined();
  expect(api.restore(saved.id, 8)).toBe(false);
  expect(api.restore(saved.id, 9)).toBe(true);
  expect(api.restore(saved.id, 9)).toBe(false);
  expect(() => api.save(saved.id, saved.document, 'Obsolete', 8)).toThrow('Conflict');
  expect(api.list('Lamp')).toEqual([{ ...original, revision: 10 }]);
});