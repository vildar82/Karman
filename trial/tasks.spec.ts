import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { note } from './backend/lib/note.js';
import type { Request } from './backend/lib/note.js';
import { tasks } from './backend/lib/tasks.js';
import type { Board, Section, TaskRequest } from './backend/lib/taskModel.js';
import { database, uploadCache } from './testDatabase.js';
import { attachments, type FileRequest } from './backend/lib/attachments.js';
import { taskButton } from './backend/lib/reminders.js';
import { backups, dailyBackup } from './backend/lib/backups.js';
import type { BackupRequest } from './backend/lib/archive.js';

// The optional public smoke test fetches static assets only. Every call uses the in-memory fixture.
const home = process.env.KARMAN_PUBLIC_ASSETS === '1' ? 'https://app9116516595.tgcloud.ai/' : '/';

async function setup(page: Page, language: 'ru' | 'en' = 'ru') {
  const db = database();
  const content = '{"version":1,"elements":[]}';
  for (let revision = 0; revision < 6; revision++) {
    await note(db, 1, { action: 'save', id: 'drawing', revision, content });
  }
  await note(db, 1, { action: 'put', revision: 0, id: 'drawing', title: 'Смета', content });
  await note(db, 2, { action: 'put', revision: 0, id: 'other', title: 'Чужая запись', content });
  const remote = { dropResponse: false, failRead: false, writes: 0, owner: 1, deliveries: [] as number[] };
  const cache = uploadCache();
  type Input = TaskRequest | Request | BackupRequest | FileRequest;
  await page.exposeFunction('invoke', async (name: string, input: Input) => {
    if (name === 'attachments') return attachments(db, cache, async owner => {
      remote.deliveries.push(owner);
    }, remote.owner, input as FileRequest);
    if (name === 'backups') return backups(db, remote.owner, input as BackupRequest);
    if (name === 'note') return note(db, remote.owner, input as Request);
    if (name !== 'tasks') throw Error('Unknown endpoint');
    if (input.action === 'read' && remote.failRead) { remote.failRead = false; throw Error('Read failed'); }
    const result = await tasks(db, remote.owner, input as TaskRequest);
    if (input.action !== 'board' && input.action !== 'read') {
      remote.writes++;
      if (remote.dropResponse) { remote.dropResponse = false; throw Error('Response lost'); }
    }
    return result;
  });
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname === 'telegram.org' && url.pathname === '/js/telegram-web-app.js') {
      return route.fulfill({ contentType: 'application/javascript', body: `
        window.Telegram = { WebApp: {
          ready() {}, expand() {}, colorScheme: 'dark',
          initDataUnsafe: { start_param: sessionStorage.getItem('launch'),
            user: { language_code: '${language}', id: 2 } },
          enableClosingConfirmation() { window.guarded = true; },
          disableClosingConfirmation() { window.guarded = false; },
          onEvent(event, callback) { window.light = () => { this.colorScheme = 'light'; callback(); }; },
          Serverless: { call(name, input, done) {
            window.invoke(name, input).then(value => done(null, value), () => done(Error('No response')));
          } },
        }};
      ` });
    }
    if (request.method() !== 'GET' || url.pathname.startsWith('/api/')) return route.abort();
    return route.continue();
  });
  await page.goto(home);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog', { name: 'Задачи' });
  const title = page.getByLabel('Название задачи');
  const board = () => tasks(db, remote.owner, { action: 'board' }) as Promise<Board>;
  return { db, remote, button, dialog, title, board };
}

test('mobile task previews, downloads and removes a photo and explicitly sends only to self', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const { button, db, remote, board } = await setup(page, 'en');
  const id = crypto.randomUUID();
  await tasks(db, 1, { action: 'create', id, title: 'Garden' });
  await button('Tasks').click();
  await page.getByText('Garden').click();
  await button('Attachments').click();
  const files = page.getByRole('dialog', { name: 'Attachments' });
  const photo = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#728b4d';
    ctx.fillRect(0, 0, 140, 80);
    return canvas.toDataURL().split(',')[1];
  });
  const buffer = Buffer.from(photo, 'base64');
  const wait = page.waitForEvent('filechooser');
  await button('+ Add file').click();
  await (await wait).setFiles({ name: 'Garden.png', mimeType: 'image/png', buffer });
  const row = files.locator('.file-row');
  await expect(row).toContainText('Garden.png');
  await expect(row.locator('img')).toHaveJSProperty('naturalWidth', 300);
  expect(await files.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await row.click();
  await expect(files.locator('img')).toHaveJSProperty('naturalWidth', 300);
  const pending = page.waitForEvent('download');
  await button('Download').click();
  const saved = await pending;
  expect(saved.suggestedFilename()).toBe('Garden.png');
  const stream = await saved.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  expect(Buffer.concat(chunks)).toEqual(buffer);
  const send = button('Send to myself in Telegram');
  await send.click();
  await expect(files.getByText(/private chat/)).toBeVisible();
  expect(remote.deliveries).toEqual([]);
  await send.click();
  await expect(files.getByRole('status')).toContainText('sent');
  expect(remote.deliveries).toEqual([1]);
  await button('Remove').click();
  await button('Remove').click();
  await expect(files.getByText('No attachments yet')).toBeVisible();
  await files.getByRole('button', { name: 'Close' }).click();
  await button('Edit').click();
  await page.getByLabel('Task title').fill('Revised');
  await button('Save').click();
  await expect(page.locator('.task-reading h1')).toHaveText('Revised');
  expect((await board()).tasks[0].revision).toBe(4);
});

