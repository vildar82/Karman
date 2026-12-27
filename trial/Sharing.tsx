import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Language } from '../src/i18n';
import { taskLabels } from '../src/tasks/labels';
import type { Grant, Invitation, Role, SharedItem, ShareRequest, ShareResult } from './backend/lib/sharing';
import type { Entry } from './backend/lib/sharedEntry';
import { shareLabels } from './shareLabels';

type Props = { language: Language; call: (input: ShareRequest) => Promise<ShareResult> };

function CopyValue({ language, value, label }: { language: Language; value: string; label: string }) {
  const t = shareLabels[language];
  const [notice, setNotice] = useState('');
  async function copy() {
    try { await navigator.clipboard.writeText(value); setNotice(t.copied); }
    catch { setNotice(t.fallback); }
  }
  return <div className="copy-value">
    <label>{label}<input className="task-input" readOnly value={value} onFocus={e => e.target.select()}
      onClick={e => e.currentTarget.select()} /></label>
    <button type="button" onClick={copy}>{t.copy}</button>
    {notice && <small role="status">{notice}</small>}
  </div>;
}

function useAction(language: Language) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  async function run(work: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try { await work(); }
    catch { setError(shareLabels[language].offline); }
    finally { running.current = false; setBusy(false); }
  }
  const status = error ? <p role="alert">{error}</p> :
    busy ? <p role="status">{taskLabels[language].loading}</p> : null;
  return { busy, run, setError, status };
}

export function ManageAccess({ language, call, target, title, disabled, dirty }: Props & {
  target: Entry & { revision: number }; title: string; disabled?: boolean; dirty?: boolean;
}) {
  const t = shareLabels[language];
  const common = taskLabels[language];
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' });
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [grants, setGrants] = useState<Grant[]>();
  const [recipient, setRecipient] = useState('');
  const [role, setRole] = useState<Role>('view');
  const [link, setLink] = useState<{ url: string; handle: string; recipient: number }>();
  const { busy, run, setError, status } = useAction(language);
  const canGrant = !busy && !disabled && !dirty;

  async function refresh() {
    const { grants } = await call({ ...target, action: 'manage' });
    if (!Array.isArray(grants)) throw Error();
    setGrants(grants);
    body.current?.scrollTo(0, 0);
    setLink(prev => grants.some(g => g.handle === prev?.handle && g.state === 'invited') ? prev : undefined);
  }

  function invite() {
    if (!canGrant) return;
    void run(async () => {
      setLink(undefined);
      const result = await call({ ...target, action: 'invite', recipient: Number(recipient), role });
      if (!result.token || !result.handle) {
        setError(result.error === 'duplicate' ? t.duplicate :
          result.error === 'invalid' ? t.unsupported : t.unavailable);
        return;
      }
      const url = 'https://t.me/karman_notes_bot?startapp=share_' + result.token;
      setLink({ url, handle: result.handle, recipient: Number(recipient) });
      setRecipient('');
      setRole('view');
      await refresh();
    });
  }

  function change({ recipient, handle, role }: Grant, action: 'approve' | 'revoke') {
    if (action === 'approve' && (!canGrant || !window.confirm(t.check + '\n' + recipient + ' · ' + t[role]))) return;
    void run(async () => {
      const result = await call({ ...target, action, recipient, handle });
      if (!result.ok) setError(t.unavailable);
      await refresh();
    });
  }

  return <>
    <button className="manage-access" type="button" disabled={disabled} onClick={() => {
      dialog.current!.showModal();
      void run(refresh);
    }}>{t.access}</button>
    {createPortal(<dialog className="tasks-dialog sharing" aria-label={t.access} ref={dialog}
      onCancel={event => { if (busy) event.preventDefault(); }}
      onClose={() => { setGrants(undefined); setRecipient(''); setLink(undefined); setRole('view'); }}>
      <header className="task-bar">
        <h2>{t.access}</h2>
        <button className="reload" disabled={busy} onClick={() => run(refresh)}>{common.reload}</button>
        <button className="task-icon close" disabled={busy} onClick={() => dialog.current!.close()}
          aria-label={common.close}>×</button>
      </header>
      <div className="task-body" ref={body}>
        <strong>{title}</strong>
        {dirty && <p className="notice" role="status">{common.saveFirst}</p>}
        <p>{t.scope}</p>
        {target.kind === 'task' && <p>{t.taskScope}</p>}
        {link && <section className="share-invite">
          <CopyValue key={link.handle} label={t.link + ' · ' + link.recipient} value={link.url} language={language} />
          <p>{t.send}</p>
        </section>}
        <h3>{t.people}</h3>
        {grants?.length === 0 && <p>{t.empty}</p>}
        {grants?.map(g => <section key={g.handle} className="grant">
          <strong>Telegram ID {g.recipient} · {t[g.role]}</strong>
          <p>{t[g.state]}{g.state !== 'active' && ' · ' + t.until + ' ' + date.format(g.expires)}</p>
          {g.state === 'accepted' && <p>{t.review}</p>}
          <div className="task-actions">
            {g.state === 'accepted' && <button className="primary" disabled={!canGrant}
              onClick={() => change(g, 'approve')}>{t.approve}</button>}
            <button className="danger" disabled={busy} onClick={() => change(g, 'revoke')}>
              {g.state === 'active' ? t.revoke : t.cancel}
            </button>
          </div>
        </section>)}
        <form onSubmit={e => { e.preventDefault(); invite(); }}>
          <p>{t.hint}</p>
          <label>{t.recipient}
            <input className="task-input" inputMode="numeric" pattern="[1-9][0-9]{0,15}" maxLength={16} required
              autoComplete="off" disabled={!canGrant} value={recipient}
              onChange={e => setRecipient(e.target.value.trim())} />
          </label>
          <label>{t.role}
            <select className="task-input" disabled={!canGrant} value={role}
              onChange={e => setRole(e.target.value as Role)}>
              <option value="view">{t.view}</option>
              <option value="edit">{t.edit}</option>
            </select>
          </label>
          <button className="primary" disabled={!canGrant || !recipient || !Number.isSafeInteger(Number(recipient))}>
            {t.invite}
          </button>
        </form>
      </div>
      {status && <footer className="task-footer">{status}</footer>}
    </dialog>, document.body)}
  </>;
}

