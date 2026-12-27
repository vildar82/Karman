import { useEffect, useLayoutEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Excalidraw, restoreElements } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import brandIcon from '../assets/brand/karman-icon.svg';
import { formatNoteCount, messages, saveLabels } from './i18n';
import type { Language } from './i18n';
import { Trash, type TrashTarget, useTrashNotice } from './Trash';
import { Tasks } from './tasks/Tasks';
import { useCanvasTasks } from './tasks/canvas';
import { browserTasks } from './tasks/browser';
import { taskLabels } from './tasks/labels';
import type { TaskApi } from '../trial/backend/lib/taskModel';
import { hasNoteLocks, notesKey, type Note, type NotesApi } from './notes/api';
import { createAutosave, type PendingDraft, type SaveStatus } from './notes/autosave';
import { canvasOptions, initialElements, onDuplicate } from './notes/canvas';

const browserCanvas = {
  ...canvasOptions,
  canvasActions: {
    export: false, saveAsImage: false, saveToActiveFile: false, loadScene: false,
    saveFileToDisk: false, copyAsPng: false, searchMenu: false, setFrameAsActiveTool: false,
  },
} as const;

// The command palette listens on window in capture phase, even when the main menu is hidden.
function preventPalette(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && (event.key === '/' || (event.shiftKey && event.key.toLowerCase() === 'p'))) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}

function NoteEditor({ note, language, api, onBack, tasks, openNote, anchor, replace, pending }: {
  note: Note; language: Language; api: NotesApi; onBack: () => void; tasks: TaskApi;
  replace: (next: Note) => void; pending?: PendingDraft;
  openNote: (key: string, element?: string) => Promise<boolean>; anchor?: string;
}) {
  const text = messages[language];
  const labels = saveLabels[language];
  const readOnly = !hasNoteLocks();
  const [title, setTitle] = useState(note.title);
  const [elements] = useState(() => {
    const scene = initialElements(note.document.elements);
    // Assign missing indices before autosave hashes the initial versions.
    return scene.some(e => !e.index) ? restoreElements(scene, null) : scene;
  });
  const links = useCanvasTasks(elements, anchor);
  const [status, setStatus] = useState<SaveStatus>(pending?.status ?? 'idle');
  const [saves] = useState(() => createAutosave(
    { ...note, document: { ...note.document, elements } }, api, setStatus, pending,
  ));
  const [resolving, setResolving] = useState(false);
  const [resolutionError, setResolutionError] = useState('');
  const error = status === 'failed' || status === 'conflict';
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const theme = dark ? 'dark' : 'light';

  useLayoutEffect(() => {
    window.addEventListener('keydown', preventPalette, true);
    return () => window.removeEventListener('keydown', preventPalette, true);
  }, []);

  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const update = () => setDark(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!saves.beforeUnload()) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    saves.resume();
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      saves.cancel();
    };
  }, [saves]);

  async function resolve(action: 'latest' | 'copy') {
    if (resolving || (action === 'latest' && !window.confirm(labels.discard))) return;
    setResolving(true);
    setResolutionError('');
    try {
      const next = await saves.resolve(action);
      if (next) replace(next);
    } catch {
      setResolutionError(action === 'latest' ? labels.loadFailed : labels.copyFailed);
    } finally {
      setResolving(false);
    }
  }

  return (
    <div className="editor" data-theme={theme}>
      <header className="editor-header">
        <button type="button" disabled={error} onClick={async () => { if (await saves.flush()) onBack(); }}>
          {text.backToNotes}
        </button>
        <input aria-label={text.title} maxLength={120} value={title} placeholder={text.untitledNote}
          disabled={resolving} readOnly={readOnly}
          onChange={event => {
            setTitle(event.target.value);
            saves.rename(event.target.value);
          }} />
        <Tasks api={tasks} language={language} disabled={error || status === 'saving'} openNote={openNote}
          current={{ key: 'note:' + note.id, title, revision: saves.revision,
            selection: links.selection, focus: links.focus }} />
        <div className={status === 'conflict' ? 'save-status conflict' : 'save-status'}>
          {readOnly && <span role="alert">{labels.readOnly}</span>}
          <span role={error ? 'alert' : 'status'}>{status !== 'idle' && labels[status]}</span>
          {status === 'failed' && <button type="button" onClick={saves.flush}>{text.retry}</button>}
          {status === 'conflict' && <>
            <button type="button" disabled={resolving} onClick={() => resolve('latest')}>{labels.latest}</button>
            <button type="button" disabled={resolving} onClick={() => resolve('copy')}>{labels.copy}</button>
            {resolutionError && <span role="alert">{resolutionError}</span>}
          </>}
        </div>
      </header>
      {links.missing && <p className="fragment-warning" role="status">{taskLabels[language].missingFragment}
        <button aria-label={taskLabels[language].close} onClick={links.dismiss}>×</button></p>}
      <div className="canvas" inert={resolving}
        onDropCapture={event => { event.preventDefault(); event.stopPropagation(); }}
        onKeyDownCapture={event => {
          if (event.ctrlKey || event.metaKey || event.altKey ||
            (event.target as HTMLElement).closest('input,textarea,[contenteditable]')) return;
          if (['d', '3', 'l', '6', '9', 'k', 'q', '?'].includes(event.key.toLowerCase())) event.stopPropagation();
        }}>
        <Excalidraw theme={theme} excalidrawAPI={links.setApi} initialData={{ elements }} onDuplicate={onDuplicate}
          viewModeEnabled={readOnly ? true : undefined}
          langCode={language === 'ru' ? 'ru-RU' : 'en'}
          onPaste={data => !data.elements?.some(e => e.type === 'image')}
          UIOptions={browserCanvas} onChange={saves.draw} />
      </div>
    </div>
  );
}

