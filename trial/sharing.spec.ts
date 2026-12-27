import { expect, test, type Page } from '@playwright/test';
import { attachments, type FileRequest } from './backend/lib/attachments.js';
import { note, type Database, type Request } from './backend/lib/note.js';
import { sharing, type ShareRequest } from './backend/lib/sharing.js';
import type { Board, Card, TaskRequest } from './backend/lib/taskModel.js';
import { tasks } from './backend/lib/tasks.js';
import { database, uploadCache } from './testDatabase.js';
import { draw } from './backend/lib/drawing.js';
import {
  checkCut, checkDetach, checkDuplicate, checkLayout, checkWholeCut, drawDiagram, longCaption,
} from '../e2e/diagram.js';

const owner = 71;
const recipient = 82;
const content = '{"version":1,"elements":[]}';
const home = process.env.KARMAN_PUBLIC_ASSETS === '1' ? 'https://app9116516595.tgcloud.ai/' : '/';

async function client(page: Page, db: Database, actor: number, lang = 'ru', launch = '', loseCopy = false) {
  const cache = uploadCache();
  await page.setViewportSize({ width: 320, height: 680 });
  await page.exposeFunction('invoke', async (endpoint: string, input: unknown) => {
    if (endpoint === 'sharing') return sharing(db, actor, input as ShareRequest);
    if (endpoint === 'note') return note(db, actor, input as Request);
    if (endpoint === 'tasks') {
      const request = input as TaskRequest;
      const result = await tasks(db, actor, request);
      if (loseCopy && request.action === 'create') {
        loseCopy = false;
        throw Error('Lost response');
      }
      return result;
    }
    if (endpoint === 'attachments') return attachments(db, cache, async () => { throw Error(); },
      actor, input as FileRequest);
    throw Error('Unknown endpoint');
  });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'telegram.org' && url.pathname === '/js/telegram-web-app.js') {
      return route.fulfill({ contentType: 'application/javascript', body: `
        Object.defineProperty(navigator, 'clipboard', { value: {
          async writeText(value) { if (window.denied) throw Error(); window.copied = value; }
        } });
        window.Telegram = { WebApp: {
          ready() {}, expand() {}, colorScheme: '${lang === 'ru' ? 'dark' : 'light'}',
          initDataUnsafe: { user: { language_code: '${lang}', id: 999 } },
          Serverless: { call(endpoint, input, done) {
            window.invoke(endpoint, input).then(value => done(null, value), () => done(Error()));
          } }
        }};
      ` });
    }
    if (url.origin !== new URL(home, 'http://127.0.0.1:4185').origin ||
        url.pathname.startsWith('/api/') || route.request().method() !== 'GET') return route.abort();
    return route.continue();
  });
  await page.goto(home + launch);
  return (name: string) => page.getByRole('button', { name, exact: true });
}

async function checkCopy(page: Page, label: string, expected: string | RegExp) {
  const field = page.getByLabel(label);
  await expect(field).toHaveValue(expected);
  const button = page.getByRole('button', { name: 'Скопировать', exact: true });
  await button.click();
  await expect(page.getByText('Скопировано', { exact: true })).toBeVisible();
  expect(await page.evaluate('window.copied')).toEqual(await field.inputValue());
  await page.evaluate('window.denied = true');
  await button.click();
  await expect(page.getByText(/скопируйте значение вручную/)).toBeVisible();
  await field.click();
  expect(await field.evaluate((el: HTMLInputElement) =>
    el.selectionStart === 0 && el.selectionEnd === el.value.length)).toBe(true);
  return field.inputValue();
}

