import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { newFields, validSchedule } from '../../trial/backend/lib/taskModel';
import { nextOccurrence } from '../../trial/backend/lib/recurrence';
import type { Board, Card, Failure, Fields, Link, Mutation, NoteRef, Source } from '../../trial/backend/lib/taskModel';
import type { Section, Summary, TaskApi } from '../../trial/backend/lib/taskModel';
import { messages } from '../i18n';
import { useTrashNotice } from '../Trash';
import type { Language } from '../i18n';
import { taskLabels } from './labels';
import { fieldsOf, TaskForm } from './TaskForm';
import { TaskList, useTaskFilters } from './TaskList';
import type { BoardPosition } from './TaskBoard';
import { TaskTags } from './TaskTags';
import './tasks.css';

type CurrentNote = NoteRef & {
  selection: () => { title: string; element?: string };
  focus: (element?: string) => void;
};
type Props = {
  initialTask?: string;
  allowReminder?: () => Promise<boolean>;
  attachments?: (card: Card, changed: (revision: number) => void, dirty: boolean) => React.ReactNode;
  api: TaskApi;
  language: Language;
  current?: CurrentNote;
  openNote: (key: string, element?: string) => Promise<boolean>;
  protect?: (active: boolean) => void;
  disabled?: boolean;
};
type View = 'list' | 'form' | 'pickTask' | 'pickNote';
type Fragment = ReturnType<CurrentNote['selection']> & { task?: string };
type ErrorKey = Failure['error'] | 'failed' | 'offline' | 'permission' | 'stale';
type Choice = 'close' | 'list' | 'refresh' | 'copy';

const viewKey = 'karman.tasks.view';
function prefersBoard() {
  try { return localStorage.getItem(viewKey) === 'board'; }
  catch { return false; }
}

function related(tasks: Summary[], key?: string) {
  return key ? tasks.filter(task => task.links.some(link => link.key === key)) : tasks;
}

export function Tasks(props: Props) {
  const { current, language, disabled, api } = props;
  const [fragment, setFragment] = useState<Fragment | undefined>(
    props.initialTask ? { title: '', task: props.initialTask } : undefined);
  const [count, setCount] = useState(0);
  const key = current?.key;
  useEffect(() => {
    if (!key || fragment) return;
    let active = true;
    void api.board().then(board => {
      if (active) setCount(related(board.tasks, key).length);
    }).catch(() => { if (active) setCount(0); });
    return () => { active = false; };
  }, [key, api, fragment]);

  const t = taskLabels[language];
  return <>
    <button className="task-launch" disabled={disabled}
      onClick={() => setFragment(current?.selection() ?? { title: '' })}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m3 6 2 2 4-4m-6 13 2 2 4-4M13 6h8m-8 11h8" />
      </svg>
      {t.tasks}{key && count > 0 ? ' · ' + count : ''}
    </button>
    {fragment && createPortal(<TaskDialog {...props} fragment={fragment} close={() => setFragment(undefined)} />,
      document.body)}
  </>;
}