export function SharedInbox({ language, call, token, close, open, consumed, revoked }: Props & {
  revoked: boolean;
  token?: string; close: () => void; consumed: () => void;
  open: (item: SharedItem, data: ShareResult) => void;
}) {
  const t = shareLabels[language];
  const common = taskLabels[language];
  const [me, setMe] = useState<number>();
  const [items, setItems] = useState<SharedItem[]>();
  const [invitation, setInvitation] = useState<Invitation>();
  const [waiting, setWaiting] = useState<Invitation[]>([]);
  const { busy, run, setError, status } = useAction(language);

  function refresh() {
    void run(async () => {
      setWaiting([]);
      setInvitation(undefined);
      setItems(undefined);
      const result = await call({ action: 'incoming' });
      if (!result.me || !Array.isArray(result.items)) throw Error();
      setMe(result.me);
      setItems(result.items);
      setWaiting(result.waiting ?? []);
      if (token) {
        const result = await call({ action: 'inspect', token });
        if (!result.invitation) setError(t.unavailable);
        setInvitation(result.invitation);
      }
    });
  }

  useEffect(() => {
    refresh();
    if (revoked) setError(t.unavailable);
  }, []);

  function accept() {
    if (!token || !invitation) return;
    void run(async () => {
      const result = await call({ action: 'accept', token });
      if (result.ok) setWaiting([invitation, ...waiting]);
      else setError(t.unavailable);
      consumed();
      setInvitation(undefined);
    });
  }

  function read(item: SharedItem) {
    void run(async () => {
      const { kind, id, owner, handle } = item;
      const result = await call({ action: 'open', kind, id, owner, handle });
      if (kind === 'task' ? result.task?.id === id : result.note?.id === id) open(item, result);
      else {
        setItems(items => items?.filter(i => i.handle !== handle));
        setError(result.error === 'invalid' ? t.unsupported : t.unavailable);
      }
    });
  }

  return <main className="tasks-dialog sharing share-page">
    <header className="task-bar">
      <h2>{t.incoming}</h2>
      <button className="reload" disabled={busy} onClick={refresh}>{common.reload}</button>
      <button className="task-icon close" disabled={busy} onClick={close} aria-label={common.close}>×</button>
    </header>
    <div className="task-body">
      {invitation && <section className="share-invite">
        <h3>{t.invitation} · {t[invitation.kind]} · {t[invitation.role]}</h3>
        <strong>{t.owner} · Telegram ID {invitation.owner}</strong>
        <p>{t.until} {new Date(invitation.expires).toLocaleString(language)}</p>
        <p>{t.consent}</p>
        <button className="primary" disabled={busy} onClick={accept}>{t.accept}</button>
      </section>}
      {waiting.length > 0 && <section className="share-invite">
        <p role="status">{t.waiting}</p>
        {waiting.map((item, i) => <p key={i}>
          {t[item.kind]} · {t[item.role]} · {t.owner} {item.owner} · {t.until}{' '}
          {new Date(item.expires).toLocaleString(language)}
        </p>)}
      </section>}
      {me && <section>
        <CopyValue language={language} value={String(me)} label={t.me} />
        <p>{t.sendId}</p>
      </section>}
      {items?.length === 0 && <p>{t.none}</p>}
      {items?.map(item => <button className="task-row" disabled={busy} onClick={() => read(item)} key={item.handle}>
        <span className="task-row-body">
          <strong>{(item.title ?? common.first) || common.blank}</strong>
          <small>{item.kind === 'task' ? t.task : t.note} · {t[item.role]} · {t.owner} {item.owner}</small>
        </span>
      </button>)}
    </div>
    {status && <footer className="task-footer">{status}</footer>}
  </main>;
}