test('a private note invitation, two clients, a forwarded link, conflict copy and revocation', async ({
  page, context,
}) => {
  const db = database();
  const guest = await context.newPage();
  const theirs = await client(guest, db, recipient);
  await theirs('Доступно мне').click();
  const id = await checkCopy(guest, 'Мой Telegram ID', String(recipient));
  await note(db, owner, { action: 'put', id: 'plan', revision: 0, title: 'План сада', content });
  const mine = await client(page, db, owner);
  await mine('План сада').click();
  await mine('Доступ').click();
  await page.getByLabel('Telegram ID получателя').fill(id);
  await page.getByRole('combobox', { name: 'Права' }).selectOption('edit');
  await mine('Создать приглашение').click();
  const link = await checkCopy(page, 'Одноразовая ссылка', /^https:\/\/t.me\/karman_notes_bot\?startapp=share_/);
  await expect(page.getByText(/Ждём согласия/)).toBeVisible();
  await expect(mine('Подтвердить доступ')).toHaveCount(0);
  const launch = '?tgWebAppStartParam=' + new URL(link).searchParams.get('startapp');
  const other = await context.newPage();
  await client(other, db, 93, 'en', launch);
  await expect(other.getByRole('alert')).toContainText('unavailable');
  await expect(other.locator('body')).not.toContainText('План сада');
  await other.close();
  await guest.goto(home + launch);
  await expect(guest.getByText(/Владелец · Telegram ID 71/)).toBeVisible();
  await expect(guest.locator('body')).not.toContainText('План сада');
  await theirs('Принять приглашение').click();
  await expect(guest.getByText(/Попросите владельца подтвердить/)).toBeVisible();
  await theirs('Обновить').click();
  await expect(guest.getByText(/Попросите владельца подтвердить/)).toBeVisible();
  await expect(guest.locator('body')).not.toContainText('План сада');
  await mine('Обновить').click();
  await expect(page.getByText(/Адресат согласился/)).toBeVisible();
  await expect(mine('Подтвердить доступ')).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: 'test-results/share-owner.png' });
  page.once('dialog', dialog => dialog.accept());
  await mine('Подтвердить доступ').click();
  await expect(page.getByText('Доступ открыт')).toBeVisible();
  await theirs('Обновить').click();
  await guest.getByText('План сада').click();
  await expect(theirs('Доступ')).toHaveCount(0);
  await expect(theirs('Задачи')).toHaveCount(0);
  await guest.getByLabel('Название', { exact: true }).fill('Розы');
  await expect(guest.getByText('Сохранено', { exact: true })).toBeVisible();
  await mine('Закрыть').click();
  await page.getByLabel('Название', { exact: true }).fill('Тюльпаны');
  await expect(page.getByText(/изменилась на другом/)).toBeVisible();
  await expect(page.getByLabel('Название', { exact: true })).toHaveValue('Тюльпаны');
  page.once('dialog', dialog => dialog.accept());
  await mine('Загрузить актуальную').click();
  await expect(page.getByLabel('Название', { exact: true })).toHaveValue('Розы');
  await mine('Доступ').click();
  await mine('Отозвать').click();
  await expect(page.getByText(/Кроме вас/)).toBeVisible();
  await guest.getByLabel('Название', { exact: true }).fill('Лилии');
  await expect(guest.getByText(/Доступ закрыт/)).toBeVisible();
  await theirs('Сохранить у себя').click();
  await expect(guest.getByText('Сохранено', { exact: true })).toBeVisible();
  expect(await note(db, recipient, { action: 'list' })).toMatchObject([{ title: 'Копия · Лилии' }]);
  expect(await note(db, owner, { action: 'list' })).toMatchObject([{ title: 'Розы' }]);
});

test('opening saved text as owner or shared editor leaves its revision and content intact', async ({
  page, context,
}) => {
  const db = database();
  const target = { kind: 'note', id: 'plan' } as const;
  const text = JSON.stringify({ version: 1, elements: [{
    id: 'label', type: 'text', text: 'Garden', x: 20, y: 20, width: 80, height: 25, boundElements: null,
  }] });
  await note(db, owner, { action: 'put', id: target.id, title: 'Plan', revision: 0, content: text });
  const { token, handle } = await sharing(db, owner, { action: 'invite', ...target, recipient, revision: 1,
    role: 'edit' });
  await sharing(db, recipient, { action: 'accept', token: token! });
  await sharing(db, owner, { ...target, action: 'approve', recipient, handle: handle! });

  for (const actor of [owner, recipient]) {
    const tab = actor === owner ? page : await context.newPage();
    await tab.clock.install();
    const button = await client(tab, db, actor, 'en');
    if (actor === recipient) await button('Shared with me').click();
    await tab.getByText('Plan', { exact: true }).click();
    await expect(tab.locator('canvas.interactive')).toBeVisible();
    await expect(tab.getByLabel('Title', { exact: true })).toBeEditable();
    await tab.clock.fastForward(1000);
    await expect(tab.locator('.editor-header [role=status]')).toHaveText('Saved');
    expect(await note(db, owner, { action: 'open', id: target.id })).toMatchObject({ revision: 1, content: text });
  }
});

