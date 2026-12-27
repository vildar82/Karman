import { useMemo, useRef, useState } from 'react';
import { messages, type Language } from '../src/i18n';
import { taskLabels } from '../src/tasks/labels';
import { decode, maxUpload, pageSize } from './backend/lib/archive';
import type { Archive, BackupRequest, Page, Snapshot } from './backend/lib/archive';
import { retention } from './backend/lib/taskModel';

const labels = {
  ru: {
    title: 'Резервные копии', create: 'Создать снимок', open: 'Открыть файл', manual: 'Вручную',
    daily: 'За день', until: 'До', empty: 'Снимков пока нет', back: 'К снимкам', links: 'Связей',
    scope: 'Ежедневно сохраняем заметки, задачи, связи и вложения на 30 суток. Корзина хранится отдельно.',
    files: 'Вложений',
    missing: 'Готового снимка за сегодня (UTC) пока нет. Проверьте позже или создайте снимок вручную.',
    quota: 'Для копий не хватает места. Общий лимит с восстановлением — 6 МиБ вложений с учётом кодирования.',
    large: 'Этот снимок больше 16 МиБ. Восстановление доступно только из облака.',
    info: 'Создадим копии со связями. Задачи получат новые номера, из «В работе» перейдут во «Входящие».',
    safe: 'Копии сохранят сроки без напоминаний. Текущие записи не изменятся. Повтор не создаст дубликатов.',
    restore: 'Восстановить копиями', confirm: 'Подтвердить восстановление', done: 'Копии восстановлены',
    replay: 'Снимок уже восстановлен', export: 'Скачать JSON', raw: 'Показать файл как текст',
    private: 'Файл не зашифрован. Храните его в безопасном месте. Загружайте только свои файлы до 16 МиБ.',
    invalid: 'Не удалось проверить снимок. Проверьте формат и размер файла или обновите список.',
    failed: 'Нет подтверждения. Часть копий могла сохраниться. Повторите с тем же снимком, не изменяя копии.',
    limit: 'Можно хранить до 30 ручных снимков.', elements: 'Элементов',
  },
  en: {
    title: 'Backups', create: 'Create snapshot', open: 'Open file', manual: 'Manual',
    daily: 'Daily', until: 'Until', empty: 'No snapshots yet', back: 'All snapshots', links: 'Links',
    scope: 'Notes, tasks, links and attachments are backed up daily for 30 days. Trash is kept separately.',
    files: 'Attachments',
    missing: 'No completed snapshot for today (UTC) yet. Check later or create one manually.',
    quota: 'Not enough space for copies. The limit including restored attachments is 6 MiB with encoding.',
    large: 'This snapshot exceeds 16 MiB. Only cloud restore is available.',
    info: 'This creates linked copies. Tasks get new numbers. In-progress tasks move to Inbox.',
    safe: 'Copies keep deadlines without reminders. Current records stay unchanged. Retries create no extra copies.',
    restore: 'Restore copies', confirm: 'Confirm restore', done: 'Copies restored',
    replay: 'Already restored', export: 'Download JSON', raw: 'Show file as text',
    private: 'The file is unencrypted. Store it securely. Only load your own files up to 16 MiB.',
    invalid: 'Could not verify snapshot. Check file size and format or refresh the list.',
    failed: 'Not confirmed. Some copies may exist. Retry the same snapshot before editing the copies.',
    limit: 'You can keep up to 30 manual snapshots.', elements: 'Elements',
  },
};

type Preview = { data: Archive; digest: string; payload: string; id?: string };
type Call = (input: BackupRequest) => Promise<unknown>;

async function read(call: Call, row: Snapshot): Promise<Preview> {
  const { id, digest } = row;
  let offset: number | null = 0;
  let payload = '';
  do {
    const page = await call({ action: 'read', id, offset }) as Page;
    if (page.id !== id || page.digest !== digest || !page.part ||
      (page.next !== null && page.next !== offset + pageSize)) throw Error();
    payload += page.part;
    offset = page.next;
  } while (offset !== null);
  return { id, digest, payload, data: await decode(payload, digest) };
}

async function upload(call: Call, { digest, payload }: Preview) {
  let offset = 0;
  for (let i = 0; i < payload.length;) {
    let end = Math.min(payload.length, i + pageSize);
    if (/[\uD800-\uDBFF]/.test(payload[end - 1])) end--;
    const part = payload.slice(i, end);
    const result = await call({ action: 'upload', digest, offset, part }) as { next: number };
    offset += Array.from(part).length;
    if (result.next !== offset) throw Error();
    i = end;
  }
  return 'u:' + digest;
}

function fileText({ digest, payload }: Preview) {
  return JSON.stringify({ digest, payload });
}

function download(preview: Preview, file: Blob) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = 'backup-' + preview.data.created + '.karman.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

