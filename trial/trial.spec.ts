import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@playwright/test';
import { note } from './backend/lib/note.js';
import type { Database, Request } from './backend/lib/note.js';

function database(): Database {
  const sql = new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE trial_notes(owner INTEGER PRIMARY KEY, id TEXT, revision INTEGER, content TEXT)');
  return {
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
  await expect(note(db, 1, { action: 'load' })).resolves.toEqual({ id: 'test', revision: 2, content: edit.content });
});

test('retries a failed canvas write and restores the saved text', async ({ page }) => {
  const db = database();
  let offline = false;
  await page.exposeFunction('invoke', (input: Request) => {
    if (offline) throw Error('Offline');
    return note(db, 1, input);
  });
  await page.route('https://telegram.org/js/**', route => route.fulfill({
    contentType: 'application/javascript',
    body: `window.Telegram = { WebApp: { ready() {}, expand() {}, Serverless: {
      call(name, input, callback) {
        if (name !== 'note') throw Error('Unexpected endpoint');
        window.invoke(input).then(result => callback(null, result), () => callback(Error('Offline')));
      }
    } } };`,
  }));
  await page.goto('/');
  await page.locator('label').filter({ has: page.getByRole('radio', { name: 'Text', exact: true }) }).click();
  await page.locator('canvas.interactive').click({ position: { x: 250, y: 250 } });
  await page.locator('textarea').fill('Trial 42');
  await page.keyboard.press('Escape');
  const save = page.getByRole('button', { name: 'Save', exact: true });
  offline = true;
  await save.click();
  await expect(page.locator('header')).toContainText('Save failed');
  offline = false;
  await save.click();
  await expect(page.locator('header')).toContainText('r1');
  await page.reload();
  await expect(page.locator('header')).toContainText('r1');
  await expect(page.locator('canvas.interactive')).toBeVisible();
  const canvas = await page.locator('canvas.interactive').boundingBox();
  await page.locator('canvas.interactive').dblclick({
    position: { x: canvas!.width / 2, y: canvas!.height / 2 },
  });
  await expect(page.locator('textarea')).toHaveValue('Trial 42');
});