function TaskDialog({
  api, current, language, openNote, protect, fragment, close, allowReminder, attachments,
}: Props & {
  fragment: Fragment;
  close: () => void;
}) {
  const t = taskLabels[language];
  const dialog = useRef<HTMLDialogElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [board, setBoard] = useState<Board>();
  const [view, setView] = useState<View>('list');
  const [kanban, setKanban] = useState(prefersBoard);
  const position = useRef<BoardPosition>({ left: 0, tops: {} });
  function switchView(board: boolean) {
    setKanban(board);
    try { localStorage.setItem(viewKey, board ? 'board' : 'list'); }
    catch { /* The view still works when storage is unavailable. */ }
  }
  const filters = useTaskFilters();
  const pickerFilters = useTaskFilters();
  const listPosition = useRef(0);
  const [editing, setEditing] = useState(false);
  const [card, setCard] = useState<Card>();
  const [draft, setDraft] = useState<Fields>(newFields);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorKey>();
  const [pending, setPending] = useState<Mutation>();
  const [choice, setChoice] = useState<Choice>();
  const [saved, setSaved] = useState(false);
  const [noteQuery, setNoteQuery] = useState('');
  const [linkedOnly, setLinkedOnly] = useState(!!current);
  const [origin, setOrigin] = useState<Source>();
  const [newId, setNewId] = useState('');
  const original = card ? fieldsOf(card) : { ...newFields(), title: origin ? fragment.title : '' };
  const dirty = view === 'form' && JSON.stringify(draft) !== JSON.stringify(original);
  const protectedDraft = dirty || !!pending;
  const busyRef = useRef(false);
  const undo = useTrashNotice(language);
  const [now, setNow] = useState(Date.now);
  const changedReminder = draft.reminder && draft.reminder.at !== card?.reminder?.at;
  const badRule = draft.repeat && (!validSchedule({ dueAt: draft.dueAt, repeat: draft.repeat }) ||
    !nextOccurrence(draft.dueAt!, draft.repeat, now));
  const dateError = badRule ? t.invalidRepeat : !validSchedule(draft) ? t.badTime :
    changedReminder && draft.reminder!.at <= now ? t.future : undefined;

  function source(): Source {
    return { key: current!.key, revision: current!.revision, element: fragment.element };
  }
  function title(n: NoteRef) {
    return (n.title ?? t.first) || messages[language].untitledNote;
  }
  function reset(next: View) {
    if (view === 'list' && scroll.current) listPosition.current = scroll.current.scrollTop;
    if (next === 'pickTask') pickerFilters.clear();
    setView(next);
    setChoice(undefined);
    setError(undefined);
    setSaved(false);
    setPending(undefined);
    setNoteQuery('');
    if (scroll.current) scroll.current.scrollTop = 0;
  }
  function showCard(value?: Card, completing = false) {
    if (view === 'list' && kanban) position.current.focus = value?.number;
    reset('form');
    setEditing(!value || completing);
    setCard(value);
    setDraft(value ? { ...fieldsOf(value), status: completing ? 'archive' : value.status } :
      { ...newFields(), title: linkedOnly ? fragment.title : '' });
    setOrigin(!value && linkedOnly && current ? source() : undefined);
    if (!value) setNewId(crypto.randomUUID());
  }
  async function load(work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setSaved(false);
    setError(undefined);
    setBusy(true);
    try { await work(); }
    catch { setError('failed'); }
    finally { busyRef.current = false; setBusy(false); }
  }
  function refresh() {
    return load(async () => {
      const latestBoard = await api.board();
      if (!board && fragment.task) {
        const initial = await api.read(fragment.task);
        if (initial) {
          position.current.focus = initial.number;
          showCard(initial);
        } else setError('missing');
      }
      setBoard(latestBoard);
      if (view === 'pickNote' && card) {
        const latest = await api.read(card.id);
        if (latest) { setCard(latest); setDraft(fieldsOf(latest)); }
        else { reset('list'); setError('missing'); }
      }
    });
  }
  function read(id: string) {
    return load(async () => {
      const value = await api.read(id);
      if (!value) { setError('missing'); return; }
      showCard(value);
    });
  }
  function move(task: Summary, status: Section) {
    if (pending || choice || task.status === status) return;
    if (status === 'doing' && doing >= 2) { setError('limit'); return; }
    return load(async () => {
      const value = await api.read(task.id);
      if (!value) { setError('missing'); return; }
      if (value.revision !== task.revision) { setError('stale'); return; }
      if (status === 'archive') showCard(value, true);
      else await persist({ action: 'edit', ...target(task), fields: { ...fieldsOf(value), status } });
    });
  }
  function send(input: Mutation) {
    return load(() => persist(input));
  }
  async function persist(input: Mutation) {
    setChoice(undefined);
    setPending(input);
    try {
      const result = await api.change(input);
      setPending(undefined);
      if (!result.ok) {
        setError(view === 'list' && input.action === 'edit' && result.error === 'conflict' ? 'stale' : result.error);
        return;
      }
      const value = result.card;
      setBoard(previous => {
        if (!previous) return previous;
        const others = previous.tasks.filter(task => task.id !== input.id);
        return { ...previous, tasks: value ? [value, ...others] : others };
      });
      if (input.action === 'delete') {
        reset('list');
        undo.show('task', input.id, input.revision);
        return;
      }
      if (input.action === 'restore') return;
      if (view === 'list' && input.action === 'edit') {
        position.current.focus = value?.number;
        return;
      }
      if (!value || view === 'pickTask') reset('list');
      else showCard(value);
      setSaved(true);
      if (value?.nextId && input.action === 'edit') {
        try { setBoard(await api.board()); } catch { setError('failed'); }
      }
    } catch { setError('offline'); }
  }

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    void refresh();
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, 15000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      el.close();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  useEffect(() => {
    if (!protectedDraft) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    protect?.(true);
    return () => { window.removeEventListener('beforeunload', warn); protect?.(false); };
  }, [protectedDraft, protect]);

  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = view === 'list' ? listPosition.current : 0;
  }, [view, editing]);

  useLayoutEffect(() => {
    if (view !== 'list' || busy || !position.current.focus) return;
    const selector = '[data-number="' + position.current.focus + '"]';
    const row = scroll.current?.querySelector<HTMLButtonElement>(selector);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    position.current.focus = undefined;
  }, [view, busy, board]);

  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport || view !== 'form') return;
    const style = dialog.current!.style;
    const resize = () => {
      style.setProperty('--available', viewport.height + 'px');
      style.top = viewport.offsetTop + 'px';
    };
    resize();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', resize);
      style.removeProperty('--available');
      style.removeProperty('top');
    };
  }, [view]);

  function leave(where: 'list' | 'close') {
    if (busyRef.current) return;
    if (protectedDraft) { setChoice(where); return; }
    if (where === 'close') close();
    else reset(view === 'pickNote' ? 'form' : 'list');
  }
  function confirm(choice: Choice) {
    setChoice(undefined);
    if (choice === 'close') close();
    if (choice === 'list') reset('list');
    if (choice === 'refresh' && card) void read(card.id);
    if (choice === 'copy') {
      setLinkedOnly(false);
      void send({ action: 'create', id: crypto.randomUUID(), title: draft.title, dueAt: draft.dueAt,
        description: draft.description, project: draft.project, milestones: draft.milestones, proof: draft.proof });
    }
  }
  async function submit() {
    if (busyRef.current || pending || choice || conflict || dateError) return;
    if (!draft.title.trim() || (card && !dirty) || (draft.status === 'archive' && !draft.proof.trim())) return;
    if (changedReminder && allowReminder) {
      setNow(Date.now());
      if (draft.reminder!.at <= Date.now()) return;
      busyRef.current = true;
      setBusy(true);
      try {
        if (!await allowReminder()) { setError('permission'); return; }
      } catch { setError('permission'); return; }
      finally { busyRef.current = false; setBusy(false); }
    }
    if (card) void send({ action: 'edit', ...target(card), fields: draft });
    else void send({ action: 'create', id: newId, title: draft.title,
      dueAt: draft.dueAt, reminder: draft.reminder, repeat: draft.repeat,
      project: draft.project, description: draft.description, source: origin });
  }
  function target(task: Summary) {
    return { id: task.id, revision: task.revision, operation: crypto.randomUUID() };
  }
  function go(link: Link) {
    if (link.key === current?.key) {
      close();
      current.focus(link.element);
    } else void load(async () => {
      if (await openNote(link.key, link.element)) close();
      else setError('note');
    });
  }
  const tasks = related(board?.tasks ?? [], linkedOnly ? current?.key : undefined);
  const doing = board?.tasks.filter(task => task.status === 'doing').length ?? 0;
  const choices = board?.notes.filter(n => !card?.links.some(l => l.key === n.key)) ?? [];
  const matches = choices.filter(n => title(n).toLowerCase().includes(noteQuery.trim().toLowerCase()));
  const heading = view === 'form' ? (card ? '#' + card.number : t.newTask)
    : view === 'pickNote' ? t.linkNote : view === 'pickTask' ? t.linkTask : t.tasks;
  const conflict = error === 'conflict' || error === 'missing';
  const following = card?.nextId && board?.tasks.find(task => task.id === card.nextId);

  return <dialog ref={dialog} className="tasks-dialog" data-view={view === 'list' && kanban ? 'board' : view}
    aria-label={t.tasks}
    onCancel={e => {
      e.preventDefault();
      if (choice) setChoice(undefined);
      else leave(view === 'list' ? 'close' : 'list');
    }}>
    <header className="task-bar">
      {view !== 'list' && <button className="task-icon" disabled={busy} onClick={() => leave('list')}
        aria-label={view === 'pickNote' ? t.cancel : t.back}>‹</button>}
      <h2>{heading}</h2>
      {view === 'list' && <div className="task-view" role="group" aria-label={t.view}>
        <button disabled={busy || protectedDraft} aria-pressed={!kanban} onClick={() => switchView(false)}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M1 3h2m2 0h10M1 8h2m2 0h10M1 13h2m2 0h10" stroke="currentColor" strokeWidth="2" />
          </svg>{t.list}
        </button>
        <button disabled={busy || protectedDraft} aria-pressed={kanban} onClick={() => switchView(true)}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M1 2h4v12H1zm5 0h4v8H6zm5 0h4v10h-4z" fill="currentColor" />
          </svg>{t.kanban}
        </button>
      </div>}
      {view === 'form' && <div className="task-tags"><TaskTags task={draft} text={t} /></div>}
      {view === 'form' && <button className="task-mode primary"
        disabled={busy || !!pending || !!choice || (editing && !!dateError)}
        onClick={() => setEditing(!editing)}>{editing ? t.preview : t.edit}</button>}
      {view === 'list' && <button className="task-icon reload" disabled={busy || protectedDraft} aria-label={t.reload}
        onClick={refresh}>↻</button>}
      <button className="task-icon close" disabled={busy} onClick={() => leave('close')}
        aria-label={t.close}>×</button>
    </header>
    <div ref={scroll} className="task-body">
      <fieldset disabled={busy || !!pending || !!choice} className="task-controls">
        {view === 'list' && board && <>
          {current && <div className="task-scope">
            <button aria-pressed={linkedOnly}
              onClick={() => { filters.clear(); setLinkedOnly(true); }}>{t.linkedTasks}</button>
            <button aria-pressed={!linkedOnly}
              onClick={() => { filters.clear(); setLinkedOnly(false); }}>{t.board}</button>
          </div>}
          {linkedOnly && current && <p className="task-context">{title(current)}</p>}
          <TaskList filters={filters} text={t} tasks={tasks} choose={task => read(task.id)}
            actions={<div className="task-actions">
              <button className="primary" onClick={() => showCard()}>{linkedOnly ? t.fromNote : t.add}</button>
              {linkedOnly && <button onClick={() => reset('pickTask')}>{t.linkTask}</button>}
            </div>}
            kanban={kanban ? { doing, move, position } : undefined}
            language={language} now={now}
            empty={linkedOnly ? t.emptyNote : t.empty} />
        </>}
        {view === 'pickTask' && board && current && <TaskList filters={pickerFilters} text={t} picker empty={t.noOther}
          language={language} now={now} tasks={board.tasks.filter(task => !task.links.some(l => l.key === current.key))}
          choose={task => send({ action: 'attach', ...target(task), source: source() })} />}
        {view === 'pickNote' && card && <>
          <input type="search" className="task-input" aria-label={t.searchNotes} placeholder={t.searchNotes}
            value={noteQuery} onChange={e => setNoteQuery(e.target.value)} />
          {!matches.length && <p className="tasks-empty">{choices.length ? t.noMatches : t.noOther}</p>}
          {matches.map(n => <button key={n.key} className="task-row"
            onClick={() => send({ action: 'attach', ...target(card), source: { key: n.key, revision: n.revision } })}>
            <span className="task-row-body">{title(n)}</span><span aria-hidden="true">+</span>
          </button>)}
        </>}
        {view === 'form' && <>
          <TaskForm editing={editing} key={'form-' + (card?.id ?? newId)}
            language={language} card={card} fields={draft}
            now={now} telegram={!!allowReminder}
            origin={origin && current ? title(current) : undefined} fragment={!!origin?.element}
            update={value => { setDraft(value); setSaved(false); if (!conflict) setError(undefined); }}
            submit={submit} />
          {following && <button disabled={dirty} onClick={() => read(following.id)}>
            {t.successor} · #{following.number}
          </button>}
          {card && attachments?.(card, revision => {
            const updated = { ...card, revision };
            setCard(updated);
            setBoard(previous => previous && {
              ...previous, tasks: [updated, ...previous.tasks.filter(item => item.id !== card.id)],
            });
          }, dirty)}
          {card && <section className="task-links">
            <h3>{t.linked} · {card.links.length}</h3>
            {dirty && <p className="notice">{t.saveFirst}</p>}
            {!card.links.length && <p className="notice">{t.emptyLinks}</p>}
            {card.links.map(link => {
              const note = board?.notes.find(n => n.key === link.key);
              const label = note ? title(note) : messages[language].untitledNote;
              return <div className="task-link" key={link.key}>
                <button disabled={dirty} onClick={() => go(link)}>
                  {label}{link.element && <small>{t.fragment}</small>}
                </button>
                <button disabled={dirty} aria-label={t.detach + ' · ' + label} onClick={() => send({
                  action: 'detach', ...target(card), key: link.key, linkRevision: link.revision,
                })}>{t.detach}</button>
              </div>;
            })}
            <div className="task-actions">
              <button disabled={dirty} onClick={() => reset('pickNote')}>{t.linkNote}</button>
              <button disabled={dirty} className="danger"
                onClick={() => send({ action: 'delete', ...target(card) })}>{t.delete}</button>
            </div>
          </section>}
        </>}
      </fieldset>
    </div>
    {view === 'list' && undo.render(busy || !!pending, ({ id, revision }) =>
      send({ action: 'restore', id, revision, operation: crypto.randomUUID() }))}
    {(choice || error || busy || saved || (view === 'form' && (!card || dirty))) && <footer className="task-footer">
      {choice ? <>
        <p role="alert">{choice === 'copy' ? t.copied : t.discard}</p>
        <div className="task-actions">
          <button onClick={() => setChoice(undefined)}>{t.cancel}</button>
          <button className="primary" onClick={() => confirm(choice)}>
            {choice === 'copy' ? t.copy : t.confirmDiscard}
          </button>
        </div>
      </> : <>
        {error && <p role="alert">{t[error]}</p>}
        {view === 'form' && dateError && <p role="alert">{dateError}</p>}
        <div className="task-actions">
          {busy ? <span role="status">{pending ? t.saving : t.loading}</span> : <>
            {saved && <span role="status">{t.saved}</span>}
            {pending && <button className="primary" onClick={() => send(pending)}>{t.retry}</button>}
            {!pending && (error === 'failed' || (error && view !== 'form' && view !== 'list')) &&
              <button onClick={refresh}>{t.reload}</button>}
            {conflict && card && view === 'form' && <>
              {error !== 'missing' && <button onClick={() => setChoice('refresh')}>{t.latest}</button>}
              {dirty && <button onClick={() => setChoice('copy')}>{t.copy}</button>}
            </>}
            {error === 'note' && origin &&
              <button onClick={() => { setOrigin(undefined); setLinkedOnly(false); setError(undefined); }}>
                {t.unlinked}
              </button>}
            {view === 'form' && !pending && <>
              {(!card || dirty) && <button onClick={() => leave('list')}>{t.cancel}</button>}
              {(!card || dirty) && !conflict && <button className="primary"
                type={editing ? 'submit' : 'button'} form={editing ? 'task-form' : undefined}
                onClick={editing ? undefined : submit}
                disabled={!!dateError || !draft.title.trim() || (draft.status === 'archive' && !draft.proof.trim())}>
                {card ? t.save : t.confirm}
              </button>}
            </>}
          </>}
        </div>
      </>}
    </footer>}
  </dialog>;
}