test('first drawing keeps a safe text attachment across edits and a same-ID note is isolated', async ({ page }) => {
  const { button, remote } = await setup(page);
  await page.evaluate('window.light()');
  await button('Первый рисунок').click();
  await button('Вложения').click();
  const files = page.getByRole('dialog', { name: 'Вложения' });
  const picker = files.locator('input[type=file]');
  const buffer = Buffer.from('<img src="https://example.invalid/" onerror="alert(1)">');
  await picker.setInputFiles({ name: 'fake.png', mimeType: 'image/png', buffer });
  await expect(files.getByRole('alert')).toContainText('Проверьте формат');
  await picker.setInputFiles({ name: 'лист.txt', mimeType: 'text/plain', buffer });
  await files.locator('.file-row').click();
  await expect(files.locator('pre')).toHaveText(buffer.toString());
  await expect(files.locator('img')).toHaveCount(0);
  await files.getByRole('button', { name: 'Закрыть' }).click();
  await page.getByLabel('Название', { exact: true }).fill('Мой рисунок');
  await expect(page.locator('.editor-header [role=status]')).toHaveText('Сохранено');
  await page.reload();
  await button('Смета').click();
  await button('Вложения').click();
  await expect(files.getByText('Вложений пока нет')).toBeVisible();
  await page.reload();
  await button('Мой рисунок').click();
  await button('Вложения').click();
  await expect(files.locator('.file-row')).toContainText('лист.txt');
  expect(remote.deliveries).toEqual([]);
});

test('compresses large photos and keeps a PDF out of active document viewers', async ({ page }) => {
  const { button, db, remote } = await setup(page, 'en');
  await button('Смета').click();
  await button('Attachments').click();
  const files = page.getByRole('dialog', { name: 'Attachments' });
  const picker = files.locator('input[type=file]');
  const photo = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 4000;
    canvas.height = 3000;
    const ctx = canvas.getContext('2d')!;
    const image = ctx.createImageData(canvas.width, canvas.height);
    for (let i = 0; i < image.data.length; i += 65536) {
      crypto.getRandomValues(image.data.subarray(i, i + 65536));
    }
    ctx.putImageData(image, 0, 0);
    return canvas.toDataURL('image/jpeg', .66).split(',')[1];
  });
  const buffer = Buffer.from(photo, 'base64');
  expect(buffer.length).toBeGreaterThan(1024 * 1024);
  await picker.setInputFiles({ name: 'Large.jpeg', mimeType: 'image/jpeg', buffer });
  await button('Resize as JPG and add').click();
  await expect(files.locator('.file-row')).toContainText('Large.jpg');
  const image = files.locator('img');
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThanOrEqual(960);
  expect(await image.evaluate((img: HTMLImageElement) => img.naturalWidth / img.naturalHeight)).toBeCloseTo(4 / 3);
  const size = await db.get("SELECT json_extract(files,'$[0].size') AS n FROM notes WHERE owner=1", {}) as
    { n: number };
  expect(size.n).toBeLessThanOrEqual(720 * 1024);
  const pdf = Buffer.from('%PDF-1.7\n%%EOF');
  await picker.setInputFiles({ name: 'Report.pdf', mimeType: 'application/pdf', buffer: pdf });
  await files.getByText('Report.pdf').click();
  await expect(files.getByText(/To open the PDF/)).toBeVisible();
  await expect(files.locator('iframe, embed, object, a')).toHaveCount(0);
  expect(remote.deliveries).toEqual([]);
  await page.reload();
  await dailyBackup(db);
  await button('Backups').click();
  const backups = page.getByRole('dialog', { name: 'Backups' });
  await backups.getByRole('button', { name: /Daily/ }).click();
  await expect(backups.getByText('Attachments · 2')).toBeVisible();
  const download = page.waitForEvent('download');
  await button('Download JSON').click();
  const path = await (await download).path();
  await button('← All snapshots').click();
  await backups.locator('input[type=file]').setInputFiles(path);
  await button('Restore copies').click();
  await button('Confirm restore').click();
  await expect(backups.getByRole('status')).toHaveText('Copies restored');
  const names = await db.all("SELECT files FROM notes WHERE owner=1 AND files IS NOT NULL", {});
  expect(names).toHaveLength(2);
  expect(names[0]).toEqual(names[1]);
});

test('a task button opens the exact card on mobile and handles a missing target', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  const { db } = await setup(page, 'en');
  const id = crypto.randomUUID();
  await tasks(db, 1, { action: 'create', id, title: 'Garden', description: '- **Oak**' });
  await tasks(db, 1, { action: 'create', id: crypto.randomUUID(), title: 'Another' });
  const link = new URL(taskButton(id, false).url);
  await page.goto(home + '?tgWebAppStartParam=' + link.searchParams.get('startapp'));
  const dialog = page.getByRole('dialog', { name: 'Tasks' });
  await expect(dialog.locator('h1')).toHaveText('Garden');
  await expect(dialog.locator('.task-markdown strong')).toHaveText('Oak');
  await page.evaluate('window.light()');
  await expect(dialog).toHaveCSS('color', 'rgb(43, 45, 66)');
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.goto(home + '?tgWebAppStartParam=task_' + crypto.randomUUID());
  await expect(dialog.getByRole('alert')).toContainText('no longer available');
  await expect(dialog.locator('.task-reading')).toHaveCount(0);
});

