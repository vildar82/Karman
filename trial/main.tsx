import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Excalidraw } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import '@excalidraw/excalidraw/index.css';
import type { Request } from './backend/lib/note';

type Row = { id: string; revision: number; content: string };
type WebApp = {
  ready(): void;
  expand(): void;
  disableVerticalSwipes?(): void;
  initDataUnsafe?: { user?: { language_code?: string } };
  Serverless?: { call(name: string, input: Request, done: (error: unknown, result: unknown) => void): void };
};
const app = (window as Window & { Telegram?: { WebApp?: WebApp } }).Telegram?.WebApp;
const ru = (app?.initDataUnsafe?.user?.language_code ?? navigator.language).startsWith('ru');
document.documentElement.lang = ru ? 'ru' : 'en';
const labels = ru ? {
  test: 'Только тестовые данные', save: 'Сохранить', retry: 'Повторить', saved: 'Запись подтверждена',
  conflict: 'Конфликт версий. Правка осталась на холсте.', failed: 'Не удалось сохранить',
  load: 'Ошибка загрузки. Откройте в Telegram.', loading: 'Загрузка…',
} : {
  test: 'Test data only', save: 'Save', retry: 'Retry', saved: 'Write confirmed',
  conflict: 'Revision conflict. Edits kept on canvas.', failed: 'Save failed',
  load: 'Load failed. Open in Telegram.', loading: 'Loading…',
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

function Trial() {
  const editor = useRef<ExcalidrawImperativeAPI | null>(null);
  const [row, setRow] = useState<Row>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(labels.loading);

  async function load() {
    setStatus(labels.loading);
    try {
      const result = await call({ action: 'load' }) as Row | null;
      const initial = result ?? {
        id: crypto.randomUUID(), revision: 0, content: JSON.stringify({ version: 1, elements: [] }),
      };
      if (!Array.isArray(JSON.parse(initial.content).elements)) throw Error('Invalid document');
      setRow(initial);
      setStatus('');
    } catch {
      setStatus(labels.load);
    }
  }

  useEffect(() => {
    app?.ready();
    app?.expand();
    app?.disableVerticalSwipes?.();
    void load();
  }, []);

  async function save() {
    if (!editor.current || !row || busy) return;
    setBusy(true);
    setStatus('…');
    const started = performance.now();
    try {
      const content = JSON.stringify({ version: 1, elements: editor.current.getSceneElements() });
      const result = await call({ action: 'save', id: row.id, revision: row.revision, content }) as
        { conflict?: boolean; revision?: number; id?: string };
      if (result.conflict) return setStatus(labels.conflict);
      if (result.id !== row.id || result.revision !== row.revision + 1) throw Error('Invalid acknowledgement');
      setRow({ id: row.id, revision: result.revision, content });
      const ms = Math.round(performance.now() - started);
      setStatus(`${labels.saved} · ${new Blob([content]).size} B · ${ms} ms`);
    } catch {
      setStatus(labels.failed);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <header>
      <strong>{labels.test}</strong>
      {row && <><button disabled={busy} onClick={save}>{labels.save}</button>
        <small>{row.id} · r{row.revision}</small></>}
      <span role="status">{status}</span>
      {status === labels.load && <button onClick={load}>{labels.retry}</button>}
    </header>
    {row && <main><Excalidraw langCode={ru ? 'ru-RU' : 'en'}
      excalidrawAPI={api => { editor.current = api; }}
      initialData={{ elements: JSON.parse(row.content).elements, scrollToContent: true }}
      UIOptions={{ tools: { image: false } }} /></main>}
  </>;
}

createRoot(document.getElementById('root')!).render(<Trial />);