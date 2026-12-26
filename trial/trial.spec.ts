import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@playwright/test';
import { note } from './backend/lib/note.js';
import type { Database, Request } from './backend/lib/note.js';

function database(seed = false): Database {
  const sql = new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE trial_notes(owner INTEGER PRIMARY KEY, id TEXT, revision INTEGER, content TEXT)');
  if (seed) {
    sql.exec(`INSERT INTO trial_notes VALUES (7,'sketch',6,'{"version":1,"elements":[{"id":"stroke"}]}')`);
  }
  sql.exec('ALTER TABLE trial_notes ADD COLUMN title TEXT');
  sql.exec(`CREATE TABLE notes(owner INTEGER, id TEXT, title TEXT, revision INTEGER, content TEXT,
    updated INTEGER, PRIMARY KEY(owner,id))`);
  return {
    async all(query, params) { return sql.prepare(query).all(params); },
    async get(query, params) { return sql.prepare(query).get(params) ?? null; },
    async run(query, params) { return { rowsAffected: Number(sql.prepare(query).run(params).changes) }; },
  };
}

test('isolates accounts and rejects stale writes atomically', async () => {
  const db = database();
  const content = JSON.stringify({ version: 1, elements: [] });
  const input = { action: 'save', id: 'test', revision: 0, content } as const;
  await expect(note(db, 1, input)).resolves.toEqual({ id: 'test', revision: 1 });
  await expect(note(db, 1, input)).resolves.toEqual({ conflict: true });
  await expect(note(db, 2, { action: 'load' })).resolves.toBeNull();
  await expect(note(db, 2, { action: 'load', id: input.id })).resolves.toBeNull();
  const edit = { ...input, revision: 1, content: '{"version":1,"elements":[{"id":"stroke"}]}' };
  await expect(note(db, 2, edit)).resolves.toEqual({ conflict: true });
  await expect(note(db, 1, edit)).resolves.toEqual({ id: 'test', revision: 2 });
  await expect(note(db, 1, { ...input, revision: 1 })).resolves.toEqual({ conflict: true });
  await expect(note(db, 1, { action: 'load' })).resolves.toEqual({
    id: 'test', title: null, revision: 2, content: edit.content,
  });
});

test('renames a migrated drawing without losing strokes or allowing stale or foreign writes', async () => {
  const db = database(true);
  const content = '{"version":1,"elements":[{"id":"stroke"}]}';
  const rename = { action: 'updateFirst', id: 'sketch', revision: 6, content, title: 'План' } as const;
  await expect(note(db, 8, rename)).resolves.toEqual({ conflict: true });
  await expect(note(db, 7, rename)).resolves.toEqual({ id: 'sketch', revision: 7 });
  await expect(note(db, 7, { ...rename, title: 'Stale' })).resolves.toEqual({ conflict: true });
  await note(db, 7, { ...rename, action: 'save', revision: 7, title: 'First drawing' });
  await expect(note(db, 7, { action: 'load' })).resolves.toEqual({
    id: 'sketch', title: 'План', revision: 8, content,
  });
  await expect(note(db, 8, { action: 'list' })).resolves.toEqual([]);
});

test('preserves the original sketch and scopes new notes to the verified owner', async () => {
  const db = database();
  const content = '{"version":1,"elements":[{"id":"original"}]}';
  for (let revision = 0; revision < 6; revision++) {
    await note(db, 7, { action: 'save', id: 'original', revision, content });
  }
  const added = { action: 'put', revision: 0, id: 'another', title: 'Plan', content } as const;
  await note(db, 7, added);
  await expect(note(db, 7, { action: 'list' })).resolves.toEqual([
    { id: 'original', legacy: 1, title: null }, { id: 'another', legacy: 0, title: 'Plan' },
  ]);
  await expect(note(db, 8, { action: 'list' })).resolves.toEqual([]);
  await expect(note(db, 8, { action: 'open', id: added.id })).resolves.toBeNull();
  await expect(note(db, 8, { ...added, revision: 1 })).resolves.toEqual({ conflict: true });
  await note(db, 8, { ...added, title: 'Other account' });
  await expect(note(db, 7, { ...added, revision: 1, title: 'Trip' })).resolves.toMatchObject({ revision: 2 });
  await expect(note(db, 7, { ...added, revision: 1 })).resolves.toEqual({ conflict: true });
  await expect(note(db, 7, { action: 'open', id: added.id })).resolves.toMatchObject({ title: 'Trip' });
  await expect(note(db, 7, { action: 'load' })).resolves.toEqual({ id: 'original', title: null, revision: 6, content });
  await expect(note(db, 0, { action: 'list' })).rejects.toThrow();
});