test('board moves check revisions and the global limit even with a project filter', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  const { button, db, remote, board } = await setup(page, 'en');
  const id = crypto.randomUUID();
  for (const title of ['Oak', 'Pine', 'Birch']) {
    await tasks(db, 1, { action: 'create', id: title === 'Oak' ? id : crypto.randomUUID(), title,
      project: title === 'Oak' ? 'Garden' : 'Park', description: 'Check **size**' });
  }
  await button('Tasks').click();
  await button('Board').click();
  const doing = page.getByRole('region', { name: 'In progress', exact: true });
  await page.getByText('Birch', { exact: true }).dragTo(doing);
  await expect(doing).toContainText('Birch');
  await page.getByRole('combobox', { name: 'Move · #2' }).selectOption('doing');
  await expect(doing).toContainText('Pine');
  await button('Filters').click();
  await button('Garden').click();
  await expect(doing).toContainText('No tasks');
  await expect(page.getByText('In progress · 2/2')).toBeVisible();
  const move = page.getByRole('combobox', { name: 'Move · #1' });
  await expect(move.locator('option[value=doing]')).toBeDisabled();
  await page.getByText('Oak', { exact: true }).dragTo(doing);
  await expect(page.getByRole('alert')).toContainText('Two tasks');
  await tasks(db, 1, { action: 'edit', id, revision: 1, operation: crypto.randomUUID(), fields: {
    title: 'Oak updated', project: 'Garden', description: 'New', status: 'next', proof: '', milestones: [],
  } });
  await move.selectOption('waiting');
  await expect(page.getByRole('alert')).toContainText('Refresh the board');
  expect(remote.writes).toBe(2);
  await button('Refresh').click();
  await expect(page.getByText('Oak updated', { exact: true })).toBeVisible();
  expect((await board()).tasks.find(task => task.id === id)?.status).toBe('next');
});

test('a move keeps unassigned tags neutral and retries the same revision after a lost reply', async ({ page }) => {
  const { button, db, remote, dialog, board } = await setup(page);
  await tasks(db, 1, { action: 'create', id: crypto.randomUUID(), title: 'Записать идею' });
  await button('Задачи').click();
  await button('Доска').click();
  const marker = () => dialog.locator('.board-meta .project')
    .evaluate(el => getComputedStyle(el, '::before').backgroundColor);
  const color = await marker();
  remote.dropResponse = true;
  await dialog.getByRole('combobox').selectOption('waiting');
  await expect(dialog.getByRole('alert')).toContainText('Нет ответа');
  await expect(button('Обновить')).toBeDisabled();
  await expect(button('Список')).toBeDisabled();
  await button('Повторить').click();
  await expect(dialog.getByRole('region', { name: 'Ждёт' })).toContainText('Записать идею');
  expect(await marker()).toBe(color);
  expect((await board()).tasks).toMatchObject([{ revision: 2, status: 'waiting' }]);
});

test('board requires evidence and keeps one successor after a lost response', async ({ page }) => {
  const { button, db, remote, board, dialog } = await setup(page);
  const id = crypto.randomUUID();
  const dueAt = Math.ceil(Date.now() / 60000) * 60000 + 3600000;
  await tasks(db, 1, { action: 'create', id, title: 'Полить растения', dueAt,
    repeat: { unit: 'day', interval: 1, zone: 'UTC' }, reminder: { at: dueAt, language: 'ru' } });
  await button('Задачи').click();
  await button('Доска').press('Enter');
  const move = page.getByRole('combobox', { name: 'Переместить · #1' });
  await move.focus();
  await move.press('ArrowDown');
  await expect(dialog.getByRole('region', { name: 'Следующее' })).toContainText('Ежедневно');
  await expect(dialog.locator('.board-open')).toBeFocused();
  await move.selectOption('archive');
  await expect(button('Сохранить')).toBeDisabled();
  const proof = page.getByLabel('Подтверждение результата');
  await proof.fill('Готово');
  await button('К задачам').click();
  await expect(dialog.getByRole('alert')).toContainText('Отменить несохранённые');
  await button('Отмена').click();
  await expect(proof).toHaveValue('Готово');
  expect(remote.writes).toBe(1);
  remote.dropResponse = true;
  await button('Сохранить').click();
  await button('Повторить').click();
  await expect(dialog.getByText('Готово', { exact: true })).toBeVisible();
  await button('К задачам').click();
  await expect(dialog.locator('.board-card')).toHaveCount(2);
  const list = (await board()).tasks;
  expect(list.find(t => t.id === id)?.status).toBe('archive');
  const next = list.find(t => t.id !== id)!;
  expect(await tasks(db, 1, { action: 'read', id: next.id })).toMatchObject({
    status: 'inbox', reminder: { at: dueAt + 86400000 },
  });
});

