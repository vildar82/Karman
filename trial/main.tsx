import { useEffect, useReducer, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Excalidraw } from '@excalidraw/excalidraw';
import { canvasOptions, initialElements, onDuplicate } from '../src/notes/canvas';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { Trash, type TrashTarget, useTrashNotice } from '../src/Trash';
import type { TrashItem } from './backend/lib/taskModel';
import { NotesList } from '../src/App';
import { getLanguage, messages } from '../src/i18n';
import '../src/styles.css';
import './telegram.css';
import { Tasks } from '../src/tasks/Tasks';
import { isId } from './backend/lib/taskModel';
import { taskLabels } from '../src/tasks/labels';
import { useCanvasTasks } from '../src/tasks/canvas';
import type { Board, Card, Result, TaskApi, TaskRequest } from './backend/lib/taskModel';
import type { Request } from './backend/lib/note';
import { createSaves } from './saves';
import { Backups } from './Backups';
import { Attachments } from './Attachments';
import { ManageAccess, SharedInbox } from './Sharing';
import { SharedTask } from './SharedTask';
import { shareLabels } from './shareLabels';
import type { SharedItem, ShareRequest, ShareResult } from './backend/lib/sharing';
import type { FileRequest, FileResponse } from './backend/lib/attachments';
import type { BackupRequest } from './backend/lib/archive';
import type { Note, Status } from './saves';

type Entry = { id: string; title: string | null; legacy: number; revision: number };
type Theme = 'dark' | 'light';
type Input = Request | TaskRequest | BackupRequest | FileRequest | ShareRequest;
type WebApp = {
  colorScheme: Theme;
  onEvent(event: 'themeChanged', handler: () => void): void;
  enableClosingConfirmation?(): void;
  disableClosingConfirmation?(): void;
  ready(): void;
  expand(): void;
  disableVerticalSwipes?(): void;
  initDataUnsafe?: { start_param?: string; user?: { language_code?: string; allows_write_to_pm?: boolean } };
  requestWriteAccess?(callback: (allowed: boolean) => void): void;
  Serverless?: {
    call(name: string, input: Input,
      done: (error: unknown, result: unknown) => void): void;
  };
};
const app = (window as Window & { Telegram?: { WebApp?: WebApp } }).Telegram?.WebApp;
const language = getLanguage(navigator.language, app?.initDataUnsafe?.user?.language_code);
const text = messages[language];
const start = app?.initDataUnsafe?.start_param ?? new URLSearchParams(location.search).get('tgWebAppStartParam');
const target = start?.startsWith('task_') ? start.slice(5) : undefined;
const invitation = start?.startsWith('share_') ? start.slice(6) : undefined;
const share = shareLabels[language];
if (invitation) {
  const url = new URL(location.href);
  url.searchParams.delete('tgWebAppStartParam');
  history.replaceState(history.state, '', url);
}

async function allowReminder() {
  if (!app?.requestWriteAccess || app.initDataUnsafe?.user?.allows_write_to_pm) return true;
  return new Promise<boolean>(resolve => {
    const timeout = setTimeout(() => resolve(false), 60000);
    app.requestWriteAccess!(allowed => { clearTimeout(timeout); resolve(allowed); });
  });
}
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

function call(input: Input, endpoint = 'note'): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (!app?.Serverless) return reject(Error('SDK unavailable'));
    const timeout = setTimeout(() => reject(Error('Timeout')), 15000);
    app.Serverless.call(endpoint, input, (error, result) => {
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve(result);
    });
  });
}

const fileCall = (input: FileRequest) => call(input, 'attachments') as Promise<FileResponse>;
const shareCall = (input: ShareRequest) => call(input, 'sharing') as Promise<ShareResult>;

function taskFiles(card: Card, changed: (revision: number) => void, dirty: boolean) {
  const target = { kind: 'task', id: card.id, revision: card.revision } as const;
  const title = '#' + card.number + ' · ' + card.title;
  return <div className="task-actions record-actions" key={card.id}>
    <Attachments language={language} title={title} target={target} changed={changed}
      call={fileCall} allowWrite={allowReminder} />
    <ManageAccess language={language} target={target} title={title} call={shareCall} dirty={dirty} />
  </div>;
}

