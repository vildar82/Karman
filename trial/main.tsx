import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Excalidraw } from '@excalidraw/excalidraw';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { NotesList } from '../src/App';
import { getLanguage, messages } from '../src/i18n';
import '../src/styles.css';
import './telegram.css';
import type { Request } from './backend/lib/note';
import { createSaves } from './saves';
import type { Note, Status } from './saves';

type Entry = { id: string; title: string; legacy: number };
type Theme = 'dark' | 'light';
type WebApp = {
  colorScheme: Theme;
  onEvent(event: 'themeChanged', handler: () => void): void;
  enableClosingConfirmation?(): void;
  disableClosingConfirmation?(): void;
  ready(): void;
  expand(): void;
  disableVerticalSwipes?(): void;
  initDataUnsafe?: { user?: { language_code?: string } };
  Serverless?: { call(name: string, input: Request, done: (error: unknown, result: unknown) => void): void };
};
const app = (window as Window & { Telegram?: { WebApp?: WebApp } }).Telegram?.WebApp;
const language = getLanguage(navigator.language, app?.initDataUnsafe?.user?.language_code);
const text = messages[language];
document.documentElement.lang = language;
document.title = text.appName;
const labels = language === 'ru' ? {
  first: 'Первый рисунок', loading: 'Загрузка…', load: 'Не удалось загрузить заметки. Откройте в Telegram.',
  saving: 'Сохраняем…', saved: 'Сохранено', failed: 'Не удалось сохранить',
  conflict: 'Заметка изменилась на другом устройстве', copy: 'Сохранить копию',
  reload: 'Загрузить актуальную', discard: 'Отменить местные правки и загрузить серверную версию?',
  title: 'Название', copyTitle: 'Копия',
} : {
  first: 'First drawing', loading: 'Loading…', load: 'Could not load notes. Open in Telegram.',
  saving: 'Saving…', saved: 'Saved', failed: 'Save failed',
  conflict: 'Note changed on another device', copy: 'Save a copy',
  reload: 'Load latest', discard: 'Discard local edits and load the server version?',
  title: 'Title', copyTitle: 'Copy',
};

function call(input: Request): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (!app?.Serverless) return reject(Error('SDK unavailable'));
    const timeout = setTimeout(() => reject(Error('Timeout')), 15000);
    app.Serverless.call('note', input, (error, result) => {
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve(result);
    });
  });
}

function signature(elements: readonly ExcalidrawElement[]) {
  return elements.map(e => e.id + ':' + e.versionNonce).join(',');
}

function Editor({ note, theme, back, reload }: {
  note: Note; theme: Theme; back: () => void; reload: (current: Note) => void;
}) {
  const [title, setTitle] = useState(note.title);
  const [legacy, setLegacy] = useState(note.legacy);
  const [status, setStatus] = useState<Status>(note.revision ? 'saved' : 'saving');
  const [saves] = useState(() => createSaves(note, call, setStatus));
  const [elements] = useState<readonly ExcalidrawElement[]>(() => JSON.parse(note.content).elements);
  const previous = useRef(signature(elements));
  const interacted = useRef(false);

  useEffect(() => {
    if (!note.revision) saves.retry();
    return saves.cancel;
  }, [note, saves]);

  useEffect(() => {
    if (status === 'saved') return;
    app?.enableClosingConfirmation?.();
    return () => app?.disableClosingConfirmation?.();
  }, [status]);

  function change(scene: readonly ExcalidrawElement[]) {
    const visible = scene.filter(e => !e.isDeleted);
    const next = signature(visible);
    if (next === previous.current) return;
    previous.current = next;
    if (interacted.current) saves.change({ content: JSON.stringify({ version: 1, elements: visible }) });
  }

  function copy() {
    const name = (labels.copyTitle + ' · ' + title).slice(0, 120);
    setLegacy(false);
    setTitle(name);
    saves.copy(name);
  }

  return <div className="editor">
    <header className="editor-header">
      <button disabled={status !== 'saved'} onClick={back}>{text.backToNotes}</button>
      {legacy ? <strong>{title}</strong> :
        <input aria-label={labels.title} maxLength={120} placeholder={text.untitledNote} value={title}
          onChange={e => { setTitle(e.target.value); saves.change({ title: e.target.value }); }} />}
      <span role="status">{labels[status]}</span>
      {status === 'failed' && <button onClick={saves.retry}>{text.retry}</button>}
      {status === 'conflict' && <>
        <button onClick={copy}>{labels.copy}</button>
        <button onClick={() => { if (window.confirm(labels.discard)) reload(saves.target()); }}>{labels.reload}</button>
      </>}
    </header>
    <main className="canvas" onPointerDownCapture={() => { interacted.current = true; }}
      onKeyDownCapture={() => { interacted.current = true; }} onPasteCapture={() => { interacted.current = true; }}>
      <Excalidraw theme={theme} langCode={language === 'ru' ? 'ru-RU' : 'en'}
        initialData={{ elements, scrollToContent: true }} onChange={change}
        UIOptions={{ tools: { image: false } }} />
    </main>
  </div>;
}

function Karman() {
  const [theme, setTheme] = useState<Theme>(app?.colorScheme ?? 'light');
  const [entries, setEntries] = useState<Entry[]>();
  const [note, setNote] = useState<Note>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  async function list() {
    setEntries(undefined);
    setNote(undefined);
    setError(false);
    try {
      const result = await call({ action: 'list' });
      if (!Array.isArray(result)) throw Error('Invalid list');
      setEntries(result);
    } catch { setError(true); }
  }

  useEffect(() => {
    app?.ready();
    app?.expand();
    app?.disableVerticalSwipes?.();
    app?.onEvent?.('themeChanged', () => setTheme(app.colorScheme));
    void list();
  }, []);

  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);

  if (!entries) return <main className="notes">{error
    ? <><p role="alert">{labels.load}</p><button onClick={list}>{text.retry}</button></>
    : labels.loading}</main>;

  async function open(entry: Entry) {
    setError(false);
    setBusy(true);
    try {
      const legacy = Boolean(entry.legacy);
      const row = await call({ action: legacy ? 'load' : 'open', id: entry.id }) as Note;
      const doc = JSON.parse(row.content);
      if (row.id !== entry.id || doc.version !== 1 || !Array.isArray(doc.elements)) throw Error('Invalid note');
      setNote({ ...row, legacy, title: legacy ? labels.first : row.title });
    } catch { setError(true); }
    finally { setBusy(false); }
  }

  if (note) return <>
    {error && <p role="alert">{labels.load}</p>}
    <fieldset className="workspace" disabled={busy} inert={busy}>
      <Editor key={note.id + ':' + note.revision} note={note} theme={theme} back={list}
        reload={current => open({ ...current, legacy: Number(current.legacy) })} />
    </fieldset>
  </>;

  const notes = entries.map(entry => ({
    entry,
    id: entry.legacy + ':' + entry.id,
    title: entry.legacy ? labels.first : entry.title || text.untitledNote,
  }));
  return <NotesList language={language} notes={notes} busy={busy} error={error ? labels.load : undefined}
    open={id => open(notes.find(n => n.id === id)!.entry)}
    createNote={() => {
      setError(false);
      setNote({ id: crypto.randomUUID(), revision: 0, legacy: false,
        title: text.untitledNote + ' ' + (entries.length + 1), content: '{"version":1,"elements":[]}' });
    }} />;
}

createRoot(document.getElementById('root')!).render(<Karman />);