test.describe('touch board', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 }, timezoneId: 'UTC' });

  test('swipes columns, scrolls a long lane, returns to the card and follows a bot link once', async ({ page }) => {
    const { button, db, remote, dialog } = await setup(page);
    const now = Math.floor(Date.now() / 60000) * 60000;
    const titles: Record<Section, [string, string, number?][]> = {
      inbox: [
        ['Сверить смету на освещение террасы и согласовать сроки доставки с подрядчиком', 'Дом'],
        ['Подобрать светильники для террасы', 'Дом'], ['Обсудить план съёмки', 'Студия', 38],
        ['Выбрать цвет стены', 'Дом', -1],
      ],
      next: [['Проверить макет на телефоне', 'Студия'], ['Подготовить интервью', 'Журнал'],
        ['Собрать новый выпуск', 'Журнал', 4]],
      doing: [['Собрать прототип навигации', 'Студия'], ['Заказать образцы плитки', 'Дом']],
      waiting: [['Уточнить размеры проёма', 'Дом'], ['Получить отзыв редактора', 'Журнал'],
        ['Проверить смету', 'Студия', 60]],
      backlog: [['Спланировать поездку к озеру', 'Поездки'], ['Записаться на курс', 'Студия'],
        ['Обновить подборку маршрутов', 'Поездки']],
      archive: [['Напечатать фотографии', 'Поездки'], ['Проверить ссылки', 'Журнал'], ['Обновить палитру', 'Студия']],
    };
    let target = '';
    async function seed(status: Section, title: string, project: string, hours?: number) {
      const id = crypto.randomUUID();
      const schedule = {
        dueAt: hours ? now + hours * 3600000 : undefined,
        repeat: hours === 4 ? { unit: 'week' as const, interval: 1, zone: 'UTC' } : undefined,
      };
      await tasks(db, 1, { action: 'create', id, title, project, ...schedule });
      if (status !== 'inbox') await tasks(db, 1, { action: 'edit', id, revision: 1, operation: crypto.randomUUID(),
        fields: { title, project, description: '', status, proof: status === 'archive' ? 'Готово' : '',
          milestones: [], ...schedule } });
      return id;
    }
    for (let i = 0; i < 44; i++) {
      target = await seed('next', 'Проверить раздел ' + i, 'Журнал');
      await seed('inbox', 'Образец ' + i, 'Дом');
    }
    await seed('inbox', 'ОченьДлинноеНазвание'.repeat(9), 'ДлинныйПроект'.repeat(7));
    for (const section of Object.keys(titles) as Section[]) {
      for (const [title, project, hours] of titles[section]) await seed(section, title, project, hours);
    }
    await button('Задачи').click();
    await button('Доска').tap();
    const track = dialog.locator('.task-board');
    await expect(track.locator('.board-card')).toHaveCount(107);
    const output = process.env.KARMAN_BOARD_PNG;
    for (const theme of ['dark', 'light']) {
      if (theme === 'light') await page.evaluate('window.light()');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const width of [320, 390, 1500]) {
        await page.setViewportSize({ width, height: width === 320 ? 660 : 880 });
        await expect(dialog.locator('.board-column')).toHaveCount(6);
        expect(await dialog.locator('.task-body, .task-bar, .board-lane, .board-tools')
          .evaluateAll(items => items.every(el => el.scrollWidth <= el.clientWidth))).toBe(true);
        if (output) await page.screenshot({ path: output + '/board-' + width + '-' + theme + '.png' });
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const client = await page.context().newCDPSession(page);
    async function swipe(dx: number, dy: number) {
      for (let step = 0; step <= 10; step++) {
        await client.send('Input.dispatchTouchEvent', { type: step ? 'touchMove' : 'touchStart',
          touchPoints: [{ x: 300 + dx * step / 10, y: 610 + dy * step / 10 }] });
        await page.evaluate(() => new Promise(requestAnimationFrame));
      }
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    const lane = dialog.locator('[data-lane=next]');
    const startX = await track.locator('.board-lane').first().evaluate(el => el.getBoundingClientRect().left);
    await swipe(-240, 3);
    await expect.poll(() => lane.evaluate(el => el.getBoundingClientRect().left)).toBeCloseTo(startX, 0);
    if (output) await page.screenshot({ path: output + '/after-swipe.png' });
    await swipe(-3, -270);
    await expect.poll(() => lane.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
    await lane.evaluate(el => { el.scrollTop = 980; });
    const card = lane.getByRole('button').nth(10);
    await card.scrollIntoViewIfNeeded();
    const top = await lane.evaluate(el => el.scrollTop);
    expect(top).toBeGreaterThan(0);
    await card.tap();
    await button('К задачам').tap();
    await expect(card).toBeFocused();
    await expect(card).toBeInViewport();
    expect(await lane.evaluate(el => el.scrollTop)).toBeCloseTo(top, 0);
    const start = new URL(taskButton(target, true).url).searchParams.get('startapp')!;
    await page.evaluate(value => sessionStorage.setItem('launch', value), start);
    await page.reload();
    await expect(dialog.locator('h1')).toHaveText('Проверить раздел 43');
    await button('К задачам').tap();
    await expect(button('Доска')).toHaveAttribute('aria-pressed', 'true');
    await expect(lane.getByText('Проверить раздел 43')).toBeInViewport();
    await button('Обновить').tap();
    await expect(lane).toBeVisible();
    expect(remote.writes).toBe(0);
    await button('Фильтры').tap();
    await button('Следующее').tap();
    await button('Журнал').tap();
    await dialog.getByRole('searchbox').fill('выпуск');
    await expect(track.locator('.board-open')).toHaveCount(1);
    await expect(track.locator('.board-open')).toContainText('Еженедельно');
    if (output) await page.screenshot({ path: output + '/filters.png' });
    await button('Список').tap();
    await expect(dialog.locator('.task-row')).toHaveCount(1);
    await button('Доска').tap();
    await expect(track.locator('.board-open')).toHaveCount(1);
    await track.getByRole('combobox').selectOption('waiting');
    await expect(track.locator('.board-open')).toHaveCount(0);
    expect((await tasks(db, 1, { action: 'board' }) as Board).tasks[0].status).toBe('waiting');
  });
});

test('refresh retries the linked task after a read failure and consumes the link once', async ({ page }) => {
  const { button, dialog, db, remote } = await setup(page);
  const id = crypto.randomUUID();
  await tasks(db, 1, { action: 'create', id, title: 'Сверить размеры' });
  remote.failRead = true;
  const start = new URL(taskButton(id, true).url).searchParams.get('startapp');
  await page.goto(home + '?tgWebAppStartParam=' + start);
  await expect(dialog.getByRole('alert')).toContainText('Не удалось загрузить');
  await dialog.locator('.task-bar').getByRole('button', { name: 'Обновить' }).click();
  await expect(dialog.locator('h1')).toHaveText('Сверить размеры');
  await button('К задачам').click();
  await button('Обновить').click();
  await expect(dialog.locator('.task-row')).toContainText('Сверить размеры');
  expect(remote.writes).toBe(0);
});

test('editing existing text preserves unseen reminder fields even with the previous Mini App', async ({ page }) => {
  const { button, dialog, db } = await setup(page);
  const id = crypto.randomUUID();
  const dueAt = Math.ceil(Date.now() / 60000) * 60000 + 3600000;
  const reminder = { at: dueAt, language: 'ru' as const };
  await tasks(db, 1, { action: 'create', id, title: 'Original', dueAt, reminder });
  await button('Задачи').click();
  await dialog.getByText('Original').click();
  await button('Изменить').click();
  await dialog.getByLabel('Название задачи').fill('Changed');
  await button('Сохранить').click();
  await expect(dialog.locator('h1')).toHaveText('Changed');
  expect(await tasks(db, 1, { action: 'read', id })).toMatchObject({ title: 'Changed', dueAt, reminder });
});

test.describe('local deadlines', () => {
  test.use({ timezoneId: 'America/New_York', viewport: { width: 320, height: 740 } });

  test('a series survives a lost response and opens the next linked card on a narrow phone', async ({ page }) => {
    const { button, title, dialog, board, remote } = await setup(page);
    await button('Первый рисунок').click();
    await button('Задачи').click();
    await button('Создать задачу').click();
    await title.fill('Полив');
    await page.getByLabel(/Срок ·/).fill('2032-01-05T09:00');
    await page.getByRole('combobox', { name: 'Повтор' }).selectOption('week');
    await page.getByLabel('Интервал').fill('2');
    await button('пн').click();
    await button('ср').click();
    await expect(dialog.getByText(/Вложения останутся/)).toBeVisible();
    await button('Задать следующий срок').click();
    await page.getByLabel(/Следующий срок ·/).fill('2032-01-12T09:30');
    await expect(page.getByLabel(/Следующий срок ·/)).toHaveValue('2032-01-12T09:30');
    expect(await dialog.locator('.task-body').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: 'test-results/repeat-mobile.png' });
    await button('Создать').click();
    await expect(dialog.locator('.task-deadline')).toContainText('2 недели');
    await button('Изменить').click();
    await page.getByLabel('Раздел').selectOption('archive');
    await page.getByLabel('Подтверждение результата').fill('Готово');
    remote.dropResponse = true;
    await button('Сохранить').click();
    await button('Повторить').click();
    await button('Следующая задача · #2').click();
    await expect(dialog.getByRole('heading', { name: '#2' })).toBeVisible();
    await expect(dialog.locator('.task-deadline')).toContainText('09:30');
    const pair = (await board()).tasks;
    expect(pair).toHaveLength(2);
    expect(pair.find(t => t.status === 'inbox')).toMatchObject({ dueAt: Date.UTC(2032, 0, 12, 14, 30),
      repeat: { zone: 'America/New_York', interval: 2, weekdays: [1, 3] }, links: [{ key: 'first:drawing' }] });
    await button('К задачам').click();
    await expect(dialog.locator('.task-row')).toHaveCount(2);
    await dialog.locator('.task-row').filter({ hasText: '#2' }).click();
    await button('Изменить').click();
    await page.getByRole('combobox', { name: 'Повтор' }).selectOption('');
    await button('Сохранить').click();
    await expect(dialog.locator('h1')).toBeVisible();
    expect((await board()).tasks.find(t => t.number === 2)?.repeat).toBeUndefined();
    await dialog.locator('.task-link button').first().click();
    await expect(dialog).not.toBeVisible();
  });

  test('shows an English monthly rule, rejects a bad interval and clears it with the due date', async ({ page }) => {
    const { button, board } = await setup(page, 'en');
    await page.evaluate('window.light()');
    await button('Tasks').click();
    await button('+ Task').click();
    await page.getByLabel('Task title').fill('Review');
    await page.getByLabel(/Due ·/).fill('2032-01-31T09:00');
    await page.getByRole('combobox', { name: 'Repeat' }).selectOption('month');
    await page.getByLabel('Interval').fill('0');
    await expect(button('Create')).toBeDisabled();
    await page.getByLabel('Interval').fill('1');
    await button('Create').click();
    await expect(page.locator('.task-reading')).toContainText('Feb 29');
    await button('Edit').click();
    await page.getByLabel(/Due ·/).fill('');
    await button('Save').click();
    await expect(page.locator('.task-reading')).toBeVisible();
    expect((await board()).tasks[0].repeat).toBeUndefined();
  });

  test('saves only after permission, opens one card from Telegram and removes its reminder', async ({ page }) => {
    const { button, board, title, db, remote, dialog } = await setup(page);
    await page.clock.setFixedTime(new Date('2032-12-31T23:00:00Z'));
    await button('Задачи').click();
    await button('+ Задача').click();
    await title.fill('Переход года');
    const date = page.getByLabel(/Срок ·/);
    const reminder = page.getByLabel('Напомнить в Telegram');
    await expect(reminder).toBeDisabled();
    await date.fill('2033-03-13T02:30');
    await expect(dialog.getByRole('alert')).toContainText('местного времени');
    await date.fill('2033-01-01T00:05');
    await expect(reminder).toHaveValue('');
    await reminder.selectOption('900000');
    await expect(dialog.getByText(/31 дек/)).toBeVisible();
    expect(await dialog.locator('.task-body').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.evaluate('window.Telegram.WebApp.requestWriteAccess = callback => callback(false)');
    await button('Создать').click();
    await expect(dialog.getByRole('alert')).toContainText('Разрешите');
    expect(remote.writes).toBe(0);
    await page.evaluate('window.Telegram.WebApp.requestWriteAccess = callback => callback(true)');
    await button('Создать').click();
    await expect(dialog.locator('.task-deadline')).toContainText('В ближайшие');
    const [task] = (await board()).tasks;
    expect(task.dueAt).toBe(Date.UTC(2033, 0, 1, 5, 5));
    const read = () => tasks(db, 1, { action: 'read', id: task.id });
    expect(await read()).toMatchObject({ reminder: { at: Date.UTC(2033, 0, 1, 4, 50) } });
    await button('К задачам').click();
    await expect(dialog.locator('.task-row time')).toContainText('В ближайшие');
    const link = home + '?tgWebAppStartParam=task_' + task.id;
    await page.goto(link);
    await expect(dialog.locator('h1')).toHaveText('Переход года');
    await page.screenshot({ path: 'test-results/reminder.png' });
    await button('Изменить').click();
    await reminder.selectOption('');
    await button('Сохранить').click();
    await expect(dialog.locator('h1')).toBeVisible();
    expect(await read()).not.toHaveProperty('reminder');
    remote.owner = 2;
    await page.reload();
    await expect(dialog.getByRole('alert')).toContainText('недоступна');
    await expect(dialog.getByText('Переход года')).toHaveCount(0);
  });

  test('uses the earlier fall instant, renders overdue in English and clears a deadline', async ({ page }) => {
    const { button, board } = await setup(page, 'en');
    await page.evaluate('window.light()');
    await button('Tasks').click();
    await button('+ Task').click();
    await page.getByLabel('Task title').fill('Autumn');
    await page.getByLabel(/Due ·/).fill('2024-11-03T01:30');
    await button('Create').click();
    await expect(page.locator('.task-deadline')).toContainText('Overdue');
    expect((await board()).tasks[0].dueAt).toBe(Date.UTC(2024, 10, 3, 5, 30));
    await button('Edit').click();
    await page.getByLabel(/Due ·/).fill('');
    await button('Save').click();
    await expect(page.locator('.task-reading')).toBeVisible();
    await expect(page.locator('.task-deadline')).toHaveCount(0);
  });
});

test('lists daily snapshots in English and light theme', async ({ page }) => {
  const { db, button } = await setup(page, 'en');
  await dailyBackup(db);
  await page.evaluate('window.light()');
  await button('Backups').click();
  const dialog = page.getByRole('dialog', { name: 'Backups' });
  await expect(dialog).toHaveCSS('color', 'rgb(43, 45, 66)');
  await dialog.getByRole('button', { name: /Daily/ }).click();
  await expect(dialog.getByText('First drawing', { exact: true })).toBeVisible();
  await expect(button('Restore copies')).toBeVisible();
});

test('previews, exports, validates and restores copies on a phone without repeating the import', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const { button, board } = await setup(page);
  const dialog = page.getByRole('dialog', { name: 'Резервные копии' });
  await button('Резервные копии').click();
  await button('Создать снимок').click();
  await dialog.getByRole('button', { name: /Вручную/ }).click();
  await expect(dialog.getByText('Смета', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Чужая запись')).toHaveCount(0);
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const downloading = page.waitForEvent('download');
  await button('Скачать JSON').click();
  const path = await (await downloading).path();
  await button('Восстановить копиями').click();
  await button('Отмена').click();
  expect((await board()).notes).toHaveLength(2);
  await button('← К снимкам').click();
  const input = dialog.locator('input[type=file]');
  await input.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
  await expect(dialog.getByRole('alert')).toContainText('проверить');
  await input.setInputFiles(path);
  await button('Восстановить копиями').click();
  await button('Подтвердить восстановление').click();
  await expect(dialog.getByRole('status')).toHaveText('Копии восстановлены');
  await button('← К снимкам').click();
  await dialog.getByRole('button', { name: /Вручную/ }).click();
  await button('Восстановить копиями').click();
  await button('Подтвердить восстановление').click();
  await expect(dialog.getByRole('status')).toHaveText('Снимок уже восстановлен');
  await button('Закрыть').click();
  await expect(page.getByRole('button', { name: 'Смета', exact: true })).toHaveCount(2);
});

test('links the first drawing and a second note on a narrow phone, retries once and navigates both ways',
  async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    const { db, remote, button, dialog, title, board } = await setup(page);
    const before = await note(db, 1, { action: 'load' });
    await button('Первый рисунок').click();
    await button('Задачи').click();
    await button('Создать задачу').click();
    await title.fill('Отменить');
    await button('Отмена').click();
    await button('Отменить правки').click();
    expect(remote.writes).toBe(0);
    await button('Создать задачу').click();
    await title.fill('Согласовать фонари');
    await expect.poll(() => page.evaluate('window.guarded')).toBe(true);
    await page.getByLabel('Описание · Markdown').fill('## План\n\n- [x] Подготовить **схему**');
    await button('Просмотр').click();
    await expect(dialog.locator('.task-markdown strong')).toHaveText('схему');
    await expect.poll(() => page.evaluate('window.guarded')).toBe(true);
    expect(remote.writes).toBe(0);
    await button('Изменить').click();
    remote.dropResponse = true;
    await button('Создать').click();
    await expect(dialog.getByRole('alert')).toContainText('Нет ответа');
    await expect(title).toHaveValue('Согласовать фонари');
    await button('Повторить').click();
    await expect(dialog.getByRole('heading', { name: '#1' })).toBeVisible();
    await expect.poll(() => page.evaluate('window.guarded')).toBe(false);
    expect((await board()).tasks).toHaveLength(1);
    expect(remote.writes).toBe(2);
    await button('Изменить').click();
    await page.getByLabel('Раздел').selectOption('doing');
    await page.getByLabel('Проект').fill('Двор');
    await expect(button('Привязать заметку')).toBeDisabled();
    await button('Сохранить').click();
    await button('Привязать заметку').click();
    await expect(dialog.getByText('Чужая запись')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Смета' }).click();
    await expect(dialog.locator('.task-link')).toHaveCount(2);
    await expect(dialog.locator('.task-bar .task-tag')).toHaveText(['Двор', 'В работе']);
    await expect(dialog).toHaveCSS('color', 'rgb(245, 245, 245)');
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: 'test-results/mobile-linked-task.png' });
    await dialog.getByRole('button', { name: 'Смета', exact: true }).click();
    await expect(page.getByLabel('Название', { exact: true })).toHaveValue('Смета');
    await expect(button('Задачи · 1')).toBeVisible();
    await button('К заметкам').click();
    await button('Задачи').click();
    await button('+ Задача').click();
    await title.fill('Проверить кабели');
    await button('Создать').click();
    await expect(dialog.getByRole('heading', { name: '#2' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click();
    await button('Первый рисунок').click();
    await button('Задачи · 1').click();
    await button('Привязать задачу').click();
    await dialog.getByText('Проверить кабели').click();
    await expect(dialog.locator('.task-row')).toHaveCount(2);
    await expect(dialog.locator('.task-row').filter({ hasText: 'Согласовать фонари' })).toContainText('В работе');
    await page.screenshot({ path: 'test-results/mobile-tasks.png' });
    await page.evaluate('window.light()');
    await expect(dialog).toHaveCSS('color', 'rgb(43, 45, 66)');
    await page.setViewportSize({ width: 320, height: 568 });
    expect(await dialog.locator('.task-body').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: 'test-results/narrow-tasks.png' });
    await dialog.getByText('Согласовать фонари').click();
    await button('Отвязать · Смета').click();
    await expect(dialog.locator('.task-link')).toHaveCount(1);
    await page.reload();
    await expect(button('Смета')).toBeVisible();
    await button('Первый рисунок').click();
    await expect(button('Задачи · 2')).toBeVisible();
    expect(await note(db, 1, { action: 'load' })).toEqual(before);
    await button('К заметкам').click();
    await button('Удалить · Первый рисунок').click();
    await button('Восстановить').click();
    await expect(button('Первый рисунок')).toBeVisible();
    expect((await board()).tasks.every(task => task.links.some(link => link.key === 'first:drawing'))).toBe(true);
    await button('Удалить · Первый рисунок').click();
    await expect(button('Первый рисунок')).toHaveCount(0);
    await page.reload();
    await button('Задачи').click();
    await expect(dialog.locator('.task-row')).toHaveCount(2);
    expect((await board()).tasks.every(task => task.links.length === 0)).toBe(true);
    remote.owner = 2;
    await page.reload();
    await expect(button('Чужая запись')).toBeVisible();
    await button('Задачи').click();
    await expect(dialog.getByText(/Добавьте задачу/)).toBeVisible();
    await expect(dialog.locator('.task-row')).toHaveCount(0);
  });

test('prevents a task from attaching to an unsaved sketch, rejects stale changes and leaves the draft visible',
  async ({ page }) => {
    const { db, button, dialog, title, board } = await setup(page);
    await button('Первый рисунок').click();
    await page.getByLabel('Название', { exact: true }).fill('Двор');
    await expect(button('Задачи')).toBeDisabled();
    await expect(page.locator('.editor-header [role=status]')).toHaveText('Сохранено');
    await button('Задачи').click();
    await button('Создать задачу').click();
    await title.fill('Схема');
    await button('Создать').click();
    await expect(dialog.getByRole('heading', { name: '#1' })).toBeVisible();
    const [first] = (await board()).tasks;
    expect(first.links[0].key).toBe('first:drawing');
    await button('Изменить').click();
    await title.fill('Изменение');
    await tasks(db, 1, { action: 'delete', id: first.id, revision: 1, operation: crypto.randomUUID() });
    await button('Сохранить').click();
    await expect(dialog.getByRole('alert')).toContainText('Задача больше недоступна');
    await expect(title).toHaveValue('Изменение');
    expect((await board()).tasks).toHaveLength(0);
    await button('Создать копию во «Входящих»').click();
    await button('Создать копию во «Входящих»').click();
    await expect(dialog.getByRole('heading', { name: '#2' })).toBeVisible();
    expect((await board()).tasks).toMatchObject([{ title: 'Изменение', links: [] }]);
  });

test('undo targets the latest deletion despite the previous timer and identical note IDs', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const { button } = await setup(page);
  await page.clock.install();
  await button('Удалить · Смета').dblclick();
  await expect(button('Первый рисунок')).toBeVisible();
  await expect(button('Восстановить')).toBeVisible();
  await page.clock.fastForward(3500);
  await button('Удалить · Первый рисунок').click();
  await expect(button('Первый рисунок')).toHaveCount(0);
  await page.clock.fastForward(3000);
  await button('Восстановить').click();
  await expect(button('Первый рисунок')).toBeVisible();
  await expect(button('Смета')).toHaveCount(0);
  await page.reload();
  await expect(button('Первый рисунок')).toBeVisible();
  await expect(button('Восстановить')).toHaveCount(0);
});

test('reports stale deletes and never restores a later deletion of the same note', async ({ page }) => {
  const { db, button } = await setup(page);
  await expect(button('Смета')).toBeVisible();
  const target = { id: 'drawing', legacy: false };
  await note(db, 1, { ...target, action: 'delete', revision: 1 });
  await button('Удалить · Смета').click();
  await expect(page.getByRole('alert')).toContainText('Не удалось удалить');
  await expect(button('Восстановить')).toHaveCount(0);
  await note(db, 1, { ...target, action: 'restore', revision: 2 });
  await page.reload();
  await button('Удалить · Смета').click();
  await expect(button('Восстановить')).toBeVisible();
  await note(db, 1, { ...target, action: 'restore', revision: 4 });
  await note(db, 1, { ...target, action: 'delete', revision: 5 });
  await button('Восстановить').click();
  await expect(page.getByRole('alert')).toContainText('Запись изменилась');
  await page.reload();
  await expect(button('Первый рисунок')).toBeVisible();
  await expect(button('Смета')).toHaveCount(0);
});

test('restores a linked task after a lost acknowledgement without duplicating it', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 680 });
  const { db, remote, button, board, dialog } = await setup(page);
  const id = crypto.randomUUID();
  await tasks(db, 1, { action: 'create', id, title: 'Согласовать освещение',
    source: { key: 'first:drawing', revision: 6 } });
  await tasks(db, 1, { action: 'create', id: crypto.randomUUID(), title: 'Проверить смету', project: 'Двор' });
  await button('Задачи').click();
  await dialog.getByText('Согласовать освещение').click();
  remote.dropResponse = true;
  await button('Удалить задачу').dblclick();
  await expect(dialog.getByRole('alert')).toContainText('Нет ответа');
  await expect(button('Восстановить')).toHaveCount(0);
  expect(remote.writes).toBe(1);
  await button('Повторить').click();
  await expect(dialog.getByText('Задача в корзине')).toBeVisible();
  await page.screenshot({ path: 'test-results/task-undo.png' });
  remote.dropResponse = true;
  await button('Восстановить').dblclick();
  await expect(dialog.getByRole('alert')).toContainText('Нет ответа');
  expect(remote.writes).toBe(3);
  await button('Повторить').click();
  await expect(dialog.locator('.task-row')).toHaveCount(2);
  expect((await board()).tasks.find(task => task.id === id)?.links[0].key).toBe('first:drawing');
});

