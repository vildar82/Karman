import { expect, test, type Page } from '@playwright/test';

test.use({ locale: 'en-US' });

test('shows the empty notes screen in the browser language', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'My notes', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No notes yet' })).toBeVisible();
  await expect(page.getByText('0 notes', { exact: true })).toBeVisible();
  await expect(page.getByText('Create your first note to save a thought, a drawing, or a diagram.')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

test.describe('Russian browser', () => {
  test.use({ locale: 'ru-RU', viewport: { width: 390, height: 844 } });

  test('shows the Russian empty screen on a phone-sized viewport', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByRole('heading', { name: 'Мои заметки', level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Пока нет заметок' })).toBeVisible();
    await expect(page.getByText('0 заметок', { exact: true })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(hasHorizontalOverflow).toBe(false);
    await page.getByRole('button', { name: 'Создать заметку' }).click();
    await expect(page.getByRole('radio', { name: 'Выделение области', exact: true })).toBeAttached();
  });

  test('keeps the latest draft after repeated failures and retries automatically', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.clock.install();
    await page.goto('/');
    await page.getByRole('button', { name: 'Создать заметку' }).click();
    await pauseInEditor(page);
    await failNoteWrites(page);
    const title = page.getByLabel('Название', { exact: true });
    const status = page.locator('.editor-header').getByRole('status');
    await title.fill('Эскиз');
    await expect(status).toHaveText('Сохраняем…');
    await page.clock.runFor(500);
    await expect(page.getByRole('alert')).toHaveText('Не удалось сохранить');
    await expect(page.getByRole('button', { name: 'Повторить' })).toBeInViewport();
    await expect(page.locator('.excalidraw')).toHaveClass(/theme--dark/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.screenshot({ path: 'test-results/autosave-dark.png' });

    await page.locator('canvas.interactive').dblclick({ position: { x: 120, y: 180 } });
    await page.locator('textarea').fill('Фонтан');
    await page.keyboard.press('Escape');
    await title.fill('Эскиз пар');
    await title.fill('Эскиз парка');
    await page.clock.runFor(500);
    await expect(title).toHaveValue('Эскиз парка');
    await expect(page.getByRole('alert')).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('karman.notes.v1'))).not.toContain('Эскиз');
    await page.evaluate(() => sessionStorage.removeItem('full'));
    await page.clock.fastForward(5000);
    await expect(status).toHaveText('Сохранено');
    await page.reload();
    await page.getByRole('searchbox').fill('Фонтан');
    await expect(page.getByRole('button', { name: 'Эскиз парка', exact: true })).toBeVisible();
  });
});

test('uses an available Telegram language before the browser language', async ({ page }) => {
  await page.addInitScript(() => {
    window.Telegram = { WebApp: { initDataUnsafe: { user: { language_code: 'ru' } } } };
  });

  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'Мои заметки', level: 1 })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  await expect(page).toHaveTitle('Карман');
});

async function writeText(page: Page, text: string) {
  await page.locator('label').filter({ has: page.getByRole('radio', { name: 'Text', exact: true }) }).click();
  await page.locator('canvas.interactive').click({ position: { x: 250, y: 250 } });
  await page.locator('textarea').fill(text);
  await page.keyboard.press('Escape');
}

async function failNoteWrites(page: Page) {
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'karman.notes.v1' && sessionStorage.full) throw new DOMException('Full', 'QuotaExceededError');
      write.call(this, key, value);
    };
    sessionStorage.full = 'yes';
  });
}

async function pauseInEditor(page: Page) {
  await expect(page.locator('canvas.interactive')).toBeVisible();
  await page.clock.pauseAt(new Date(Date.now() + 60_000));
}

test('debounces the latest title and never carries a saved status into another note', async ({ page }) => {
  await page.clock.install();
  await page.goto('/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const title = page.getByLabel('Title', { exact: true });
  const status = page.locator('.editor-header').getByRole('status');
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('karman.notes.v1')!));
  await button('Create note').click();
  await pauseInEditor(page);
  await title.fill('First');
  await page.clock.runFor(300);
  await title.fill('First note');
  await page.clock.runFor(200);
  expect(await stored()).toMatchObject([{ title: 'Untitled note', revision: 0 }]);
  await expect(status).toHaveText('Saving…');
  await page.clock.runFor(300);
  await expect(status).toHaveText('Saved');
  expect(await stored()).toMatchObject([{ title: 'First note', revision: 1 }]);

  await title.fill('Latest');
  await expect(status).toHaveText('Saving…');
  await button('Back to notes').click();
  await button('Create note').click();
  await expect(title).toHaveValue('Untitled note');
  await page.clock.runFor(3000);
  await expect(status).not.toHaveText('Saved');
  expect(await stored()).toMatchObject([{ title: 'Latest', revision: 2 }, { title: 'Untitled note', revision: 0 }]);
  await title.fill('Before reload');
  await page.reload();
  await expect(button('Before reload')).toBeVisible();
});

test('a title reverted during a write still needs its own acknowledgement', async ({ page }) => {
  await page.clock.install();
  await page.goto('/');
  await page.getByRole('button', { name: 'Create note' }).click();
  await pauseInEditor(page);
  const title = page.getByLabel('Title', { exact: true });
  const status = page.locator('.editor-header').getByRole('status');
  await title.evaluate((input: HTMLInputElement) => {
    // Deliver the next edit before the synchronous storage call returns.
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      write.call(this, key, value);
      if (key !== 'karman.notes.v1') return;
      Storage.prototype.setItem = write;
      input.setRangeText('Untitled note', 0, input.value.length);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
  });
  await title.fill('Intermediate');
  await page.clock.runFor(500);
  await expect(title).toHaveValue('Untitled note');
  await expect(status).toHaveText('Saving…');
  await page.clock.runFor(500);
  await expect(status).toHaveText('Saved');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('karman.notes.v1')!)))
    .toMatchObject([{ title: 'Untitled note', revision: 2 }]);
});

