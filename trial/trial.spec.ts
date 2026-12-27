import { database } from './testDatabase.js';
import { expect, test } from '@playwright/test';
import { note } from './backend/lib/note.js';
import { draw } from './backend/lib/drawing.js';
import { readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Request } from './backend/lib/note.js';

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
    { id: 'another', legacy: 0, title: 'Plan', revision: 1 },
    { id: 'original', legacy: 1, title: null, revision: 6 },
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
          if (name === 'tasks') return callback(null, { tasks: [], notes: [] });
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
  await page.getByRole('searchbox').fill('RIP 4');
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

test('moves an agent shape and its label and bound arrow before and after reopening', async ({ page }) => {
  const db = database();
  const id = crypto.randomUUID();
  const result = await draw(db, 1, { request: id, title: 'Схема', revision: 0, items: [
    ['rectangle', 'idea', 0, 0, 160, 100, 'Идея', 20, '#e6f0ff', null, null],
    ['ellipse', 'plan', 320, 0, 160, 100, 'План', 20, '#d6f6ec', null, null],
    ['arrow', 'idea', 'plan', 'оценить', 16, null, null],
  ] });
  expect(result).toMatchObject({ revision: 1 });
  const read = async () => {
    const row = await note(db, 1, { action: 'open', id }) as { content: string };
    return JSON.parse(row.content).elements;
  };
  await page.exposeFunction('invoke', (input: Request) => note(db, 1, input));
  await page.route('https://telegram.org/js/**', route => route.fulfill({
    contentType: 'application/javascript',
    body: `window.Telegram = { WebApp: { ready() {}, expand() {}, onEvent() {}, colorScheme: 'light',
      initDataUnsafe: { user: { language_code: 'ru' } },
      Serverless: { call(name, input, done) {
        if (name === 'tasks') return done(null, { tasks: [], notes: [] });
        window.invoke(input).then(row => done(null, row));
      } }
    } };`,
  }));
  await page.goto('/');
  const open = async () => {
    await page.getByRole('button', { name: 'Схема', exact: true }).click();
    await expect(page.locator('canvas.interactive')).toBeVisible();
    await expect(page.locator('.editor-header [role=status]')).toHaveText('Сохранено');
  };
  for (const step of [1, 2]) {
    await open();
    const before = await read();
    const box = (await page.locator('canvas.interactive').boundingBox())!;
    const x = box.x + box.width / 2 - 160;
    const y = box.y + box.height / 2 + (before[0].y - before[2].y) / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 80, { steps: 10 });
    await page.mouse.up();
    await expect.poll(async () => (await read())[0].y - before[0].y).toBeGreaterThan(60);
    const [shape, label, target, , arrow, caption] = await read();
    expect(label).toMatchObject({ containerId: shape.id, text: 'Идея' });
    expect(label.y + label.height / 2).toBeCloseTo(shape.y + shape.height / 2, 0);
    expect(arrow).toMatchObject({ startBinding: { elementId: shape.id }, endBinding: { elementId: target.id } });
    expect(arrow.y).toBeGreaterThan(before[4].y + 20);
    expect(arrow.points[1][1]).toBeLessThan(-20 * step);
    expect(caption).toMatchObject({ containerId: arrow.id, text: 'оценить' });
    await page.reload();
  }
});

test.describe('phone layout', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 360, height: 740 } });

  test('opens the public skill example on a dark mobile canvas', async ({ page }) => {
    const skill = new URL('../skills/karman-personal/', import.meta.url);
    const input = JSON.parse(readFileSync(new URL('assets/flow.json', skill), 'utf8'));
    const { prepare } = await import(new URL('scripts/drawing.mjs', skill).href);
    const { preview } = prepare(input, []);
    const { command } = prepare(input, ['--write', preview.prepared]);
    unlinkSync(preview.svg);
    rmdirSync(dirname(preview.svg));
    const db = database();
    expect(await draw(db, 1, command)).toMatchObject({ key: preview.key, revision: 1 });
    await page.exposeFunction('invoke', (request: Request) => note(db, 1, request));
    await page.route('https://telegram.org/js/**', route => route.fulfill({
      contentType: 'application/javascript',
      body: `window.Telegram = { WebApp: { ready() {}, expand() {}, onEvent() {}, colorScheme: 'dark',
        Serverless: { call(name, input, done) {
          if (name === 'tasks') return done(null, { tasks: [], notes: [] });
          window.invoke(input).then(row => done(null, row));
        } }
      } };`,
    }));
    await page.goto('/');
    await page.getByRole('button', { name: input.title, exact: true }).tap();
    await expect(page.locator('.excalidraw')).toHaveClass(/theme--dark/);
    await expect(page.locator('canvas.interactive')).toBeVisible();
    await expect(page.locator('.editor-header [role=status]')).toHaveText('Saved');
    await expect(page.locator('html')).toHaveJSProperty('scrollWidth', 360);
    await page.screenshot({ path: 'test-results/agent-drawing.png' });
  });
});

