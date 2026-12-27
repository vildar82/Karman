import { expect, test, type Page } from '@playwright/test';
import type { Note } from '../src/notes/api';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const title = (page: Page) => page.locator('.editor-header input');
const stored = (page: Page): Promise<Note[]> =>
  page.evaluate(() => JSON.parse(localStorage.getItem('karman.notes.v1')!));

async function openPair(page: Page, create = 'Create note', untitled = 'Untitled note') {
  await page.goto('/');
  await button(page, create).click();
  await expect(page.locator('canvas.interactive')).toBeVisible();
  const other = await page.context().newPage();
  await other.goto('/');
  await button(other, untitled).click();
  await expect(other.locator('canvas.interactive')).toBeVisible();
  return other;
}

async function edit(page: Page, name: string, text: string) {
  const x = page.viewportSize()!.width < 640 ? 95 : 360;
  await page.locator('canvas.interactive').dblclick({ position: { x, y: 125 } });
  await page.locator('textarea').fill(text);
  await page.keyboard.press('Escape');
  await title(page).fill(name);
}

async function checkText(page: Page, text: string) {
  const x = page.viewportSize()!.width < 640 ? 100 : 365;
  await page.locator('canvas.interactive').dblclick({ position: { x, y: 132 } });
  await expect(page.locator('textarea')).toHaveValue(text);
  await page.keyboard.press('Escape');
}

async function holdWrites(page: Page) {
  await page.evaluate(() => new Promise<void>(ready => {
    void navigator.locks.request('karman.notes.v1', () => new Promise<void>(release => {
      window.addEventListener('release-writes', () => release(), { once: true });
      ready();
    }));
  }));
  return async (count: number) => {
    await expect.poll(() => page.evaluate(async () => (await navigator.locks.query()).pending
      ?.filter(lock => lock.name === 'karman.notes.v1').length)).toBeGreaterThanOrEqual(count);
    await page.evaluate(() => window.dispatchEvent(new Event('release-writes')));
  };
}

test.use({ locale: 'en-US' });

test('loads the newest canvas only after confirmation and a valid read, then resumes editing', async ({ page }) => {
  const other = await openPair(page);
  await edit(page, 'Winner', 'Latest text');
  await expect(page.locator('.save-status')).toHaveText('Saved');
  await edit(other, 'Draft', 'Local text');
  const load = button(other, 'Load latest version');
  await expect(load).toBeVisible();
  await expect(button(other, 'Back to notes')).toBeDisabled();
  await expect(button(other, 'Retry')).toHaveCount(0);
  other.once('dialog', d => d.dismiss());
  await load.click();
  await expect(title(other)).toHaveValue('Draft');
  await other.evaluate(() => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      const raw = read.call(this, key);
      if (key !== 'karman.notes.v1') return raw;
      Storage.prototype.getItem = read;
      const rows = JSON.parse(raw!);
      rows[0].document.elements = [null];
      return JSON.stringify(rows);
    };
  });
  other.once('dialog', d => d.accept());
  await load.click();
  await expect(other.getByText(/Could not load the latest/)).toBeVisible();
  await checkText(other, 'Local text');
  await title(page).fill('Newer');
  await expect(page.locator('.save-status')).toHaveText('Saved');
  const before = await stored(page);
  other.once('dialog', d => d.accept());
  await load.click();
  await expect(title(other)).toHaveValue('Newer');
  await expect(load).toHaveCount(0);
  await checkText(other, 'Latest text');
  expect(await stored(page)).toEqual(before);
  await title(other).fill('Continued');
  await expect(other.locator('.save-status')).toHaveText('Saved');
  await button(other, 'Back to notes').click();
  await other.getByRole('searchbox').fill('Latest text');
  await expect(button(other, 'Continued')).toBeVisible();
  await other.getByRole('searchbox').fill('Local text');
  await expect(other.getByText('No results')).toBeVisible();
  expect(await stored(page)).toMatchObject([{ id: before[0].id, revision: before[0].revision + 1 }]);
});

