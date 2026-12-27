import { expect, test, type Page } from '@playwright/test';
import { attachments, type FileRequest } from './backend/lib/attachments.js';
import { note, type Database, type Request } from './backend/lib/note.js';
import { sharing, type ShareRequest } from './backend/lib/sharing.js';
import type { Board, Card, TaskRequest } from './backend/lib/taskModel.js';
import { tasks } from './backend/lib/tasks.js';
import { database, uploadCache } from './testDatabase.js';

const owner = 71;
const recipient = 82;
const content = '{"version":1,"elements":[]}';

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
    if (url.hostname !== '127.0.0.1' || route.request().method() !== 'GET') return route.abort();
    return route.continue();
  });
  await page.goto('/' + launch);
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
  await guest.goto('/' + launch);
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
  const theirs = await client(guest, db, recipient, 'en', '', true);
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
  await theirs('Edit').click();
  await title.fill('New draft');
  const card = await tasks(db, owner, { action: 'read', id }) as Card;
  await tasks(db, owner, { action: 'edit', id, operation: crypto.randomUUID(), revision: card.revision,
    fields: { ...card, title: 'Another session' } });
  await theirs('Save').click();
  await expect(guest.getByRole('alert')).toContainText('Your draft');
  await expect(title).toHaveValue('New draft');
  guest.once('dialog', dialog => dialog.accept());
  await theirs('Create a copy in Inbox').click();
  await expect(guest.getByRole('alert')).toContainText('No response');
  await expect(title).toHaveValue('New draft');
  await title.fill('Revised after timeout');
  guest.once('dialog', dialog => dialog.accept());
  await theirs('Create a copy in Inbox').click();
  await expect(guest.getByRole('status')).toHaveText('Copy saved to your Inbox.');
  expect((await tasks(db, recipient, { action: 'board' }) as Board).tasks)
    .toMatchObject([{ title: 'Revised after timeout' }, { title: 'New draft' }]);
  expect((await tasks(db, owner, { action: 'board' }) as Board).tasks).toMatchObject([{ title: 'Another session' }]);
});