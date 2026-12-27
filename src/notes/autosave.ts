import { hashElementsVersion } from '@excalidraw/excalidraw';
import { checkContent, type Note, type NotesApi, type NoteDocument } from './api';

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'failed' | 'conflict';

const initialRetryDelay = 2000;
const pendingKey = 'karman.pendingNote.v1';

export type PendingDraft = { note: Note; status: 'conflict' | 'failed' | 'saving'; copyId?: string };

function matches(note: Note, title: string, document: NoteDocument) {
  return note.title === title &&
    (note.document === document || JSON.stringify(note.document) === JSON.stringify(document));
}

async function save(api: NotesApi, id: string, revision: number, title: string, document: NoteDocument) {
  const result = await api.save(id, document, title, revision);
  if ('conflict' in result && result.conflict === true) return;
  if (!('id' in result) || result.id !== id || result.revision !== revision + 1 || !matches(result, title, document)) {
    throw Error('Invalid acknowledgement');
  }
  return result;
}

// A page cannot wait for a Web Lock while unloading. Replay only this tab's pending revision.
export async function recoverDraft(api: NotesApi): Promise<PendingDraft | undefined> {
  let pending: PendingDraft;
  try {
    const raw = sessionStorage.getItem(pendingKey);
    if (!raw) return;
    pending = JSON.parse(raw);
    checkContent(pending.note.title, pending.note.document);
    if (!['conflict', 'failed', 'saving'].includes(pending.status)) return;
  } catch {
    return;
  }
  const { id, title, document, revision } = pending.note;
  try {
    if (pending.status === 'conflict') return pending;
    if (await save(api, id, revision, title, document)) return;
    const current = api.get(id);
    if (current?.revision === revision + 1 && matches(current, title, document)) return;
    return { ...pending, status: 'conflict' };
  } catch {
    return { ...pending, status: 'failed' };
  } finally {
    sessionStorage.removeItem(pendingKey);
  }
}

export function createAutosave(note: Note, api: NotesApi, report: (status: SaveStatus) => void,
  pending?: PendingDraft) {
  const { elements } = note.document;
  let draft = { title: note.title, elements, version: hashElementsVersion(elements) };
  let saved = pending ? undefined : draft;
  let revision = note.revision;
  let status: SaveStatus = pending?.status ?? 'idle';
  let copyId = pending?.copyId;
  let attemptedCopy: Pick<Note, 'title' | 'document'> | undefined;
  let staged = false;
  let resolving = false;
  let writing: Promise<boolean> | undefined;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = initialRetryDelay;

  function show(next: SaveStatus) {
    if (staged && draft === saved) sessionStorage.removeItem(pendingKey);
    status = next;
    report(next);
  }

  async function write() {
    const current = generation;
    const snapshot = draft;
    try {
      const document: NoteDocument = structuredClone({ version: 1, elements: snapshot.elements });
      const result = await save(api, note.id, revision, snapshot.title, document);
      if (generation !== current) return false;
      if (!result) {
        show('conflict');
        return false;
      }
      revision = result.revision;
      saved = snapshot;
      retryDelay = initialRetryDelay;
      if (draft === snapshot) show('saved');
      else schedule();
      return draft === saved;
    } catch {
      if (generation !== current) return false;
      show('failed');
      timer = setTimeout(flush, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 30_000);
      return false;
    }
  }

  async function flush() {
    clearTimeout(timer);
    if (status === 'conflict') return false;
    if (draft === saved) return true;
    writing ??= write().finally(() => { writing = undefined; });
    return writing;
  }

  function schedule() {
    clearTimeout(timer);
    if (saved && draft.title === saved.title && draft.version === saved.version) {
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
    if (!writing && status !== 'conflict') schedule();
  }

  async function copy(snapshot: typeof draft) {
    copyId ??= crypto.randomUUID();
    if (copyId === note.id) throw Error('Invalid copy ID');
    const { title, elements } = snapshot;
    const document: NoteDocument = structuredClone({ version: 1, elements });
    // If a committed copy lost its acknowledgement, apply later edits only to that exact copy.
    const existing = attemptedCopy && api.get(copyId);
    if (existing && attemptedCopy && existing.id === copyId && existing.revision === 0 &&
        matches(existing, attemptedCopy.title, attemptedCopy.document) && !matches(existing, title, document)) {
      const updated = await save(api, copyId, 0, title, document);
      if (!updated) throw Error('Copy changed');
      return updated;
    }
    attemptedCopy = { title, document };
    const next = await api.create(title, document, copyId);
    if (next.id !== copyId || next.revision !== 0 || !matches(next, title, document)) throw Error('Invalid copy');
    return next;
  }

  async function resolve(action: 'latest' | 'copy') {
    if (status !== 'conflict' || resolving) return;
    resolving = true;
    const current = generation;
    const snapshot = draft;
    try {
      let next: Note | undefined;
      if (action === 'latest') {
        next = api.get(note.id);
        if (!next || next.id !== note.id || !Number.isSafeInteger(next.revision) || next.revision <= revision) {
          throw Error('Invalid latest note');
        }
        checkContent(next.title, next.document);
      } else {
        next = await copy(snapshot);
      }
      if (generation === current && draft === snapshot) return next;
    } finally {
      resolving = false;
    }
  }

  return {
    get revision() { return revision; },
    resolve,
    beforeUnload() {
      if (draft === saved) return true;
      const pending = { status, copyId, note: { ...note, revision, title: draft.title,
        document: { version: 1, elements: draft.elements } } };
      try {
        sessionStorage.setItem(pendingKey, JSON.stringify(pending));
        staged = true;
        return status === 'saving';
      } catch {
        return false;
      }
    },
    resume() {
      if (status === 'failed') timer = setTimeout(flush, initialRetryDelay);
    },
    rename(title: string) { change({ ...draft, title }); },
    draw(elements: NoteDocument['elements']) {
      // Excalidraw normalizes fields such as boundElements on load without editing the scene.
      change({ title: draft.title, elements, version: hashElementsVersion(elements) });
    },
    flush,
    cancel() {
      generation++;
      clearTimeout(timer);
      if (staged) sessionStorage.removeItem(pendingKey);
    },
  };
}