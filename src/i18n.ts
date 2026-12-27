export type Language = 'ru' | 'en';

export const saveLabels = {
  ru: {
    saving: 'Сохраняем…', saved: 'Сохранено', failed: 'Не удалось сохранить',
    conflict: 'Заметка изменена или удалена. Автосохранение приостановлено.',
    latest: 'Загрузить актуальную версию',
    discard: 'Отбросить мои изменения и загрузить актуальную версию?',
    copy: 'Сохранить мои изменения отдельной заметкой',
    loadFailed: 'Не удалось загрузить актуальную версию. Черновик остался открыт.',
    copyFailed: 'Не удалось сохранить копию. Черновик остался открыт.',
    readOnly: 'Заметки доступны для чтения. Для записи нужен браузер с Web Locks на HTTPS или localhost.',
  },
  en: {
    saving: 'Saving…', saved: 'Saved', failed: 'Could not save the note',
    conflict: 'Note changed or deleted. Autosave paused.',
    latest: 'Load latest version',
    discard: 'Discard my changes and load the latest version?',
    copy: 'Save my changes as a new note',
    loadFailed: 'Could not load the latest version. Your draft is still open.',
    copyFailed: 'Could not save a copy. Your draft is still open.',
    readOnly: 'Notes are read-only. Saving requires Web Locks on HTTPS or localhost.',
  },
};

type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };

interface Messages {
  appName: string;
  notesTitle: string;
  emptyTitle: string;
  emptyDescription: string;
  createNote: string;
  untitledNote: string;
  backToNotes: string;
  storageError: string;
  retry: string;
  title: string;
  remove: string;
  deleteError: string;
  search: string;
  noMatches: string;
  noteForms: PluralForms;
}

export const messages: Record<Language, Messages> = {
  ru: {
    appName: 'Карман',
    notesTitle: 'Мои заметки',
    emptyTitle: 'Пока нет заметок',
    emptyDescription: 'Создайте первую заметку, чтобы сохранить мысль, рисунок или схему.',
    createNote: 'Создать заметку',
    untitledNote: 'Новая заметка',
    backToNotes: 'К заметкам',
    storageError: 'Не удалось сохранить заметку',
    retry: 'Повторить',
    title: 'Название', remove: 'Удалить',
    deleteError: 'Не удалось удалить. Обновите список и проверьте заметку.',
    search: 'Поиск по названию и тексту', noMatches: 'Ничего не найдено',
    noteForms: { one: 'заметка', few: 'заметки', many: 'заметок', other: 'заметки' },
  },
  en: {
    appName: 'Karman',
    notesTitle: 'My notes',
    emptyTitle: 'No notes yet',
    emptyDescription: 'Create your first note to save a thought, a drawing, or a diagram.',
    createNote: 'Create note',
    untitledNote: 'Untitled note',
    backToNotes: 'Back to notes',
    storageError: 'Could not save the note',
    retry: 'Retry',
    title: 'Title', remove: 'Delete',
    deleteError: 'Could not delete. Refresh the list and check the note.',
    search: 'Search by title or text', noMatches: 'No results',
    noteForms: { one: 'note', other: 'notes' },
  },
};

export function getLanguage(browserLanguage: string, telegramLanguageCode?: string): Language {
  const language = telegramLanguageCode?.trim() || browserLanguage;
  return language.toLowerCase().startsWith('ru') ? 'ru' : 'en';
}

export function formatNoteCount(count: number, language: Language): string {
  const category = new Intl.PluralRules(language).select(count);
  const forms = messages[language].noteForms;
  return `${count} ${forms[category] ?? forms.other}`;
}

export function formatNoteDate(date: Date, language: Language): string {
  return new Intl.DateTimeFormat(language, { dateStyle: 'long' }).format(date);
}