const taskApi: TaskApi = {
  async board() {
    const result = await call({ action: 'board' }, 'tasks') as Board;
    if (!Array.isArray(result?.tasks) || !Array.isArray(result.notes)) throw Error('Invalid task board');
    return result;
  },
  read: id => call({ action: 'read', id }, 'tasks') as Promise<Card | null>,
  async change(input) {
    const result = await call(input, 'tasks') as Result;
    if (typeof result?.ok !== 'boolean' || (result.ok && input.action !== 'delete' && result.card?.id !== input.id)) {
      throw Error('Invalid task acknowledgement');
    }
    return result;
  },
};

function protectDraft(active: boolean) {
  if (active) app?.enableClosingConfirmation?.();
  else app?.disableClosingConfirmation?.();
}

function signature(elements: readonly ExcalidrawElement[]) {
  return elements.map(e => e.id + ':' + e.versionNonce).join(',');
}

function Editor({ note, theme, back, reload, openLinked, anchor, shared, inbox }: {
  shared?: SharedItem; inbox?: () => void;
  openLinked: (key: string, element?: string) => Promise<boolean>; anchor?: string;
  note: Note; theme: Theme; back: () => void; reload: (current: Note) => void;
}) {
  const [title, setTitle] = useState(note.title);
  const [status, setStatus] = useState<Status>(note.revision ? 'saved' : 'saving');
  const [saves] = useState(() => createSaves(note, async input => {
    // After an explicit conflict copy the new ID belongs to the recipient's own notebook.
    if (!shared || !('content' in input) || input.id !== shared.id) return call(input);
    const { kind, id, owner, handle } = shared;
    const result = await shareCall({ action: 'saveNote', kind, id, owner, handle, title: input.title!,
      revision: input.revision, content: input.content });
    return { id, revision: result.revision, conflict: result.error === 'conflict',
      revoked: result.error === 'unavailable', unsupported: result.error === 'invalid' };
  }, setStatus));
  const [, refreshTarget] = useReducer(n => n + 1, 0);
  const [elements] = useState(() => initialElements(JSON.parse(note.content).elements));
  const links = useCanvasTasks(elements, anchor);
  const current = saves.target();
  const access = current.id === shared?.id ? shared : undefined;
  const readOnly = access?.role === 'view';
  const target = { kind: current.legacy ? 'first' : 'note', id: current.id, revision: current.revision } as const;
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
    if (readOnly) return;
    const visible = scene.filter(e => !e.isDeleted);
    const next = signature(visible);
    if (next === previous.current) return;
    previous.current = next;
    if (interacted.current) saves.change({ content: JSON.stringify({ version: 1, elements: visible }) });
  }

  function copy() {
    const name = (labels.copyTitle + ' · ' + title).slice(0, 120);
    setTitle(name);
    saves.copy(name);
  }

  return <div className="editor">
    <header className="editor-header">
      {access ? <>
        <button disabled={status === 'saving'} onClick={() => {
          if (status === 'saved' || window.confirm(share.discard)) inbox?.();
        }}>{share.back}</button>
        <small>{share[access.role]} · {share.owner} {access.owner}</small>
        {status === 'saved' &&
          <button onClick={() => reload(current)}>{taskLabels[language].reload}</button>}
      </> : <button disabled={status !== 'saved'} onClick={back}>{text.backToNotes}</button>}
      <input aria-label={labels.title} readOnly={readOnly} maxLength={120} placeholder={text.untitledNote} value={title}
        onChange={e => { setTitle(e.target.value); saves.change({ title: e.target.value }); }} />
      <Attachments key={current.id} language={language} title={title || text.untitledNote} disabled={status !== 'saved'}
        target={access ? { ...target, access } : target}
        call={fileCall} allowWrite={allowReminder}
        changed={revision => { saves.filesChanged(revision); refreshTarget(); }} />
      {!access && <ManageAccess language={language} title={title || text.untitledNote} disabled={status !== 'saved'}
        target={target} call={shareCall} />}
      {!access && <Tasks api={taskApi} language={language} disabled={status !== 'saved'} allowReminder={allowReminder}
        attachments={taskFiles}
        openNote={openLinked} protect={protectDraft} current={{
          key: (current.legacy ? 'first:' : 'note:') + current.id, title, revision: current.revision,
          selection: links.selection, focus: links.focus,
        }} />}
      {!readOnly && <span role="status">
        {status === 'revoked' || status === 'unsupported' ? share[status] : labels[status]}
      </span>}
      {(status === 'failed' || status === 'unsupported') && <button onClick={saves.retry}>{text.retry}</button>}
      {(status === 'conflict' || status === 'revoked') && <>
        <button onClick={copy}>{access ? share.local : labels.copy}</button>
        {status === 'conflict' && <button onClick={() => {
          if (window.confirm(labels.discard)) reload(saves.target());
        }}>{labels.reload}</button>}
      </>}
    </header>
    {links.missing && <p className="fragment-warning" role="status">{taskLabels[language].missingFragment}
      <button aria-label={taskLabels[language].close} onClick={links.dismiss}>×</button></p>}
    <main className="canvas" onPointerDownCapture={() => { interacted.current = true; }}
      onKeyDownCapture={() => { interacted.current = true; }} onPasteCapture={() => { interacted.current = true; }}>
      <Excalidraw excalidrawAPI={links.setApi} theme={theme} langCode={language === 'ru' ? 'ru-RU' : 'en'}
        viewModeEnabled={readOnly ? true : undefined} validateEmbeddable={access ? false : undefined}
        initialData={{ elements, scrollToContent: true }} onChange={change}
        UIOptions={canvasOptions} onDuplicate={onDuplicate} />
    </main>
  </div>;
}