test.describe('Russian mobile editor', () => {
  test.use({ locale: 'ru-RU', colorScheme: 'dark', viewport: { width: 320, height: 640 } });

  test('keeps the draft through failed and delayed copies and saves it exactly once', async ({ page }) => {
    const other = await openPair(page, 'Создать заметку', 'Новая заметка');
    await edit(page, 'Чужой вариант', 'Мост');
    await button(page, 'К заметкам').click();
    await expect(button(page, 'Чужой вариант')).toBeVisible();
    const [original] = await stored(page);
    await page.getByRole('searchbox').fill('фонтан');
    await expect(page.getByText('Ничего не найдено')).toBeVisible();
    await edit(other, 'Черновик', 'Фонтан');
    const copy = button(other, 'Сохранить мои изменения отдельной заметкой');
    const load = button(other, 'Загрузить актуальную версию');
    await expect(copy).toBeInViewport();
    await expect(load).toBeInViewport();
    await expect(other.getByRole('alert')).toContainText('Автосохранение приостановлено');
    expect(await other.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await other.screenshot({ path: 'test-results/conflict-dark.png' });
    await other.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key !== 'karman.notes.v1') return write.call(this, key, value);
        Storage.prototype.setItem = write;
        throw new DOMException('Full', 'QuotaExceededError');
      };
    });
    await copy.click();
    await expect(other.getByText(/Не удалось сохранить копию/)).toBeVisible();
    expect(await stored(page)).toEqual([original]);
    await expect(title(other)).toHaveValue('Черновик');
    await title(other).fill('Мой вариант');
    const release = await holdWrites(page);
    await copy.dblclick();
    await expect(copy).toBeDisabled();
    await expect(load).toBeDisabled();
    await expect(title(other)).toBeDisabled();
    await release(1);
    await expect(copy).toHaveCount(0);
    await expect(title(other)).toHaveValue('Мой вариант');
    const rows = await stored(page);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(original);
    expect(rows[1]).toMatchObject({ title: 'Мой вариант', revision: 0,
      document: { version: 1, elements: [{ type: 'text', text: 'Фонтан', id: expect.any(String) }] } });
    expect(rows[1].id).not.toBe(original.id);
    await checkText(other, 'Фонтан');
    await title(other).fill('Проект');
    await expect(other.locator('.save-status')).toHaveText('Сохранено');
    await button(other, 'К заметкам').click();
    await expect(other.locator('.note-list .open')).toHaveText(['Проект', 'Чужой вариант']);
    await other.reload();
    await other.getByRole('searchbox').fill('мост');
    await expect(other.locator('.note-list .open')).toHaveText(['Чужой вариант']);
    await other.getByRole('searchbox').fill('фонтан');
    await expect(other.locator('.note-list .open')).toHaveText(['Проект']);
    await button(other, 'Проект').click();
    await checkText(other, 'Фонтан');
    expect((await stored(page))[0]).toEqual(original);
    await expect(page.locator('.note-list .open')).toHaveText(['Проект']);
  });
});

test('simultaneous writes from two tabs produce one winner and preserve unrelated rows', async ({ page }) => {
  const other = await openPair(page);
  const [base] = await stored(page);
  const kept = [
    { ...base, id: 'kept', title: 'Existing', revision: 7 },
    { ...base, id: 'trash', title: 'Trash', revision: 9, deleted: Date.now() },
  ];
  await page.evaluate(rows => localStorage.setItem('karman.notes.v1', JSON.stringify(rows)), [base, ...kept]);
  const release = await holdWrites(page);
  await Promise.all([title(page).fill('One'), title(other).fill('Two')]);
  await Promise.all([button(page, 'Back to notes').click(), button(other, 'Back to notes').click()]);
  expect(await stored(page)).toEqual([base, ...kept]);
  await release(2);
  await expect.poll(async () => (await stored(page))[0].revision).toBe(1);
  const [winner, ...rest] = await stored(page);
  expect(rest).toEqual(kept);
  expect(['One', 'Two']).toContain(winner.title);
  const loser = winner.title === 'One' ? other : page;
  await expect(loser.getByRole('alert')).toContainText('Autosave paused');
  await expect(title(loser)).toHaveValue(winner.title === 'One' ? 'Two' : 'One');
  await expect(button(loser, 'Back to notes')).toBeDisabled();
  expect(await stored(page)).toEqual([winner, ...kept]);
});

test('simultaneous saves of different notes both survive a reload', async ({ page }) => {
  await page.goto('/');
  const other = await page.context().newPage();
  await other.goto('/');
  const create = await holdWrites(page);
  await Promise.all([page, other].map(tab => button(tab, 'Create note').click()));
  await create(2);
  await Promise.all([page, other].map(tab => expect(title(tab)).toBeVisible()));
  const release = await holdWrites(page);
  await Promise.all([title(page).fill('First'), title(other).fill('Second')]);
  await release(2);
  await Promise.all([page, other].map(tab => expect(tab.locator('.save-status')).toHaveText('Saved')));
  await page.reload();
  await expect(page.locator('.note-list .open')).toHaveCount(2);
  expect((await stored(page)).map(n => [n.title, n.revision]).sort()).toEqual([['First', 1], ['Second', 1]]);
});