test('restores a first drawing and a card in both themes on a narrow phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const { db, button, board } = await setup(page);
  const id = crypto.randomUUID();
  await tasks(db, 1, { action: 'create', id, title: 'ДлинноеНазвание'.repeat(10),
    source: { key: 'first:drawing', revision: 6 } });
  await tasks(db, 1, { action: 'delete', id, revision: 1, operation: crypto.randomUUID() });
  await button('Удалить · Первый рисунок').click();
  await expect(page.getByText('Заметка в корзине')).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--tg-safe-area-inset-bottom', '22px');
    document.documentElement.style.setProperty('--tg-content-safe-area-inset-bottom', '10px');
  });
  expect(await page.locator('.trash-notice').evaluate(el => innerHeight - el.getBoundingClientRect().bottom))
    .toBeGreaterThanOrEqual(32);
  await page.screenshot({ path: 'test-results/note-undo.png' });
  await button('Корзина').click();
  const trash = page.locator('.trash-body');
  await expect(trash.locator('time')).toHaveCount(2);
  await expect(trash).not.toContainText('Смета');
  for (const theme of ['dark', 'light']) {
    if (theme === 'light') await page.evaluate('window.light()');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    expect(await trash.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: 'test-results/trash-' + theme + '.png' });
  }
  await trash.locator('li').filter({ hasText: 'Первый рисунок' }).getByRole('button').click();
  await expect(trash.locator('time')).toHaveCount(1);
  expect((await board()).tasks).toEqual([]);
  await button('Восстановить').click();
  await expect(trash).toContainText('Корзина пуста');
  await button('Закрыть').click();
  await expect(button('Первый рисунок')).toBeVisible();
  expect((await board()).tasks[0].links[0].key).toBe('first:drawing');
});

