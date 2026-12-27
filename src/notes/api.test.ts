import { describe, expect, it } from 'vitest';
import { createBrowserNotesApi } from './api';
import type { NoteDocument, NotesApi } from './api';

function notesApiContract(createApi: () => NotesApi) {
  describe('notes API contract', () => {
    it('allows only one save per revision, even on retry', async () => {
      const api = createApi();
      const first = await api.create('First');
      const results = await Promise.all(['One', 'Two'].map(title =>
        api.save(first.id, first.document, title, first.revision)));
      expect(results.filter(r => 'conflict' in r)).toEqual([{ conflict: true }]);
      const winner = results.find(r => 'revision' in r);
      expect(winner).toMatchObject({ revision: 1 });
      expect(await api.save(first.id, first.document, 'Retry', first.revision)).toEqual({ conflict: true });
      expect(api.get(first.id)).toEqual(winner);
    });

    it('creates a complete copy once and rejects attempts to re-use its ID for other data', async () => {
      const api = createApi();
      const note = await api.create('Original');
      const document = { version: 1, elements: [
        { id: 'label', type: 'text', text: 'Draft label' },
      ] } as unknown as NoteDocument;
      const id = crypto.randomUUID();
      const copy = await api.create('Draft', document, id);
      expect(copy).toMatchObject({ title: 'Draft', document, revision: 0, id });
      expect(await api.create('Draft', document, id)).toEqual(copy);
      await expect(api.create('Other', document, id)).rejects.toThrow();
      expect(api.list('label')).toEqual([copy]);
      expect(api.list()).toEqual([copy, note]);
    });

    it('orders edits first, renames and rejects stale deletes and saves', async () => {
      const api = createApi();
      const first = await api.create('A');
      const second = await api.create('B');
      expect(api.list()).toEqual([second, first]);
      const changed = await api.save(first.id, first.document, 'C', first.revision);
      if ('conflict' in changed) throw Error('Unexpected conflict');
      expect(api.list()).toEqual([changed, second]);
      expect(api.get(first.id)?.title).toBe('C');
      expect(await api.remove(first.id, first.revision)).toBe(false);
      expect(await api.remove(first.id, changed.revision)).toBe(true);
      expect(await api.save(first.id, first.document, 'Lost', changed.revision)).toEqual({ conflict: true });
      expect(api.list()).toEqual([second]);
    });

    it('matches Cyrillic titles, text and bound labels but excludes deleted text', async () => {
      const api = createApi();
      const note = await api.create('Двор');
      const saved = await api.save(note.id, { version: 1, elements: [
        { id: 'a', type: 'text', text: 'Скамья' },
        { id: 'b', type: 'text', containerId: 'rect', text: 'Зона\\nотдыха', originalText: 'Зона отдыха' },
        { id: 'c', type: 'text', text: 'Скрыто', isDeleted: true },
      ] } as unknown as NoteDocument, note.title, note.revision);
      for (const query of ['вОр', 'КАМ', 'НА ОТ', '']) expect(api.list(query)).toEqual([saved]);
      expect(api.list('скрыто')).toEqual([]);
    });

    it('creates, reads and lists notes', async () => {
      const api = createApi();
      const note = await api.create('First');
      expect(note.document).toEqual({ version: 1, elements: [] });
      expect(note.revision).toBe(0);
      expect(api.get(note.id)).toEqual(note);
      expect(api.list()).toEqual([note]);
    });

    it('saves a document and increments its revision', async () => {
      const api = createApi();
      const note = await api.create('First');
      const saved = await api.save(note.id, { version: 1, elements: [] }, note.title, note.revision);
      if ('conflict' in saved) throw Error('Unexpected conflict');
      expect(saved.revision).toBe(1);
      expect(api.get(note.id)).toEqual(saved);
      expect(await api.save(note.id, saved.document, saved.title, saved.revision)).toMatchObject({ revision: 2 });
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

it('restores a pre-trash browser document without accepting old saves or showing hidden text', async () => {
  const storage = memoryStorage();
  const original = { id: 'old', revision: 8, title: 'Plan', updatedAt: '2026-11-01T00:00:00Z',
    createdAt: '2026-11-01T00:00:00Z', document: { version: 1, elements: [{ type: 'text', text: 'Lamp' }] } };
  storage.setItem('karman.notes.v1', JSON.stringify([original]));
  const api = createBrowserNotesApi(storage);
  const saved = api.get(original.id)!;
  expect(await api.remove(saved.id, saved.revision)).toBe(true);
  expect(await api.remove(saved.id, saved.revision)).toBe(false);
  expect(api.list('Lamp')).toEqual([]);
  expect(api.get(saved.id)).toBeUndefined();
  expect(await api.restore(saved.id, 8)).toBe(false);
  expect(await api.restore(saved.id, 9)).toBe(true);
  expect(await api.restore(saved.id, 9)).toBe(false);
  expect(await api.save(saved.id, saved.document, 'Obsolete', 8)).toEqual({ conflict: true });
  expect(api.list('Lamp')).toEqual([{ ...original, revision: 10 }]);
});