export function App({ language, notesApi, pending }: {
  language: Language; notesApi: NotesApi; pending?: PendingDraft;
}) {
  const text = messages[language];
  const [busy, setBusy] = useState(false);
  const [tasks] = useState(() => browserTasks(localStorage, notesApi));
  const [anchor, setAnchor] = useState<string>();
  const [notes, setNotes] = useState(() => notesApi.list());
  const [trashError, setTrashError] = useState('');
  const [query, setQuery] = useState('');
  const undo = useTrashNotice(language);

  async function restoreNote({ id, revision }: TrashTarget) {
    return notesApi.restore(id, revision);
  }

  async function restore(item: TrashTarget) {
    setBusy(true);
    try {
      setTrashError(await restoreNote(item) ? '' : undo.labels.changed);
      setNotes(notesApi.list(query));
    } catch { setTrashError(undo.labels.failed); }
    finally { setBusy(false); }
  }

  async function remove(id: string) {
    setBusy(true);
    try {
      const item = notes.find(n => n.id === id);
      const removed = item && await notesApi.remove(id, item.revision);
      setTrashError(removed ? '' : text.deleteError);
      if (removed) undo.show('note', id, item.revision);
      setNotes(notesApi.list(query));
    } catch { setTrashError(text.deleteError); }
    finally { setBusy(false); }
  }
  const [openNote, setOpenNote] = useState<Note | undefined>(pending?.note);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!busy) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  useEffect(() => {
    if (openNote) return;
    function refresh(event: StorageEvent) {
      if (event.key !== notesKey) return;
      try { setNotes(notesApi.list(query)); }
      catch { setError(true); }
    }
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [notesApi, openNote, query]);

  useEffect(() => {
    const clean = () => { void notesApi.trash().catch(() => setError(true)); };
    clean();
    const timer = setInterval(clean, 15 * 60_000);
    window.addEventListener('focus', clean);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', clean);
    };
  }, [notesApi]);

  async function openLinked(key: string, element?: string) {
    const item = key.startsWith('note:') && notesApi.get(key.slice(5));
    if (!item) return false;
    setAnchor(element);
    setOpenNote(item);
    return true;
  }

  async function createNote() {
    setBusy(true);
    try {
      setAnchor(undefined);
      setOpenNote(await notesApi.create(text.untitledNote));
      setError(false);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  if (openNote) {
    return <NoteEditor key={openNote.id + ':' + openNote.revision} note={openNote} language={language} api={notesApi}
      pending={pending?.note === openNote ? pending : undefined}
      anchor={anchor} tasks={tasks} openNote={openLinked}
      replace={next => {
        setAnchor(undefined);
        setOpenNote(current => current === openNote ? next : current);
      }}
      onBack={() => {
        setAnchor(undefined);
        setQuery('');
        setTrashError('');
        setNotes(notesApi.list());
        setOpenNote(current => current === openNote ? undefined : current);
      }} />;
  }

  const list = <NotesList language={language} notes={notes} createNote={createNote} remove={remove} busy={busy}
    notice={undo.render(busy, restore)}
    query={query} search={value => {
      setQuery(value);
      setNotes(notesApi.list(value));
      setTrashError('');
    }}
    taskButton={<>
      <Tasks api={tasks} language={language} openNote={openLinked} disabled={busy} />
      <Trash language={language} tasks={tasks} list={notesApi.trash} disabled={busy}
        restoreNote={restoreNote}
        refresh={() => { undo.clear(); setTrashError(''); setNotes(notesApi.list(query)); }} />
    </>}
    open={id => { setAnchor(undefined); setOpenNote(notesApi.get(id)); }}
    error={!hasNoteLocks() ? saveLabels[language].readOnly : trashError || (error ? text.storageError : '')} />;
  return hasNoteLocks() ? list : <div className="notes-readonly">{list}</div>;
}

export function NotesList({
  language, notes, createNote, open, error, busy, remove, query, search, searching, taskButton, notice,
}: {
  notice: ReactNode;
  taskButton: ReactNode;
  query: string;
  searching?: boolean;
  search: (value: string) => void;
  remove: (id: string) => void;
  language: Language;
  notes: { id: string; title: string }[];
  createNote: () => void;
  open: (id: string) => void;
  error?: string;
  busy?: boolean;
}) {
  const text = messages[language];
  return (
    <div className="app">
      <header className="app-header">
        <div className="brand">
          <img src={brandIcon} alt="" width="36" height="36" />
          <span>{text.appName}</span>
          {taskButton}
        </div>
      </header>
      <main className="notes">
        <div className="notes-heading">
          <h1>{text.notesTitle}</h1>
          <span className="note-count">{formatNoteCount(notes.length, language)}</span>
          <button type="button" disabled={busy} onClick={createNote}>{text.createNote}</button>
        </div>
        <input type="search" className="search" placeholder={text.search} aria-label={text.search}
          disabled={busy && !searching} value={query}
          onChange={e => search(e.target.value)} />
        {error && <p role="alert">{error}</p>}
        {searching && <p className="no-results" role="status">…</p>}
        {!searching && !notes.length && query.trim() && <p className="no-results">{text.noMatches}</p>}
        {!searching && !notes.length && !query.trim() && (
          <section className="empty-state" aria-labelledby="empty-title">
            <div className="empty-icon" aria-hidden="true">
              <img src={brandIcon} alt="" width="88" height="88" />
            </div>
            <h2 id="empty-title">{text.emptyTitle}</h2>
            <p>{text.emptyDescription}</p>
          </section>
        )}
        {!searching && notes.length > 0 && (
          <ul className="note-list">
            {notes.map((note) => <li key={note.id}>
              <button className="open" disabled={busy} onClick={() => open(note.id)}>
                {note.title || text.untitledNote}
              </button>
              <button className="remove" disabled={busy} aria-label={text.remove + ' · ' + note.title}
                onClick={event => { if (event.detail <= 1) remove(note.id); }}>{text.remove}</button>
            </li>)}
          </ul>
        )}
        {notice}
      </main>
    </div>
  );
}