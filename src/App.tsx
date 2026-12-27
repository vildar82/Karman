import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Excalidraw } from '@excalidraw/excalidraw';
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
import { createBrowserNotesApi } from './notes/api';
import type { Note, NotesApi } from './notes/api';
import { createAutosave, type SaveStatus } from './notes/autosave';

function NoteEditor({ note, language, api, onBack, tasks, openNote, anchor }: {
  note: Note; language: Language; api: NotesApi; onBack: () => void; tasks: TaskApi;
  openNote: (key: string, element?: string) => Promise<boolean>; anchor?: string;
}) {
  const text = messages[language];
  const [title, setTitle] = useState(note.title);
  const links = useCanvasTasks(note.document.elements, anchor);
  const [status, setStatus] = useState<SaveStatus>('idle');
  const [saves] = useState(() => createAutosave(note, api, setStatus));
  const error = status === 'failed' || status === 'conflict';
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const theme = dark ? 'dark' : 'light';

  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const update = () => setDark(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!saves.flush()) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      saves.cancel();
    };
  }, [saves]);

  return (
    <div className="editor" data-theme={theme}>
      <header className="editor-header">
        <button type="button" disabled={error} onClick={() => { if (saves.flush()) onBack(); }}>
          {text.backToNotes}
        </button>
        <input aria-label={text.title} maxLength={120} value={title} placeholder={text.untitledNote}
          onChange={event => {
            setTitle(event.target.value);
            saves.rename(event.target.value);
          }} />
        <Tasks api={tasks} language={language} disabled={error || status === 'saving'} openNote={openNote}
          current={{ key: 'note:' + note.id, title, revision: saves.revision,
            selection: links.selection, focus: links.focus }} />
        <div className="save-status">
          <span role={error ? 'alert' : 'status'}>{status !== 'idle' && saveLabels[language][status]}</span>
          {status === 'failed' && <button type="button" onClick={saves.flush}>{text.retry}</button>}
        </div>
      </header>
      {links.missing && <p className="fragment-warning" role="status">{taskLabels[language].missingFragment}
        <button aria-label={taskLabels[language].close} onClick={links.dismiss}>×</button></p>}
      <div className="canvas">
        <Excalidraw theme={theme} excalidrawAPI={links.setApi} initialData={{ elements: note.document.elements }}
          langCode={language === 'ru' ? 'ru-RU' : 'en'}
          UIOptions={{ tools: { image: false } }} onChange={saves.draw} />
      </div>
    </div>
  );
}

export function App({ language }: { language: Language }) {
  const text = messages[language];
  const [notesApi] = useState(() => createBrowserNotesApi(localStorage));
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
    try {
      setTrashError(await restoreNote(item) ? '' : undo.labels.changed);
      setNotes(notesApi.list(query));
    } catch { setTrashError(undo.labels.failed); }
  }

  function remove(id: string) {
    try {
      const item = notes.find(n => n.id === id);
      const removed = item && notesApi.remove(id, item.revision);
      setTrashError(removed ? '' : text.deleteError);
      if (removed) undo.show('note', id, item.revision);
      setNotes(notesApi.list(query));
    } catch { setTrashError(text.deleteError); }
  }
  const [openNote, setOpenNote] = useState<Note>();
  const [error, setError] = useState(false);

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

  function createNote() {
    try {
      setAnchor(undefined);
      setOpenNote(notesApi.create(text.untitledNote));
      setError(false);
    } catch {
      setError(true);
    }
  }

  if (openNote) {
    return <NoteEditor key={openNote.id} note={openNote} language={language} api={notesApi}
      anchor={anchor} tasks={tasks} openNote={openLinked} onBack={() => {
      setAnchor(undefined);
      setQuery('');
      setTrashError('');
      setNotes(notesApi.list());
      setOpenNote(undefined);
    }} />;
  }

  return <NotesList language={language} notes={notes} createNote={createNote} remove={remove}
    notice={undo.render(false, restore)}
    query={query} search={value => {
      setQuery(value);
      setNotes(notesApi.list(value));
      setTrashError('');
    }}
    taskButton={<>
      <Tasks api={tasks} language={language} openNote={openLinked} />
      <Trash language={language} tasks={tasks} list={notesApi.trash}
        restoreNote={restoreNote}
        refresh={() => { undo.clear(); setTrashError(''); setNotes(notesApi.list(query)); }} />
    </>}
    open={id => { setAnchor(undefined); setOpenNote(notesApi.get(id)); }}
    error={trashError || (error ? text.storageError : '')} />;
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