test('reads and edits a full-screen task without writes across theme and viewport changes', async ({ page }) => {
  const { db, remote, button, dialog } = await setup(page);
  const description = [
    '## Вечерний обход', 'Проверить **освещение дорожек** и отметить тёмные участки на [плане](https://example.org).',
    '', '- [x] Сверить расположение опор', '- [ ] Согласовать высоту фонарей', '',
    '| Участок | Светильники |', '| --- | --- |', '| Вход | 2 шт. |', '| Аллея | 6 шт. |',
  ].join('\n');
  await tasks(db, 1, { action: 'create', id: crypto.randomUUID(), title: 'Согласовать освещение двора',
    project: 'Северный сад', description, milestones: ['implemented'], source: { key: 'note:drawing', revision: 1 } });
  await button('Задачи').click();
  await dialog.locator('.task-row').click();
  await page.evaluate(() => {
    const style = document.documentElement.style;
    style.setProperty('--tg-safe-area-inset-top', '24px');
    style.setProperty('--tg-content-safe-area-inset-top', '40px');
    style.setProperty('--tg-safe-area-inset-bottom', '34px');
  });
  for (const [width, height] of [[320, 360], [360, 740], [1440, 960]]) {
    await page.setViewportSize({ width, height });
    if (width > 400) await page.evaluate('window.light()');
    await expect(dialog).toHaveCSS('height', height + 'px');
    await expect(dialog).toHaveCSS('width', width + 'px');
    await expect(dialog.locator('.task-markdown table')).toBeVisible();
    const toggle = dialog.locator('.task-bar').getByRole('button', { name: 'Изменить' });
    await expect(toggle).toBeInViewport({ ratio: 1 });
    expect((await toggle.boundingBox())!.y).toBeGreaterThanOrEqual(64);
    expect(await dialog.locator('.task-bar').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: 'test-results/task-' + width + '-read.png' });
    await button('Изменить').click();
    await expect(dialog.getByLabel('Описание · Markdown')).toHaveValue(description);
    await page.screenshot({ path: 'test-results/task-' + width + '-edit.png' });
    await button('Просмотр').click();
  }
  expect(remote.writes).toBe(0);
});