for (const action of ['Cut', 'whole Cut', 'Duplicate', 'shared Ctrl+D', 'detach and Undo']) {
  test(`diagram bindings after ${action}`, async ({ page }) => {
    const db = database();
    const id = crypto.randomUUID();
    await note(db, owner, { action: 'put', id, title: 'Plan', revision: 0, content });
    const shared = action === 'shared Ctrl+D';
    if (shared) {
      const target = { kind: 'note', id } as const;
      const { token, handle } = await sharing(db, owner, { action: 'invite', ...target, recipient, revision: 1,
        role: 'edit' });
      await sharing(db, recipient, { action: 'accept', token: token! });
      await sharing(db, owner, { ...target, action: 'approve', recipient, handle: handle! });
    }
    if (action === 'detach and Undo') await page.clock.install();
    const button = await client(page, db, shared ? recipient : owner, 'en');
    await page.setViewportSize({ width: 1280, height: 800 });
    if (shared) await button('Shared with me').click();
    await page.getByText('Plan', { exact: true }).click();
    await drawDiagram(page);
    const open = async () => await note(db, owner, { action: 'open', id }) as { content: string; revision: number };
    const read = async () => JSON.parse((await open()).content).elements;
    if (action === 'Cut') await checkCut(page, read, 'menu');
    else if (action === 'whole Cut') await checkWholeCut(page, read);
    else if (action === 'detach and Undo') await checkDetach(page, read, async () => (await open()).revision, true);
    else await checkDuplicate(page, read, shared ? 'keyboard' : 'button', shared);
  });
}

for (const first of [false, true]) {
  const targetName = first ? 'first drawing' : 'shared editor';
  async function openDrawing(page: Page, items: unknown[]) {
    const db = database();
    const id = crypto.randomUUID();
    await draw(db, owner, { request: id, title: 'Plan', revision: 0, items });
    const read = async (legacy: boolean) => {
      const result = await note(db, owner, { action: legacy ? 'load' : 'open', id }) as { content: string };
      return JSON.parse(result.content).elements;
    };
    const original = await read(false);
    if (first) {
      await note(db, owner, { action: 'save', id, revision: 0,
        content: JSON.stringify({ version: 1, elements: original }) });
    } else {
      const target = { kind: 'note', id } as const;
      const { token, handle } = await sharing(db, owner, { action: 'invite', ...target, recipient, revision: 1,
        role: 'edit' });
      await sharing(db, recipient, { action: 'accept', token: token! });
      await sharing(db, owner, { ...target, action: 'approve', recipient, handle: handle! });
    }
    const button = await client(page, db, first ? owner : recipient, first ? 'ru' : 'en');
    await page.setViewportSize({ width: 1180, height: 780 });
    if (!first) await button('Shared with me').click();
    await page.getByText(first ? 'Первый рисунок' : 'Plan', { exact: true }).click();
    await expect(page.locator('canvas.interactive')).toBeVisible();
    return { button, read: () => read(first), original };
  }

  test(`diagram Undo restores the caption and arrow gap in ${targetName}`, async ({ page }) => {
    const { read } = await openDrawing(page, longCaption);
    await checkLayout(page, read, 'nudge', true);
    await checkLayout(page, read, first ? 'move' : 'delete', true);
  });

  test(`diagram deletion and Undo in ${targetName}`, async ({ page }) => {
    const { button, read, original } = await openDrawing(page, [
      ['diamond', 'a', 0, 0, 160, 100, 'A', 16, '#d6f6ec', null, null],
      ['ellipse', 'b', 320, 0, 160, 100, 'B', 16, '#e6f0ff', null, null],
      ['arrow', 'a', 'b', 'Next', 16, null, null],
    ]);
    await expect(page.getByRole('radio', { name: first ? 'Ромб' : 'Diamond', exact: true })).toBeAttached();
    await expect(page.getByRole('radio', { name: first ? 'Линия' : 'Line', exact: true })).toBeAttached();
    await expect(button(first ? 'Вложения' : 'Attachments')).toBeVisible();
    if (first) await expect(button('Доступ')).toBeVisible();
    else await expect(button('Access')).toHaveCount(0);
    const canvas = page.locator('canvas.interactive');
    const box = (await canvas.boundingBox())!;
    const position = { x: box.width / 2 - 185, y: box.height / 2 };
    if (first) await page.locator('label').filter({ has: page.getByRole('radio', { name: 'Ластик' }) }).click();
    await canvas.click({ position });
    if (!first) await page.keyboard.press('Delete');
    await expect.poll(read).toMatchObject([{ id: original[2].id }, { id: original[3].id }]);
    await button(first ? 'Шаг назад' : 'Undo').click();
    await expect.poll(read).toMatchObject([
      { id: original[0].id }, { containerId: original[0].id }, { id: original[2].id }, { containerId: original[2].id },
      { startBinding: { elementId: original[0].id }, endBinding: { elementId: original[2].id } },
      { containerId: original[4].id, text: 'Next' },
    ]);
  });
}

