import { useRef, useState } from 'react';
import { Excalidraw } from '@excalidraw/excalidraw';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import '@excalidraw/excalidraw/index.css';
import brandIcon from '../assets/brand/karman-icon.svg';
import { formatNoteCount, messages } from './i18n';
import type { Language } from './i18n';
import { createBrowserNotesApi } from './notes/api';
import type { Note, NotesApi } from './notes/api';

function NoteEditor({ note, language, api, onBack }: {
  note: Note; language: Language; api: NotesApi; onBack: () => void;
}) {
  const text = messages[language];
  const [title, setTitle] = useState(note.title);
  const currentTitle = useRef(note.title);
  const saved = useRef(note);
  const lastSaved = useRef(JSON.stringify(note.document.elements));
  const currentElements = useRef(note.document.elements);
  const [error, setError] = useState(false);

  function save(elements: readonly ExcalidrawElement[]) {
    currentElements.current = elements;
    const serialized = JSON.stringify(elements);
    if (serialized === lastSaved.current && currentTitle.current === saved.current.title) {
      setError(false);
      return;
    }
    try {
      saved.current = api.save(note.id, { version: 1, elements }, currentTitle.current, saved.current.revision);
      lastSaved.current = serialized;
      setError(false);
    } catch {
      setError(true);
    }
  }

  return (
    <div className="editor">
      <header className="editor-header">
        <button type="button" disabled={error} onClick={onBack}>{text.backToNotes}</button>
        <input aria-label={text.title} maxLength={120} value={title} placeholder={text.untitledNote}
          onChange={event => {
            currentTitle.current = event.target.value;
            setTitle(event.target.value);
            save(currentElements.current);
          }} />
        {error && <><span role="alert">{text.storageError}</span>
          <button type="button" onClick={() => save(currentElements.current)}>{text.retry}</button></>}
      </header>
      <div className="canvas">
        <Excalidraw initialData={{ elements: note.document.elements }}
          langCode={language === 'ru' ? 'ru-RU' : 'en'}
          UIOptions={{ tools: { image: false } }} onChange={save} />
      </div>
    </div>
  );
}

export function App({ language }: { language: Language }) {
  const text = messages[language];
  const [notesApi] = useState(() => createBrowserNotesApi(localStorage));
  const [notes, setNotes] = useState(() => notesApi.list());
  const [deleteError, setDeleteError] = useState(false);
  const [query, setQuery] = useState('');

  function remove(id: string) {
    try {
      const item = notes.find(n => n.id === id);
      setDeleteError(!item || !notesApi.remove(id, item.revision));
      setNotes(notesApi.list(query));
    } catch { setDeleteError(true); }
  }
  const [openNote, setOpenNote] = useState<Note>();
  const [error, setError] = useState(false);

  function createNote() {
    try {
      setOpenNote(notesApi.create(text.untitledNote));
      setError(false);
    } catch {
      setError(true);
    }
  }

  if (openNote) {
    return <NoteEditor key={openNote.id} note={openNote} language={language} api={notesApi} onBack={() => {
      setQuery('');
      setDeleteError(false);
      setNotes(notesApi.list());
      setOpenNote(undefined);
    }} />;
  }

  return <NotesList language={language} notes={notes} createNote={createNote} remove={remove}
    query={query} search={value => { setQuery(value); setNotes(notesApi.list(value)); setDeleteError(false); }}
    open={id => setOpenNote(notesApi.get(id))}
    error={deleteError ? text.deleteError : error ? text.storageError : ''} />;
}

export function NotesList({ language, notes, createNote, open, error, busy, remove, query, search, searching }: {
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
  const [pending, setPending] = useState<string>();
  return (
    <div className="app">
      <header className="app-header">
        <div className="brand">
          <img src={brandIcon} alt="" width="36" height="36" />
          <span>{text.appName}</span>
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
          onChange={e => { setPending(undefined); search(e.target.value); }} />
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
              {pending === note.id ? <>
                <div className="question">{text.confirm} <strong>{note.title}</strong></div>
                <button disabled={busy} onClick={() => setPending(undefined)}>{text.cancel}</button>
                <button className="remove" disabled={busy} onClick={() => {
                  setPending(undefined);
                  remove(note.id);
                }}>{text.remove}</button>
              </> : <>
                <button className="open" disabled={busy} onClick={() => open(note.id)}>
                  {note.title || text.untitledNote}
                </button>
                <button className="remove" disabled={busy} aria-label={text.remove + ' · ' + note.title}
                  onClick={() => setPending(note.id)}>{text.remove}</button>
              </>}
            </li>)}
          </ul>
        )}
      </main>
    </div>
  );
}