test('shows the existing drawing on a narrow dark Telegram screen without rewriting it', async ({ page }) => {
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
      Serverless: { call(name, input, done) {
        if (name === 'tasks') return done(null, { tasks: [], notes: [] });
        window.invoke(input).then(row => done(null, row));
      } }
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
      Serverless: { call(name, input, done) {
        if (name === 'tasks') return done(null, { tasks: [], notes: [] });
        window.invoke(input).then(row => done(null, row));
      } }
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
  await page.getByText('К заметкам').click();
  const search = page.getByRole('searchbox');
  await search.fill('нет такого');
  await expect(page.getByText('Ничего не найдено')).toBeVisible();
  await search.fill('ЕМА ДВ');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Удалить · Схема двора').click();
  await expect(page.getByText('Заметка в корзине')).toBeVisible();
  await button('Восстановить').click();
  await expect(search).toHaveValue('ЕМА ДВ');
  await expect(button('Схема двора')).toBeVisible();
  await button('Удалить · Схема двора').click();
  await expect(page.getByText('Ничего не найдено')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Пока нет заметок')).toBeVisible();
});

test('searches owner text and labels, sorts edits, blocks stale deletes and replay after deletion', async () => {
  const db = database(true);
  const content = JSON.stringify({ version: 1, elements: [
    { type: 'text', text: 'Тропинка' },
    { type: 'text', containerId: 'rect', text: 'Зона\nотдыха', originalText: 'Зона отдыха' },
  ] });
  const create = { action: 'put', id: 'new', title: 'Аллея', revision: 0, content } as const;
  await note(db, 7, create);
  const search = (query: string) => note(db, 7, { action: 'list', query, first: 'Первый рисунок' });
  await expect(search('рисУН')).resolves.toMatchObject([{ id: 'sketch' }]);
  await expect(search('')).resolves.toMatchObject([{ id: 'new' }, { id: 'sketch' }]);
  await db.run('UPDATE notes SET updated = 1 WHERE owner = :owner', { ':owner': 7 });
  const edit = { action: 'updateFirst', id: 'sketch', revision: 6, title: 'Парк', content } as const;
  await note(db, 7, edit);
  await expect(search('ЛЛЕ')).resolves.toMatchObject([{ id: 'new' }]);
  await expect(search('АрК')).resolves.toMatchObject([{ id: 'sketch' }]);
  for (const query of ['РОП', 'на От', ' ']) {
    await expect(search(query)).resolves.toMatchObject([{ id: 'sketch' }, { id: 'new' }]);
    await expect(note(db, 8, { action: 'list', query })).resolves.toEqual([]);
  }
  for (const [legacy, id, revision] of [[true, 'sketch', 7], [false, 'new', 1]] as const) {
    const remove = { action: 'delete', legacy, id, revision } as const;
    await expect(note(db, 8, remove)).resolves.toEqual({ conflict: true });
    await expect(note(db, 7, { ...remove, revision: revision - 1 })).resolves.toEqual({ conflict: true });
    await expect(note(db, 7, remove)).resolves.toEqual({ deleted: true });
    await expect(note(db, 7, { action: legacy ? 'load' : 'open', id })).resolves.toBeNull();
    await expect(note(db, 7, { ...(legacy ? edit : create), revision })).resolves.toEqual({ conflict: true });
    const replay = { action: legacy ? 'save' : 'put', id, revision: 0, title: 'Replay', content } as const;
    await expect(note(db, 7, replay)).resolves.toEqual({ conflict: true });
  }
  await expect(search('')).resolves.toEqual([]);
});