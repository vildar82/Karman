import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Language } from '../src/i18n';
import { taskLabels } from '../src/tasks/labels';
import type { FileTarget } from './backend/lib/attachments';
import { byteLimit, fileLimit, format, type FileInfo } from './backend/lib/file';
import { download, readFile, request, uploadFile, type FileCall } from './fileTransfer';

const labels = {
  ru: {
    title: 'Вложения', add: 'Добавить файл', open: 'Открыть', back: 'Все вложения', save: 'Скачать',
    hint: 'До 5 файлов по 720 КиБ. PDF, TXT (UTF-8), JPG, PNG. Фото до 16 МиБ и 24 Мп можно уменьшить. ' +
      'На аккаунт — около 2,25 МиБ исходных файлов, включая корзину.',
    empty: 'Вложений пока нет', full: 'Уже 5 вложений. Удалите одно, чтобы добавить другое.',
    invalid: 'Проверьте формат, содержимое и имя файла (до 120 символов).',
    large: 'Файл слишком большой. Выберите файл поменьше.',
    quota: 'Лимит вложений на аккаунт — 3 МиБ с учётом кодирования и корзины. Удалите ненужные вложения.',
    optimize: 'Уменьшить до JPG и добавить', reduce: 'Вложим уменьшенную копию до 720 КиБ. Оригинал останется у вас.',
    changed: 'Запись изменилась или недоступна. Откройте её заново.',
    interrupted: 'Загрузка прервалась. Выберите файл ещё раз.',
    failed: 'Нет подтверждения. Откройте запись заново и проверьте вложения.',
    send: 'Отправить себе в Telegram', sent: 'Файл отправлен в личный чат с ботом.',
    confirm: 'Отправить файл в ваш личный чат с ботом? Копия останется в чате после удаления вложения.',
    delivery: 'Нет подтверждения. Проверьте личный чат с ботом и разрешение на сообщения.',
    pdf: 'Чтобы открыть PDF, скачайте его или отправьте себе в Telegram.',
    remove: 'Удалить', removePrompt: 'Удалить вложение из записи? Оно останется в прежних снимках.',
    fallback: 'Если скачивание недоступно, отправьте файл себе в Telegram.',
    unit: 'КиБ', small: 'Б',
  },
  en: {
    title: 'Attachments', add: 'Add file', open: 'Open', back: 'All attachments', save: 'Download',
    hint: 'Up to 5 files, 720 KiB each. PDF, UTF-8 TXT, JPG, PNG. Resize photos up to 16 MiB and 24 MP. ' +
      'About 2.25 MiB of original files per account, including Trash.',
    empty: 'No attachments yet', full: 'Already 5 attachments. Remove one to make room.',
    invalid: 'Check the format, contents and file name (up to 120 characters).',
    large: 'File too large. Choose a smaller file.',
    quota: 'Account limit reached (3 MiB including encoding and Trash). Remove unneeded attachments.',
    optimize: 'Resize as JPG and add', reduce: 'Attach a copy up to 720 KiB. The original stays on your device.',
    changed: 'The entry changed or is unavailable. Reopen it.',
    interrupted: 'Upload interrupted. Select the file again.',
    failed: 'Not confirmed. Reopen the entry and check its attachments.',
    send: 'Send to myself in Telegram', sent: 'File sent to your private chat with the bot.',
    confirm: 'Send this file to your private chat with the bot? The copy will remain there after removal.',
    delivery: 'Not confirmed. Check your private chat with the bot and allow messages.',
    pdf: 'To open the PDF, download it or send it to yourself in Telegram.',
    remove: 'Remove', removePrompt: 'Remove this attachment? It will remain in earlier snapshots.',
    fallback: 'If downloads are unavailable, send the file to yourself in Telegram.',
    unit: 'KiB', small: 'B',
  },
};

type Source = { target: FileTarget; call: FileCall };
type Props = Source & {
  language: Language; title: string; disabled?: boolean;
  changed: (revision: number) => void; allowWrite: () => Promise<boolean>;
};
type Preview = { file: FileInfo; blob: Blob; text?: string };

function Photo({ file, blob, target, call }: Source & { file: FileInfo; blob?: Blob }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let active = true;
    let source = '';
    void (blob ? Promise.resolve(blob) : readFile(call, target, file)).then(data => {
      if (active) setUrl(source = URL.createObjectURL(data));
    }).catch(() => setUrl(''));
    return () => { active = false; if (source) URL.revokeObjectURL(source); };
  }, [blob, file, target.id, target.kind, call]);
  return url ? <img src={url} alt={file.name} /> : <span>JPG / PNG</span>;
}

