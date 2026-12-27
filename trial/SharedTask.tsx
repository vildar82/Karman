import { useEffect, useState } from 'react';
import type { Language } from '../src/i18n';
import { taskLabels } from '../src/tasks/labels';
import { fieldsOf, TaskForm } from '../src/tasks/TaskForm';
import { TaskTags } from '../src/tasks/TaskTags';
import { Attachments } from './Attachments';
import type { Card, TaskApi } from './backend/lib/taskModel';
import type { SharedItem, ShareRequest, ShareResult } from './backend/lib/sharing';
import type { FileCall } from './fileTransfer';
import { shareLabels } from './shareLabels';

export function SharedTask({ language, initial, access, call, files, tasks, back, protect, denied }: {
  language: Language; initial: Card; access: SharedItem;
  call: (request: ShareRequest) => Promise<ShareResult>; files: FileCall; tasks: TaskApi;
  back: () => void; protect: (dirty: boolean) => void; denied: () => void;
}) {
  const t = taskLabels[language];
  const s = shareLabels[language];
  const [card, setCard] = useState(initial);
  const [draft, setDraft] = useState(() => fieldsOf(initial));
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copyId, setCopyId] = useState(() => crypto.randomUUID());
  const [blocked, setBlocked] = useState(false);
  const dirty = JSON.stringify(fieldsOf(card)) !== JSON.stringify(draft);
  const { kind, id, owner, handle } = access;
  const { title, project, description, proof, milestones } = draft;
  const fields = { title, project, description, proof, milestones };
  const valid = title.trim() && (draft.status !== 'archive' || proof.trim());

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    protect(true);
    return () => { protect(false); window.removeEventListener('beforeunload', warn); };
  }, [dirty, protect]);

  async function run(action: 'open' | 'saveTask' | 'copy') {
    if (busy || (action === 'open' && dirty && !window.confirm(t.discard))) return;
    if (action === 'copy' && !window.confirm(t.copied)) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      if (action === 'copy') {
        const result = await tasks.change({ action: 'create', id: copyId, ...fields, dueAt: draft.dueAt });
        if (!result.ok || !result.card) throw Error();
        setCopyId(crypto.randomUUID());
        setNotice(s.savedCopy);
        setDraft(fieldsOf(card));
        setEditing(false);
        return;
      }
      const target = { kind, id, owner, handle };
      const result = await call(action === 'open' ? { ...target, action } :
        { ...target, action, revision: card.revision, fields });
      if (result.error === 'unavailable' && !dirty) return denied();
      if (result.error === 'conflict' || result.error === 'unavailable') {
        setBlocked(true);
        setError(result.error === 'conflict' ? t.conflict : dirty ? s.revoked : s.unavailable);
        return;
      }
      if (result.error === 'invalid') { setError(t.invalid); return; }
      if (result.task?.id !== id || (action === 'saveTask' && result.revision !== card.revision + 1)) throw Error();
      setCopyId(crypto.randomUUID());
      setCard(result.task);
      setDraft(fieldsOf(result.task));
      setEditing(false);
      setBlocked(false);
      if (action === 'saveTask') setNotice(t.saved);
    } catch { setError(t.offline); }
    finally { setBusy(false); }
  }

  return <main className="tasks-dialog share-page" data-view="form">
    <header className="task-bar">
      <button disabled={busy} onClick={() => { if (!dirty || window.confirm(t.discard)) back(); }}>{s.back}</button>
      <h2>#{card.number}</h2>
      <div className="task-tags"><TaskTags task={draft} text={t} /></div>
      {access.role === 'edit' && <button disabled={busy || (blocked && !dirty)}
        className="task-mode" onClick={() => setEditing(!editing)}>
        {editing ? t.preview : t.edit}
      </button>}
      <button disabled={busy} onClick={() => run('open')}>{t.reload}</button>
    </header>
    <div className="task-body">
      <fieldset className="task-controls" disabled={busy}>
        <p className="origin">{s[access.role]} · {s.owner} {owner}</p>
        <TaskForm shared card={card} editing={editing} language={language} fields={draft} now={Date.now()}
          telegram={false} update={value => {
            if (blocked) setCopyId(crypto.randomUUID());
            setDraft(value);
            setNotice('');
          }}
          submit={() => { if (dirty && valid && !blocked) void run('saveTask'); }} />
        <Attachments language={language} title={card.title} target={{ kind, id, revision: card.revision, access }}
          call={files} allowWrite={async () => false} changed={() => {}} />
      </fieldset>
    </div>
    {(busy || dirty || error || notice) && <footer className="task-footer">
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <div className="task-actions">
        {busy ? <span role="status">{t.loading}</span> : dirty && <>
          {blocked ? <button disabled={!valid} onClick={() => run('copy')}>{t.copy}</button> :
            <button className="primary" disabled={!valid} onClick={() => run('saveTask')}>{t.save}</button>}
        </>}
      </div>
    </footer>}
  </main>;
}