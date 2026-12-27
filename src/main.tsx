import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createBrowserNotesApi } from './notes/api';
import { recoverDraft } from './notes/autosave';
import { getLanguage, messages } from './i18n';
import './styles.css';
import './notes/editor.css';

const language = getLanguage(
  navigator.language,
  window.Telegram?.WebApp?.initDataUnsafe?.user?.language_code,
);

document.documentElement.lang = language;
document.title = messages[language].appName;

const notesApi = createBrowserNotesApi(localStorage);
const pending = await recoverDraft(notesApi);
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App language={language} notesApi={notesApi} pending={pending} />
  </StrictMode>,
);