test('read-only drawing and files stay read-only and Refresh sees owner changes', async ({ page }) => {
  const db = database();
  const target = { kind: 'first', id: 'drawing' } as const;
  await note(db, owner, { action: 'save', id: target.id, revision: 0, content });
  const { token, handle } = await sharing(db, owner, { action: 'invite', ...target, recipient, revision: 1,
    role: 'view' });
  await sharing(db, recipient, { action: 'accept', token: token! });
  await sharing(db, owner, { ...target, action: 'approve', recipient, handle: handle! });
  const button = await client(page, db, recipient, 'en');
  await button('Shared with me').click();
  await page.getByText('First drawing', { exact: true }).click();
  await expect(page.getByLabel('Title', { exact: true })).not.toBeEditable();
  await button('Attachments').click();
  await expect(page.getByText('No attachments yet')).toBeVisible();
  await expect(button('+ Add file')).toHaveCount(0);
  await button('Close').click();
  await note(db, owner, { action: 'updateFirst', id: target.id, revision: 1, content, title: 'Orchard' });
  await button('Refresh').click();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Orchard');
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  await sharing(db, owner, { ...target, action: 'revoke', recipient, handle: handle! });
  await button('Refresh').click();
  await expect(page.getByRole('alert')).toContainText('unavailable');
  await expect(page.getByLabel('Title', { exact: true })).toHaveCount(0);
  await expect(page.getByText('My Telegram ID')).toBeVisible();
});

