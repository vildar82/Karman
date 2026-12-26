import { useEffect, useRef, useState } from 'react';
import { retention, type TaskApi, type TrashItem } from '../trial/backend/lib/taskModel';
import { messages, type Language } from './i18n';
import { taskLabels } from './tasks/labels';

const labels = {
  ru: {
    taskMoved: 'Задача в корзине', noteMoved: 'Заметка в корзине',
    title: 'Корзина', empty: 'Корзина пуста', restore: 'Восстановить', note: 'Заметка', task: 'Задача',
    until: 'Удалится', hint: 'Храним 30 дней. Связи появятся, когда оба объекта восстановлены.',
    changed: 'Запись изменилась или срок истёк. Обновите корзину.',
    failed: 'Нет подтверждения. Обновите корзину и проверьте список.', done: 'Восстановлено',
  },
  en: {
    taskMoved: 'Task in Trash', noteMoved: 'Note in Trash',
    title: 'Trash', empty: 'Trash is empty', restore: 'Restore', note: 'Note', task: 'Task',
    until: 'Expires', hint: 'Kept for 30 days. Links return when both items are restored.',
    changed: 'This item changed or expired. Refresh Trash.',
    failed: 'Could not confirm. Refresh Trash and check the list.', done: 'Restored',
  },
};

export type TrashTarget = Pick<TrashItem, 'kind' | 'id' | 'revision'>;

export function useTrashNotice(language: Language) {
  const [notice, setNotice] = useState<TrashTarget & { expires: number }>();
  const status = useRef<HTMLDivElement>(null);
  const t = labels[language];

  useEffect(() => {
    if (!notice) return;
    // The delete button has gone. Let Tab reach Restore without traversing the whole list.
    if (document.activeElement === document.body) status.current?.focus({ preventScroll: true });
    const timer = setTimeout(() => setNotice(current => current === notice ? undefined : current),
      notice.expires - Date.now());
    return () => clearTimeout(timer);
  }, [notice]);

  function show(kind: TrashTarget['kind'], id: string, revision: number) {
    setNotice({ kind, id, revision: revision + 1, expires: Date.now() + 6000 });
  }
  function clear() { setNotice(undefined); }
  function render(busy: boolean, restore: (item: TrashTarget) => void) {
    if (!notice) return null;
    return <div className="trash-notice" role="status" ref={status} tabIndex={-1}>
      <span>{notice.kind === 'task' ? t.taskMoved : t.noteMoved}</span>
      <button disabled={busy} onClick={() => {
        clear();
        if (Date.now() < notice.expires) restore(notice);
      }}>{t.restore}</button>
    </div>;
  }
  return { show, clear, render, labels: t };
}

export function Trash({ language, list, tasks, restoreNote, refresh, disabled }: {
  language: Language;
  list: () => Promise<TrashItem[]>;
  tasks: TaskApi;
  restoreNote: (item: TrashTarget) => Promise<boolean>;
  refresh: () => void;
  disabled?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<TrashItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const t = labels[language];
  const common = taskLabels[language];
  const title = (row: TrashItem) => (row.title ?? common.first) || messages[language].untitledNote;

  async function load(item?: TrashItem) {
    setBusy(true);
    setError('');
    setDone('');
    try {
      if (item) {
        if (item.kind === 'task') {
          const result = await tasks.change({ action: 'restore', id: item.id,
            revision: item.revision, operation: crypto.randomUUID() });
          if (!result.ok) return setError(result.error === 'limit' ? common.limit : t.changed);
        } else if (!await restoreNote(item)) return setError(t.changed);
        setDone(t.done + ' · ' + title(item));
      }
      const entries = await list();
      if (!Array.isArray(entries)) throw Error('Invalid trash');
      setRows(entries);
    } catch {
      setRows([]);
      setError(t.failed);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button className="task-launch trash-launch" disabled={disabled} aria-label={t.title} title={t.title}
      onClick={() => { dialog.current!.showModal(); void load(); }}>
      <span>{t.title}</span>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" />
      </svg>
    </button>
    <dialog ref={dialog} className="tasks-dialog" aria-label={t.title}
      onCancel={event => { if (busy) event.preventDefault(); }}
      onClose={() => { setRows([]); refresh(); }}>
      <header className="task-bar">
        <h2>{t.title}</h2>
        <button className="reload" disabled={busy} onClick={() => load()}>{common.reload}</button>
        <button className="close task-icon" disabled={busy} aria-label={common.close}
          onClick={() => dialog.current!.close()}>×</button>
      </header>
      <div className="task-body trash-body">
        <p>{t.hint}</p>
        {!busy && !error && !rows.length && <h3>{t.empty}</h3>}
        <ul>{rows.map(row => {
          const expiry = new Date(row.deleted + retention);
          return <li key={row.kind + row.id}>
            <div>
              <small>{row.kind === 'task' ? t.task + ' #' + row.number : t.note}</small>
              <strong>{title(row)}</strong>
              <small>{t.until} <time dateTime={expiry.toISOString()}>
                {expiry.toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' })}
              </time></small>
            </div>
            <button disabled={busy} onClick={() => load(row)}>{t.restore}</button>
          </li>;
        })}</ul>
      </div>
      {(busy || error || done) && <div className="task-footer">
        <p role={error ? 'alert' : 'status'}>{busy ? common.loading : error || done}</p>
      </div>}
    </dialog>
  </>;
}