export function Backups({ language, disabled, call, refresh }: {
  language: Language; disabled: boolean; call: Call; refresh: () => void;
}) {
  const t = labels[language];
  const common = taskLabels[language];
  const date = (time: number) => new Date(time).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' });
  const dialog = useRef<HTMLDialogElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const request = useRef('');
  const [rows, setRows] = useState<Snapshot[]>([]);
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const full = rows.filter(r => r.id.startsWith('m:')).length >= 30;
  const today = new Date().toISOString().slice(0, 10);
  const missing = !rows.some(r => r.id === 'd:' + today);
  const exported = useMemo(() => {
    if (!preview) return;
    const text = fileText(preview);
    const file = new Blob([text], { type: 'application/json' });
    return file.size <= maxUpload ? { file, text } : undefined;
  }, [preview]);

  async function run(work: () => Promise<void>, failure: string) {
    setBusy(true);
    setConfirm(false);
    setDone('');
    setError('');
    try { await work(); }
    catch { setError(failure); }
    finally { setBusy(false); }
  }

  function list(create = false) {
    setPreview(undefined);
    void run(async () => {
      if (create) {
        request.current ||= crypto.randomUUID();
        const row = await call({ action: 'create', id: request.current }) as Snapshot;
        if (row.id !== 'm:' + request.current || !row.digest) throw Error();
      }
      const recent = await call({ action: 'list' });
      if (!Array.isArray(recent)) throw Error();
      setRows(recent);
      if (recent.some(r => r.id === 'm:' + request.current)) request.current = '';
    }, common.failed);
  }

  function open(input: File) {
    void run(async () => {
      if (input.size > maxUpload) throw Error();
      const file = JSON.parse(await input.text());
      if (Object.keys(file).sort().join() !== 'digest,payload') throw Error();
      const { digest, payload } = file;
      setPreview({ digest, payload, data: await decode(payload, digest) });
    }, t.invalid);
  }

  function restore(p: Preview) {
    void run(async () => {
      const id = p.id ?? await upload(call, p);
      const result = await call({ action: 'restore', id, digest: p.digest, language }) as
        { ok: boolean; replay: boolean; error?: string };
      if (result.error === 'quota') { setError(t.quota); return; }
      if (result.ok !== true) throw Error();
      setDone(result.replay ? t.replay : t.done);
    }, t.failed);
  }

  return <>
    <button className="task-launch trash-launch" aria-label={t.title} title={t.title} disabled={disabled}
      onClick={() => { dialog.current!.showModal(); list(); }}>
      <span>{t.title}</span>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3 2" />
      </svg>
    </button>
    <dialog ref={dialog} className="tasks-dialog backups" aria-label={t.title}
      onCancel={event => { if (busy) event.preventDefault(); }}
      onClose={() => { setPreview(undefined); setRows([]); refresh(); }}>
      <header className="task-bar">
        <h2>{t.title}</h2>
        <button className="close task-icon" disabled={busy} aria-label={common.close}
          onClick={() => dialog.current!.close()}>×</button>
      </header>
      <div className="task-body" key={preview?.digest ?? 'list'}>
        {!preview ? <>
          <p>{t.scope}</p>
          <div className="task-actions">
            <button className="primary" disabled={busy || full} onClick={() => list(true)}>{t.create}</button>
            <button disabled={busy} onClick={() => file.current!.click()}>{t.open}</button>
            <input hidden ref={file} type="file" accept=".json,application/json" onChange={event => {
              const selected = event.target.files?.[0];
              if (selected) open(selected);
              event.target.value = '';
            }} />
            <button disabled={busy} onClick={() => list()}>{common.reload}</button>
          </div>
          {full && <p>{t.limit}</p>}
          {missing && !busy && !error && <p>{t.missing}</p>}
          {!busy && !error && !rows.length && <p>{t.empty}</p>}
          {rows.map(row => <div className="task-link" key={row.id}>
            <button disabled={busy} onClick={() => run(async () => setPreview(await read(call, row)), t.invalid)}>
              {date(row.created)} · {row.id.startsWith('d:') ? t.daily : t.manual}
              <small>{t.until} {date(row.created + retention)} · {common.preview} →</small>
            </button>
          </div>)}
        </> : <>
          <div className="task-actions">
            <button disabled={busy} onClick={() => list()}>← {t.back}</button>
            <button disabled={busy || !exported}
              onClick={() => exported && download(preview, exported.file)}>{t.export}</button>
          </div>
          <p>{t.private}</p>
          {!exported ? <p role="alert">{t.large}</p> : <details><summary>{t.raw}</summary>
            <textarea readOnly aria-label={t.raw} value={exported.text} onFocus={e => e.target.select()} />
          </details>}
          <h3>{common.preview} · {date(preview.data.created)}</h3>
          <p>{common.noteCount} · {preview.data.notes.length}　{common.tasks} · {preview.data.tasks.length}　
            {t.links} · {preview.data.tasks.reduce((sum, task) => sum + task.links.length, 0)}</p>
          {preview.data.version === 3 && <p>{t.files} · {[...preview.data.tasks, ...preview.data.notes]
            .reduce((sum, entry) => sum + (entry.files?.length ?? 0), 0)}</p>}
          <p>{t.info} {t.safe}</p>
          {!done && <div className="task-actions">
            {confirm ? <>
              <button onClick={() => setConfirm(false)}>{common.cancel}</button>
              <button className="primary" onClick={() => restore(preview)}>{t.confirm}</button>
            </> : <button disabled={busy} className="primary" onClick={() => setConfirm(true)}>{t.restore}</button>}
          </div>}
          {preview.data.notes.map(n => <p key={n.key}>
            <strong>{(n.title ?? common.first) || messages[language].untitledNote}</strong>
            <small> · {t.elements} {JSON.parse(n.content).elements.length}</small>
          </p>)}
          {preview.data.tasks.map(task => <p key={task.id}>
            <strong>#{task.number} · {task.title}</strong>
            <small> · {common[task.status]} · {t.links} {task.links.length}</small>
          </p>)}
        </>}
      </div>
      {(busy || error || done) && <footer className="task-footer">
        {error ? <p role="alert">{error}</p> : <p role="status">{busy ? common.loading : done}</p>}
      </footer>}
    </dialog>
  </>;
}