test('shared task edits stay separate from linked notes, board and personal scheduling', async ({ page }) => {
  const db = database();
  const id = crypto.randomUUID();
  await tasks(db, owner, { action: 'create', title: 'Plant seeds', id });
  const mine = await client(page, db, owner, 'en');
  await mine('Tasks').click();
  await page.getByText('Plant seeds').click();
  await mine('Access').click();
  await page.getByLabel('Recipient Telegram ID').fill(String(recipient));
  await page.getByLabel('Permission').selectOption('edit');
  await mine('Create invitation').click();
  await expect(page.getByText(/Awaiting consent/)).toBeVisible();
  const link = await page.getByLabel(/Single-use link/).inputValue();
  const token = new URL(link).searchParams.get('startapp')!.slice(6);
  await sharing(db, recipient, { action: 'accept', token });
  await mine('Refresh').click();
  page.once('dialog', dialog => dialog.accept());
  await mine('Approve access').click();
  await expect(page.getByText('Access granted')).toBeVisible();
  const guest = await page.context().newPage();
  const theirs = await client(guest, db, recipient, 'en');
  await theirs('Shared with me').click();
  await guest.getByText('Plant seeds').click();
  await expect(theirs('Access')).toHaveCount(0);
  await expect(theirs('Delete task')).toHaveCount(0);
  await expect(theirs('Link note')).toHaveCount(0);
  await theirs('Edit').click();
  await expect(guest.getByLabel('Section', { exact: true })).toHaveCount(0);
  await expect(guest.getByText('Remind me in Telegram')).toHaveCount(0);
  const title = guest.getByLabel('Task title');
  await title.fill('Water plants');
  await theirs('Save').click();
  await expect(guest.getByRole('heading', { name: 'Water plants' })).toBeVisible();
  await guest.screenshot({ path: 'test-results/share-task.png' });
  expect(await guest.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
});

async function sharedTask(db: Database) {
  const id = crypto.randomUUID();
  await tasks(db, owner, { action: 'create', title: 'Plant seeds', description: 'Private detail', id });
  const target = { kind: 'task', id } as const;
  const { token, handle } = await sharing(db, owner, { action: 'invite', ...target, recipient, revision: 1,
    role: 'edit' });
  await sharing(db, recipient, { action: 'accept', token: token! });
  await sharing(db, owner, { ...target, action: 'approve', recipient, handle: handle! });
  return target;
}

for (const retry of ['unchanged', 'changed', 'after refresh']) {
  test('lost conflict copy response, retry ' + retry, async ({ page }) => {
    const db = database();
    const { id } = await sharedTask(db);
    const button = await client(page, db, recipient, 'en', '', true);
    await button('Shared with me').click();
    await page.getByText('Plant seeds').click();
    const title = page.getByLabel('Task title');
    async function conflict(draft: string, other: string) {
      await button('Edit').click();
      await title.fill(draft);
      const card = await tasks(db, owner, { action: 'read', id }) as Card;
      await tasks(db, owner, { action: 'edit', id, operation: crypto.randomUUID(), revision: card.revision,
        fields: { ...card, title: other } });
      await button('Save').click();
      await expect(page.getByRole('alert')).toContainText('Your draft');
      await expect(title).toHaveValue(draft);
    }

    await conflict('Draft A', 'Owner A');
    page.once('dialog', dialog => dialog.accept());
    await button('Create a copy in Inbox').click();
    await expect(page.getByRole('alert')).toContainText('No response');
    await expect(title).toHaveValue('Draft A');
    if (retry === 'after refresh') {
      page.once('dialog', dialog => dialog.accept());
      await button('Refresh').click();
      await expect(page.getByRole('heading', { name: 'Owner A' })).toBeVisible();
      await conflict('Draft B', 'Owner B');
    } else if (retry === 'changed') await title.fill('Draft B');
    page.once('dialog', dialog => dialog.accept());
    await button('Create a copy in Inbox').click();
    await expect(page.getByRole('status')).toHaveText('Copy saved to your Inbox.');
    const copies = (await tasks(db, recipient, { action: 'board' }) as Board).tasks;
    expect(copies.map(c => c.title)).toEqual(retry === 'unchanged' ? ['Draft A'] : ['Draft B', 'Draft A']);
    expect(await tasks(db, owner, { action: 'read', id })).toMatchObject({
      title: retry === 'after refresh' ? 'Owner B' : 'Owner A',
    });
  });
}

test('shared editor can add and clear evidence while the task stays in Inbox', async ({ page }) => {
  const db = database();
  const { id } = await sharedTask(db);
  const button = await client(page, db, recipient, 'en');
  await button('Shared with me').click();
  await page.getByText('Plant seeds').click();
  const field = page.getByLabel('Evidence of completion');
  for (const proof of ['First results', '']) {
    await button('Edit').click();
    await expect(field).toBeEditable();
    await field.fill(proof);
    await expect(field).toBeEditable();
    await button('Save').click();
    await expect(button('Edit')).toBeVisible();
    expect(await tasks(db, owner, { action: 'read', id })).toMatchObject({ proof, status: 'inbox' });
  }
});

test('unsaved owner edits prevent invitations and approvals but allow revocation', async ({ page }) => {
  const db = database();
  const target = await sharedTask(db);
  const { token } = await sharing(db, owner, { action: 'invite', ...target, recipient: 93, revision: 1,
    role: 'view' });
  await sharing(db, 93, { action: 'accept', token: token! });
  const button = await client(page, db, owner, 'en');
  await button('Tasks').click();
  await page.getByText('Plant seeds').click();
  await button('Edit').click();
  const description = page.getByLabel('Description · Markdown');
  await description.fill('');
  await button('Access').click();
  const panel = page.getByRole('dialog', { name: 'Access' });
  await expect(button('Approve access')).toBeDisabled();
  await expect(button('Create invitation')).toBeDisabled();
  await expect(panel.getByLabel('Recipient Telegram ID')).toBeDisabled();
  await expect(panel.getByText('Save your task changes first.')).toBeVisible();
  await button('Revoke').click();
  await expect(button('Revoke')).toHaveCount(0);
  expect((await sharing(db, owner, { action: 'manage', ...target })).grants)
    .toMatchObject([{ recipient: 93, state: 'accepted' }]);
  await panel.getByRole('button', { name: 'Close' }).click();
  await description.fill('Private detail');
  await button('Access').click();
  await page.getByLabel('Recipient Telegram ID').fill('94');
  await expect(button('Approve access')).toBeEnabled();
  await expect(button('Create invitation')).toBeEnabled();
  // A late input event can change the underlying draft even with the modal already open.
  await description.evaluate(el => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(button('Approve access')).toBeDisabled();
  await expect(button('Create invitation')).toBeDisabled();
  await panel.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit());
  await button('Cancel invitation').click();
  await expect(button('Cancel invitation')).toHaveCount(0);
  expect((await sharing(db, owner, { action: 'manage', ...target })).grants).toEqual([]);
});