test('switches notes, restores editable text, retries and saves a conflicting draft separately', async ({ page }) => {
  const db = database();
  await note(db, 1, { action: 'save', revision: 0, id: 'old', content: '{"version":1,"elements":[]}' });
  let offline = false;
  let writing = false;
  let concurrent = false;
  await page.exposeFunction('invoke', async (input: Request) => {
    if (offline) throw Error('Offline');
    if (input.action === 'put') {
      if (writing) concurrent = true;
      writing = true;
      await new Promise(resolve => setTimeout(resolve, 250));
      writing = false;
    }
    return note(db, 1, input);
  });
  await page.route('https://telegram.org/js/**', route => route.fulfill({
    contentType: 'application/javascript',
    body: `window.Telegram = { WebApp: { ready() {}, expand() {}, colorScheme: 'dark',
      onEvent(name, cb) { window.light = () => { this.colorScheme = 'light'; cb(); }; },
      Serverless: {
        call(name, input, callback) {
          if (name !== 'note') throw Error('Unexpected endpoint');
          window.invoke(input).then(result => callback(null, result), () => callback(Error('Offline')));
        }
      }
    } };`,
  }));
  await page.goto('/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const status = page.locator('.editor-header [role=status]');
  await button('First drawing').click();
  await expect(page.locator('.excalidraw')).toHaveClass(/theme--dark/);
  await page.evaluate('window.light()');
  await expect(page.locator('.excalidraw')).not.toHaveClass(/theme--dark/);
  await button('Back to notes').click();
  await button('Create note').click();
  const title = page.getByRole('textbox', { name: 'Title', exact: true });
  await title.fill('Plan');
  await expect(status).toHaveText('Saved');
  await page.locator('label').filter({ has: page.getByRole('radio', { name: 'Text', exact: true }) }).click();
  await page.locator('canvas.interactive').click({ position: { x: 250, y: 250 } });
  offline = true;
  await page.locator('textarea').fill('Trip 42');
  await page.keyboard.press('Escape');
  await expect(status).toHaveText('Save failed');
  await expect(button('Back to notes')).toBeDisabled();
  offline = false;
  await button('Retry').click();
  await expect(status).toHaveText('Saved');
  await page.reload();
  await button('Plan').click();
  const canvas = page.locator('canvas.interactive');
  const box = await canvas.boundingBox();
  await canvas.dblclick({ position: { x: box!.width / 2, y: box!.height / 2 } });
  await expect(page.locator('textarea')).toHaveValue('Trip 42');
  await page.keyboard.press('Escape');
  const [row] = await db.all('SELECT * FROM notes', {}) as { id: string; content: string; revision: number }[];
  await note(db, 1, { ...row, action: 'put', title: 'Remote' });
  await title.fill('Draft');
  await expect(status).toContainText('another device');
  await button('Save a copy').click();
  await expect(status).toHaveText('Saved');
  const [copy] = await db.all("SELECT * FROM notes WHERE title = 'Copy · Draft'", {}) as
    { id: string; content: string; revision: number }[];
  await note(db, 1, { ...copy, action: 'put', title: 'Updated copy' });
  await title.fill('Local copy');
  await expect(status).toContainText('another device');
  page.once('dialog', dialog => dialog.accept());
  await button('Load latest').click();
  await expect(title).toHaveValue('Updated copy');
  await button('Back to notes').click();
  await expect(button('Updated copy')).toBeVisible();
  await expect(button('Remote')).toBeVisible();
  await expect(button('First drawing')).toBeVisible();
  expect(concurrent).toBe(false);
});

test('shows the existing drawing first on a narrow dark Telegram screen without rewriting it', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const calls: string[] = [];
  await page.exposeFunction('invoke', (input: Request) => {
    calls.push(input.action);
    if (input.action === 'list') return [{ id: 'original', title: null, legacy: 1 }];
    return { id: 'original', revision: 6, content: '{"version":1,"elements":[]}' };
  });
  await page.route('https://telegram.org/js/**', route => route.fulfill({
    contentType: 'application/javascript',
    body: `window.Telegram = { WebApp: { ready() {}, expand() {}, colorScheme: 'dark',
      initDataUnsafe: { user: { language_code: 'ru' } },
      Serverless: { call(name, input, done) { window.invoke(input).then(row => done(null, row)); } }
    } };`,
  }));
  await page.goto('/');
  await expect(page.getByText('Мои заметки')).toBeVisible();
  await expect(page.locator('html')).toHaveCSS('color', 'rgb(245, 245, 245)');
  await page.screenshot({ path: 'test-results/list.png' });
  await page.getByText('Первый рисунок').click();
  await expect(page.locator('canvas.interactive')).toBeVisible();
  await expect(page.getByText('Сохранено', { exact: true })).toBeVisible();
  await expect(page.locator('body')).not.toContainText('original');
  await expect(page.locator('html')).toHaveJSProperty('scrollWidth', 360);
  await page.screenshot({ path: 'test-results/editor.png' });
  await page.getByText('К заметкам').click();
  await expect(page.getByText('Мои заметки')).toBeVisible();
  expect(calls).toEqual(['list', 'load', 'list']);
});

test('autosaves the first drawing title and restores it after reopening', async ({ page }) => {
  const db = database();
  await note(db, 1, { action: 'save', id: 'old', revision: 0, content: '{"version":1,"elements":[]}' });
  await page.setViewportSize({ width: 360, height: 740 });
  await page.exposeFunction('invoke', (input: Request) => note(db, 1, input));
  await page.route('https://telegram.org/js/**', route => route.fulfill({
    contentType: 'application/javascript',
    body: `window.Telegram = { WebApp: { ready() {}, expand() {}, initDataUnsafe: { user: { language_code: 'ru' } },
      Serverless: { call(name, input, done) { window.invoke(input).then(row => done(null, row)); } }
    } };`,
  }));
  await page.goto('/');
  await page.getByText('Первый рисунок').click();
  const title = page.getByRole('textbox', { name: 'Название' });
  await expect(title).toHaveValue('Первый рисунок');
  await title.fill('Схема двора');
  await expect(page.locator('.editor-header [role=status]')).toHaveText('Сохранено');
  await page.getByText('К заметкам').click();
  await expect(page.getByText('Схема двора')).toBeVisible();
  await page.reload();
  await page.getByText('Схема двора').click();
  await expect(title).toHaveValue('Схема двора');
});