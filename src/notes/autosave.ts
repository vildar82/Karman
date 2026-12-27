import { hashElementsVersion } from '@excalidraw/excalidraw';
import { NoteConflict, type Note, type NotesApi, type NoteDocument } from './api';

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'failed' | 'conflict';

const initialRetryDelay = 2000;

export function createAutosave(note: Note, api: NotesApi, report: (status: SaveStatus) => void) {
  const { elements } = note.document;
  let saved = { title: note.title, elements, version: hashElementsVersion(elements) };
  let draft = saved;
  let revision = note.revision;
  let status: SaveStatus = 'idle';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = initialRetryDelay;

  function show(next: SaveStatus) {
    status = next;
    report(next);
  }

  function flush() {
    clearTimeout(timer);
    if (status === 'conflict') return false;
    if (draft === saved) return true;
    const snapshot = draft;
    try {
      const result = api.save(note.id, { version: 1, elements: snapshot.elements }, snapshot.title, revision);
      if (result.id !== note.id || result.revision !== revision + 1) throw Error('Invalid acknowledgement');
      revision = result.revision;
      saved = snapshot;
      retryDelay = initialRetryDelay;
      if (draft === snapshot) show('saved');
      else schedule();
      return draft === saved;
    } catch (error) {
      clearTimeout(timer);
      if (error instanceof NoteConflict) show('conflict');
      else {
        show('failed');
        timer = setTimeout(flush, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30_000);
      }
      return false;
    }
  }

  function schedule() {
    clearTimeout(timer);
    if (draft.title === saved.title && draft.version === saved.version) {
      draft = saved;
      retryDelay = initialRetryDelay;
      show('idle');
      return;
    }
    if (status !== 'failed') show('saving');
    timer = setTimeout(flush, 450);
  }

  function change(next: typeof draft) {
    if (next.title === draft.title && next.version === draft.version) return;
    draft = next;
    if (status !== 'conflict') schedule();
  }

  return {
    get revision() { return revision; },
    rename(title: string) { change({ ...draft, title }); },
    draw(elements: NoteDocument['elements']) {
      // Excalidraw normalizes fields such as boundElements on load without editing the scene.
      change({ title: draft.title, elements, version: hashElementsVersion(elements) });
    },
    flush,
    cancel() { clearTimeout(timer); },
  };
}