export function Attachments(props: Props) {
  const { target, language, call, changed } = props;
  const t = labels[language];
  const common = taskLabels[language];
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<FileInfo[]>();
  const [preview, setPreview] = useState<Preview>();
  const [largePhoto, setLargePhoto] = useState<File>();
  const [confirm, setConfirm] = useState<'send' | 'remove'>();
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number>();
  const size = (n: number) => n < 1024 ? n + ' ' + t.small :
    (n / 1024).toLocaleString(language, { maximumFractionDigits: 1 }) + ' ' + t.unit;

  function clear() {
    setConfirm(undefined);
    setError('');
    setSent(false);
    setPreview(undefined);
    setLargePhoto(undefined);
  }

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setConfirm(undefined);
    setSent(false);
    setError('');
    try { await work(); }
    catch (cause) {
      const key = cause instanceof Error ? cause.message : '';
      setError(['changed', 'invalid', 'full', 'large', 'delivery', 'interrupted', 'quota'].includes(key)
        ? t[key as keyof typeof t] : t.failed);
    } finally { setBusy(false); setProgress(undefined); }
  }

  function show() {
    dialog.current!.showModal();
    void run(async () => {
      const result = await request(call, { ...target, action: 'list' });
      if (!Array.isArray(result.items)) throw Error();
      setFiles(result.items);
    });
  }

  function add(input: File) {
    setLargePhoto(undefined);
    void run(async () => {
      setProgress(0);
      const { file, revision } = await uploadFile(call, target, input, setProgress);
      changed(revision);
      setFiles([...files!, file]);
    });
  }

  function open(file: FileInfo) {
    void run(async () => {
      const blob = await readFile(call, target, file);
      const text = file.type === 'text/plain' ? await blob.text() : undefined;
      setPreview({ file, blob, text });
    });
  }

  function apply(fileId: string) {
    void run(async () => {
      if (confirm === 'send') {
        if (!await props.allowWrite()) throw Error('delivery');
        const result = await request(call, { ...target, action: 'sendToMe', fileId });
        if (!result.sent) throw Error('delivery');
        setSent(true);
      } else if (confirm === 'remove') {
        const result = await request(call, { ...target, action: 'remove', fileId });
        if (result.revision !== target.revision + 1) throw Error('changed');
        changed(result.revision);
        setFiles(files!.filter(f => f.id !== fileId));
        clear();
      }
    });
  }

  return <>
    <button className="file-launch" type="button" disabled={props.disabled} onClick={show}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <path d="M21 11 12 20a6 6 0 0 1-8-9l9-9a4 4 0 0 1 6 6l-9 9a2 2 0 0 1-3-3l8-8" />
      </svg>{t.title}
    </button>
    {createPortal(<dialog className="tasks-dialog files" ref={dialog} aria-label={t.title}
      onCancel={event => { if (busy) event.preventDefault(); }}
      onClose={() => { clear(); setFiles(undefined); }}>
      <header className="task-bar">
        <h2>{t.title}{files && ' · ' + files.length}</h2>
        <button className="close task-icon" disabled={busy} aria-label={common.close}
          onClick={() => dialog.current!.close()}>×</button>
      </header>
      <div className="task-body" key={preview?.file.id ?? 'list'}>
        <strong>{props.title}</strong>
        {largePhoto && <>
          <h3>{largePhoto.name} · {size(largePhoto.size)}</h3>
          <p>{t.reduce}</p>
          <div className="task-actions">
            <button onClick={clear}>{common.cancel}</button>
            <button className="primary" onClick={() => add(largePhoto)}>{t.optimize}</button>
          </div>
        </>}
        {files && !preview && !largePhoto && <>
          {!target.access && <>
            <p>{t.hint}</p>
            {files.length >= fileLimit ? <p>{t.full}</p> :
              <button className="primary" disabled={busy} onClick={() => picker.current!.click()}>+ {t.add}</button>}
            <input hidden ref={picker} type="file" accept="image/png,image/jpeg,text/plain,application/pdf,.txt,.pdf"
              onChange={event => {
                const input = event.target.files?.[0];
                event.target.value = '';
                if (!input) return;
                if (input.size > byteLimit && input.size <= 16 * 1024 * 1024 &&
                    format(input.name)?.startsWith('image/')) {
                  clear();
                  setLargePhoto(input);
                } else add(input);
              }} />
          </>}
          {!files.length && <p>{t.empty}</p>}
          {files.map(file => <button key={file.id} className="file-row" disabled={busy} onClick={() => open(file)}>
            <span className="file-icon">{file.type.startsWith('image/')
              ? <Photo file={file} call={call} target={target} /> : file.type === 'text/plain' ? 'TXT' : 'PDF'}</span>
            <span>{file.name}<small>{size(file.size)} · {t.open} →</small></span>
          </button>)}
        </>}
        {preview && <>
          <button disabled={busy} onClick={clear}>← {t.back}</button>
          <h3>{preview.file.name} · {size(preview.file.size)}</h3>
          {preview.file.type.startsWith('image/') &&
            <Photo file={preview.file} blob={preview.blob} call={call} target={target} />}
          {preview.text !== undefined && <pre>{preview.text}</pre>}
          {!target.access && <p>{preview.file.type === 'application/pdf' ? t.pdf : t.fallback}</p>}
          {confirm ? <>
            <strong>{confirm === 'send' ? t.confirm : t.removePrompt}</strong>
            <div className="task-actions">
              <button onClick={() => setConfirm(undefined)}>{common.cancel}</button>
              <button className={confirm === 'send' ? 'primary' : 'danger'} onClick={() => apply(preview.file.id)}>
                {confirm === 'send' ? t.send : t.remove}
              </button>
            </div>
          </> : <div className="task-actions">
            <button disabled={busy} className="primary" onClick={() => download(preview.file, preview.blob)}>
              {t.save}
            </button>
            {!target.access && <>
              <button disabled={busy} onClick={() => setConfirm('send')}>{t.send}</button>
              <button disabled={busy} className="danger" onClick={() => setConfirm('remove')}>{t.remove}</button>
            </>}
          </div>}
        </>}
      </div>
      {(busy || error || sent) && <footer className="task-footer">
        {error ? <p role="alert">{error}</p> :
          <p role="status">{sent ? t.sent : common.loading + (progress === undefined ? '' : ' ' + progress + '%')}</p>}
      </footer>}
    </dialog>, document.body)}
  </>;
}