test('warns before leaving during deletion and rejects it if another tab saved first', async ({ page }) => {
  const other = await openPair(page);
  await button(other, 'Back to notes').click();
  const remove = button(other, 'Delete · Untitled note');
  await expect(remove).toBeVisible();
  const release = await holdWrites(page);
  await title(page).fill('Changed');
  await button(page, 'Back to notes').click();
  await remove.click();
  await expect(remove).toBeDisabled();
  expect(await other.evaluate(() =>
    window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(false);
  await release(2);
  await expect(other.getByRole('alert')).toContainText('Could not delete');
  await expect(button(other, 'Changed')).toBeVisible();
  expect(await stored(page)).toMatchObject([{ title: 'Changed', revision: 1 }]);
});

test('a denied lock and a late acknowledgement cannot turn a stale retry into a write', async ({ page }) => {
  const other = await openPair(page);
  await other.evaluate(() => {
    const request = navigator.locks.request.bind(navigator.locks);
    Object.defineProperty(navigator.locks, 'request', {
      configurable: true,
      value(name: string, cb: LockGrantedCallback<unknown>) {
        if (name === 'karman.notes.v1') return Promise.reject(new DOMException('Denied', 'SecurityError'));
        return request(name, cb);
      },
    });
  });
  await title(other).fill('Waiting');
  await expect(other.getByRole('alert')).toHaveText('Could not save the note');
  expect(await stored(page)).toMatchObject([{ revision: 0, title: 'Untitled note' }]);
  await title(page).fill('Winner');
  await expect(page.locator('.save-status')).toHaveText('Saved');
  const original = await stored(page);
  const release = await holdWrites(page);
  await other.evaluate(() => Reflect.deleteProperty(navigator.locks, 'request'));
  await button(other, 'Retry').click();
  await title(other).fill('Final draft');
  await release(1);
  await expect(other.getByRole('alert')).toContainText('Autosave paused');
  await expect(button(other, 'Retry')).toHaveCount(0);
  await expect(title(other)).toHaveValue('Final draft');
  expect(await stored(page)).toEqual(original);

  await other.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      write.call(this, key, value);
      if (key !== 'karman.notes.v1') return;
      Storage.prototype.setItem = write;
      throw Error('Acknowledgement lost after commit');
    };
  });
  const copy = button(other, 'Save my changes as a new note');
  await copy.click();
  await expect(other.getByText(/Could not save a copy/)).toBeVisible();
  const after = await stored(page);
  expect(after).toMatchObject([...original, { title: 'Final draft', revision: 0 }]);
  await title(other).fill('Edited after timeout');
  await copy.click();
  await expect(copy).toHaveCount(0);
  await expect(title(other)).toHaveValue('Edited after timeout');
  expect(await stored(page)).toMatchObject([
    ...original, { id: after[1].id, title: 'Edited after timeout', revision: 1 },
  ]);
});

test('reload before autosave restores a conflicting draft without overwriting the winner', async ({ page }) => {
  const other = await openPair(page);
  await title(page).fill('Winner');
  await expect(page.locator('.save-status')).toHaveText('Saved');
  await other.clock.install();
  await other.clock.pauseAt(new Date(Date.now() + 60_000));
  await title(other).fill('Still here');
  await other.reload();
  await expect(title(other)).toHaveValue('Still here');
  await expect(other.getByRole('alert')).toContainText('Autosave paused');
  await other.clock.fastForward(60_000);
  expect(await stored(page)).toMatchObject([{ title: 'Winner', revision: 1 }]);
});

test('without Web Locks existing notes stay readable and no unlocked writes are made', async ({ page }) => {
  await page.goto('/');
  await button(page, 'Create note').click();
  await edit(page, 'Existing', 'Keep me');
  await button(page, 'Back to notes').click();
  await expect(button(page, 'Existing')).toBeVisible();
  const before = await stored(page);
  await page.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }));
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('Web Locks');
  await page.getByRole('searchbox').fill('Keep me');
  await button(page, 'Existing').click();
  await expect(title(page)).toHaveValue('Existing');
  await expect(title(page)).not.toBeEditable();
  await expect(page.locator('canvas.interactive')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Web Locks');
  await button(page, 'Back to notes').click();
  await expect(button(page, 'Existing')).toBeVisible();
  expect(await stored(page)).toEqual(before);
});