test('opening the same note in another tab keeps the revision until an edit', async ({ page, context }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create note' }).click();
  await writeText(page, 'Shared draft');
  const stored = () => page.evaluate(() => localStorage.getItem('karman.notes.v1'));
  await expect.poll(stored).toContain('Shared draft');
  const before = await stored();

  const other = await context.newPage();
  await other.clock.install();
  await other.goto('/');
  await other.getByRole('button', { name: 'Untitled note', exact: true }).click();
  await expect(other.locator('canvas.interactive')).toBeVisible();
  await other.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await other.clock.pauseAt(new Date(Date.now() + 60_000));
  expect(await stored()).toBe(before);
  await expect(other.locator('.editor-header').getByRole('status')).not.toHaveText('Saved');

  await page.getByLabel('Title', { exact: true }).fill('First edit');
  await page.clock.runFor(500);
  await expect.poll(stored).toContain('First edit');
  const latest = await stored();
  const title = other.getByLabel('Title', { exact: true });
  await title.fill('Stale edit');
  await other.clock.runFor(500);
  await expect(other.getByRole('alert')).toHaveText('Note changed or deleted. Autosave paused.');
  await expect(other.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  await other.evaluate(() => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === 'karman.notes.v1') sessionStorage.readAgain = 'yes';
      return read.call(this, key);
    };
  });
  await title.fill('My local draft');
  await other.clock.fastForward(60_000);
  await expect(title).toHaveValue('My local draft');
  await expect(other.getByRole('alert')).toBeVisible();
  expect(await other.evaluate(() => sessionStorage.readAgain)).toBeUndefined();
  expect(await stored()).toBe(latest);
});

test('keeps the canvas and title after a storage failure and retries the draft', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.clock.install();
  await page.goto('/');
  await page.getByRole('button', { name: 'Create note' }).click();
  await pauseInEditor(page);
  await failNoteWrites(page);
  await writeText(page, 'Keep this text');
  await page.getByLabel('Title', { exact: true }).fill('Retry draft');
  await page.clock.runFor(500);
  await expect(page.getByRole('alert')).toHaveText('Could not save the note');
  await expect(page.getByRole('button', { name: 'Back to notes' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Tasks', exact: true })).toBeDisabled();
  await expect(page.locator('.editor-header')).not.toContainText('Saved');
  expect(await page.evaluate(() => localStorage.getItem('karman.notes.v1'))).not.toContain('Keep this text');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.screenshot({ path: 'test-results/autosave-light.png' });

  await page.evaluate(() => sessionStorage.removeItem('full'));
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.editor-header').getByRole('status')).toHaveText('Saved');
  await expect(page.getByRole('button', { name: 'Back to notes' })).toBeEnabled();
  await page.clock.fastForward(5000);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('karman.notes.v1')!)[0].revision)).toBe(1);
  await page.reload();
  await page.getByRole('searchbox').fill('Keep this text');
  await expect(page.getByRole('button', { name: 'Retry draft', exact: true })).toBeVisible();
});

test('creates a note, saves text, and opens it after reloading', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create note' }).click();
  await writeText(page, 'A saved thought');
  await expect.poll(async () => page.evaluate(() => localStorage.getItem('karman.notes.v1'))).toContain('A saved thought');
  const elementId = await page.evaluate(() => JSON.parse(localStorage.getItem('karman.notes.v1')!)[0].document.elements[0].id);
  await page.reload();
  await page.getByRole('searchbox').fill('VED TH');
  await page.getByRole('button', { name: 'Untitled note', exact: true }).click();
  await expect(page.locator('.excalidraw')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();
  await page.locator('canvas.interactive').dblclick({ position: { x: 260, y: 260 } });
  await expect(page.locator('textarea')).toHaveValue('A saved thought');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Back to notes' }).click();
  await page.getByRole('button', { name: 'Untitled note', exact: true }).click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('karman.notes.v1')!)[0].document.elements[0].id)).toBe(elementId);
});

test('restores from the filtered list and keeps expired undo in Trash across reloads', async ({ page }) => {
  await page.goto('/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Create note').click();
  await page.getByLabel('Title', { exact: true }).fill('Кухня');
  await button('Back to notes').click();
  const search = page.getByRole('searchbox');
  await search.fill('двор');
  await expect(page.getByText('No results')).toBeVisible();
  await search.fill('УХН');
  await button('Кухня').click();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Кухня');
  await button('Back to notes').click();
  await search.fill('УХН');
  await button('Delete · Кухня').press('Enter');
  await expect(page.getByText('Note in Trash')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(button('Restore')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(search).toHaveValue('УХН');
  await expect(button('Кухня')).toBeVisible();
  await page.clock.install();
  await button('Delete · Кухня').click();
  await expect(button('Restore')).toBeVisible();
  await page.clock.fastForward(6100);
  await expect(button('Restore')).toHaveCount(0);
  await page.reload();
  await expect(button('Restore')).toHaveCount(0);
  await expect(page.getByText('No notes yet')).toBeVisible();
  await page.setViewportSize({ width: 320, height: 568 });
  await button('Trash').click();
  await expect(page.locator('time')).toBeVisible();
  await expect(page.locator('.trash-body')).toContainText('Кухня');
  await button('Restore').click();
  await expect(page.getByText('Trash is empty')).toBeVisible();
  await button('Close').click();
  await expect(button('Кухня')).toBeVisible();
});