function Karman() {
  const [token, setToken] = useState(invitation);
  const [inbox, setInbox] = useState(!!invitation);
  const [shared, setShared] = useState<SharedItem>();
  const [sharedTask, setSharedTask] = useState<Card>();
  const [initialTask, setInitialTask] = useState(isId(target) ? target : undefined);
  const [theme, setTheme] = useState<Theme>(app?.colorScheme ?? 'light');
  const [entries, setEntries] = useState<Entry[]>();
  const [note, setNote] = useState<Note>();
  const [anchor, setAnchor] = useState<string>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  const [query, setQuery] = useState('');
  const undo = useTrashNotice(language);
  const [trashError, setTrashError] = useState('');
  const [searching, setSearching] = useState(false);
  const sequence = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  async function list() {
    clearTimeout(timer.current);
    sequence.current++;
    setQuery('');
    setTrashError('');
    setBusy(false);
    setEntries(undefined);
    setInbox(false);
    setShared(undefined);
    setSharedTask(undefined);
    setAnchor(undefined);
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
    if (!invitation) void list();
  }, []);

  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);

  function showInbox() {
    setInitialTask(undefined);
    setError(false);
    setShared(undefined);
    setSharedTask(undefined);
    setNote(undefined);
    setToken(undefined);
    setInbox(true);
  }

  function denied() {
    showInbox();
    setError(true);
  }

  function openShared(item: SharedItem, data: ShareResult) {
    setInbox(false);
    setShared(item);
    setAnchor(undefined);
    setError(false);
    setSharedTask(data.task);
    if (data.note) setNote({ ...data.note, title: data.note.title ?? labels.first, legacy: item.kind === 'first' });
  }

  if (inbox) return <SharedInbox language={language} call={shareCall} token={token} revoked={error}
    consumed={() => setToken(undefined)} close={() => { setToken(undefined); void list(); }} open={openShared} />;

  if (sharedTask && shared) return <SharedTask initial={sharedTask} access={shared} language={language}
    call={shareCall} files={fileCall} tasks={taskApi} back={showInbox} denied={denied} protect={protectDraft} />;

  if (!entries && !note) return <main className="notes">{error
    ? <><p role="alert">{labels.load}</p><button onClick={list}>{text.retry}</button></>
    : labels.loading}</main>;

  function search(value: string) {
    setQuery(value);
    setSearching(true);
    setTrashError('');
    setError(false);
    setBusy(true);
    const request = ++sequence.current;
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      try {
        const result = await call({ action: 'list', query: value, first: labels.first, untitled: text.untitledNote });
        if (!Array.isArray(result)) throw Error('Invalid list');
        if (sequence.current === request) setEntries(result);
      } catch {
        if (sequence.current === request) setError(true);
      } finally {
        if (sequence.current === request) {
          setSearching(false);
          setBusy(false);
        }
      }
    }, 200);
  }

  async function remove(entry: Entry) {
    setBusy(true);
    setTrashError('');
    try {
      const { id, revision, legacy } = entry;
      const result = await call({ action: 'delete', legacy: Boolean(legacy), id, revision }) as { deleted?: boolean };
      if (result.deleted !== true) throw Error('Delete conflict');
      setEntries(items => items?.filter(item => item.id !== id || item.legacy !== legacy));
      undo.show(legacy ? 'first' : 'note', id, revision);
    } catch { setTrashError(text.deleteError); }
    finally { setBusy(false); }
  }

  async function restoreNote({ kind, id, revision }: TrashTarget) {
    const result = await call({ action: 'restore', legacy: kind === 'first', id, revision });
    return (result as { restored?: boolean })?.restored === true;
  }

  async function restore(item: TrashTarget) {
    setBusy(true);
    try {
      if (await restoreNote(item)) return search(query);
      setTrashError(undo.labels.changed);
    } catch { setTrashError(undo.labels.failed); }
    setBusy(false);
  }

  async function open(entry: Pick<Entry, 'id' | 'legacy'>, element?: string) {
    setInitialTask(undefined);
    setError(false);
    setBusy(true);
    try {
      const legacy = Boolean(entry.legacy);
      const row = await call(legacy ? { action: 'load', id: entry.id } : { action: 'open', id: entry.id }) as Note;
      const doc = JSON.parse(row.content);
      if (row.id !== entry.id || doc.version !== 1 || !Array.isArray(doc.elements)) throw Error('Invalid note');
      setAnchor(element);
      setShared(undefined);
      setNote({ ...row, legacy, title: row.title ?? labels.first });
      return true;
    } catch { setError(true); return false; }
    finally { setBusy(false); }
  }

  function openLinked(key: string, element?: string) {
    const [kind, id] = key.split(':');
    return open({ id, legacy: Number(kind === 'first') }, element);
  }

  async function reload(current: Note) {
    if (!shared || shared.id !== current.id) return open({ ...current, legacy: Number(current.legacy) });
    setBusy(true);
    setError(false);
    const { kind, id, owner, handle } = shared;
    try {
      const data = await shareCall({ action: 'open', kind, id, owner, handle });
      if (data.error === 'unavailable') return denied();
      if (data.note?.id !== id) setError(true);
      else openShared(shared, data);
    } catch { setError(true); }
    finally { setBusy(false); }
  }

  if (note) return <>
    {error && <p role="alert">{shared ? share.unavailable : labels.load}</p>}
    <fieldset className="workspace" disabled={busy} inert={busy}>
      <Editor key={Number(note.legacy) + ':' + note.id + ':' + note.revision} note={note} theme={theme}
        back={list} openLinked={openLinked} anchor={anchor}
        reload={reload} shared={shared} inbox={showInbox} />
    </fieldset>
  </>;

  const notes = entries!.map(entry => ({
    entry,
    id: entry.legacy + ':' + entry.id,
    title: (entry.title ?? labels.first) || text.untitledNote,
  }));
  const find = (id: string) => notes.find(n => n.id === id)!.entry;
  return <NotesList language={language} notes={notes} busy={busy} searching={searching}
    taskButton={<>
      <Tasks api={taskApi} language={language} disabled={busy} openNote={openLinked} protect={protectDraft}
        initialTask={initialTask} allowReminder={allowReminder} attachments={taskFiles} />
      <button className="task-launch shared-launch" disabled={busy} onClick={showInbox}>{share.incoming}</button>
      <Backups language={language} disabled={busy} call={input => call(input, 'backups')}
        refresh={() => search(query)} />
      <Trash language={language} tasks={taskApi} disabled={busy} refresh={() => { undo.clear(); search(query); }}
        list={() => call({ action: 'trash' }) as Promise<TrashItem[]>}
        restoreNote={restoreNote} />
    </>}
    notice={undo.render(busy, restore)}
    error={trashError || (error ? labels.load : undefined)}
    query={query} search={search} remove={id => remove(find(id))} open={id => open(find(id))}
    createNote={() => {
      setError(false);
      setAnchor(undefined);
      setNote({ id: crypto.randomUUID(), revision: 0, legacy: false,
        title: text.untitledNote + ' ' + (entries!.length + 1), content: '{"version":1,"elements":[]}' });
    }} />;
}

createRoot(document.getElementById('root')!).render(<Karman />);