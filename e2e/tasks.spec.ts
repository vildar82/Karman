import { expect, test } from '@playwright/test';

test.describe('browser dates', () => {
  test.use({ timezoneId: 'Asia/Kathmandu' });
  test('persists a local date across a UTC day boundary without offering bot delivery', async ({ page }) => {
    await page.goto('/');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Tasks').click();
    await button('+ Task').click();
    await page.getByLabel('Task title').fill('Leap year');
    await page.getByLabel(/Due ·/).fill('2028-03-01T00:10');
    await expect(page.getByLabel('Remind me in Telegram')).toHaveCount(0);
    await button('Create').click();
    await expect(page.locator('.task-deadline')).toHaveAttribute('datetime', '2028-02-29T18:25:00.000Z');
    await page.reload();
    await button('Tasks').click();
    await page.getByText('Leap year').click();
    await button('Edit').click();
    await expect(page.getByLabel(/Due ·/)).toHaveValue('2028-03-01T00:10');
  });
});

test('runs the task board from Inbox to Archive and protects a draft across concurrent browser sessions',
  async ({ page, context }) => {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const title = page.getByLabel('Task title');
    await page.goto('/');
    await button('Tasks').click();
    await button('+ Task').click();
    await title.fill('Plan the courtyard');
    await page.getByLabel('Project').fill('Garden');
    await page.getByLabel('Description · Markdown').fill('**Measure** area');
    await button('Create').click();
    await expect(page.getByRole('heading', { name: '#1' })).toBeVisible();
    await expect(page.locator('.task-markdown strong')).toHaveText('Measure');
    await button('Edit').click();
    await expect(page.getByLabel('Section')).toHaveValue('inbox');
    await page.getByLabel('Section').selectOption('doing');
    await page.getByText('Development stages').click();
    await page.getByRole('checkbox', { name: 'Implemented' }).check();
    await button('Save').click();
    await expect(page.getByRole('status')).toHaveText('Saved');
    await button('Back to tasks').last().click();
    await expect(page.locator('.task-row .task-tag')).toHaveText(['Garden', 'In progress']);
    await page.screenshot({ path: 'test-results/task-board.png' });
    await page.getByRole('dialog').getByRole('searchbox').fill('GARd');
    await page.getByText('Plan the courtyard', { exact: true }).click();
    await button('Edit').click();
    await title.fill('Local title');
    await expect(button('Delete task')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('alert')).toContainText('Discard unsaved');
    await button('Cancel').click();
    await expect(title).toHaveValue('Local title');

    const other = await context.newPage();
    await other.goto('/');
    await other.getByRole('button', { name: 'Tasks', exact: true }).click();
    await other.getByText('Plan the courtyard').click();
    await other.getByRole('button', { name: 'Edit', exact: true }).click();
    await other.getByLabel('Task title').fill('Remote title');
    await other.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(other.getByRole('status')).toHaveText('Saved');
    await other.close();

    await button('Save').click();
    await expect(page.getByRole('alert')).toContainText('Another session');
    await expect(title).toHaveValue('Local title');
    await button('Create a copy in Inbox').click();
    await button('Create a copy in Inbox').click();
    await expect(page.getByRole('heading', { name: '#2' })).toBeVisible();
    await button('Edit').click();
    await expect(page.getByLabel('Description · Markdown')).toHaveValue('**Measure** area');
    await page.reload();
    await button('Tasks').click();
    await expect(page.locator('.task-row')).toHaveCount(2);
    await page.getByText('Remote title').click();
    await button('Edit').click();
    await expect(page.getByRole('checkbox', { name: 'Implemented' })).toBeChecked();
    await page.getByLabel('Section').selectOption('archive');
    await expect(button('Save')).toBeDisabled();
    await page.getByLabel('Evidence of completion').fill('Approved on site');
    await button('Save').click();
    await page.getByText('Completion history', { exact: false }).click();
    await expect(page.locator('.task-history p')).toContainText('Approved on site');
    await page.screenshot({ path: 'test-results/task-form.png' });
    await button('Delete task').click();
    await expect(page.getByText('Task in Trash')).toBeVisible();
    await button('Restore').click();
    await page.getByText('Remote title').click();
    await button('Delete task').click();
    await expect(page.locator('.task-row')).toHaveCount(1);
    await page.reload();
    await button('Tasks').click();
    await expect(page.locator('.task-row')).toHaveText([/Local title/]);
  });

test('creates from selection and keeps the task when the fragment and note disappear', async ({ page }) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/');
  await button('Create note').click();
  await page.getByLabel('Title', { exact: true }).fill('Design');
  await page.locator('label').filter({ has: page.getByRole('radio', { name: 'Text', exact: true }) }).click();
  await page.locator('canvas.interactive').click({ position: { x: 240, y: 235 } });
  await page.locator('textarea').fill('Check lights');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+a');
  await button('Tasks').click();
  await button('Create task').click();
  await expect(page.getByLabel('Task title')).toHaveValue('Check lights');
  await page.getByLabel('Task title').fill('Check lighting');
  await button('Create').click();
  await expect(page.getByText('Go to fragment')).toBeVisible();
  await button('Close').click();
  await expect(button('Tasks · 1')).toBeVisible();
  await button('Back to notes').click();
  await button('Tasks').click();
  await page.getByText('Check lighting').click();
  await page.getByText('Go to fragment').click();
  await expect(page.locator('canvas.interactive')).toBeVisible();
  await expect(page.locator('.fragment-warning')).toHaveCount(0);
  await page.getByRole('group', { name: 'Actions' }).getByRole('button', { name: 'Delete' }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('karman.notes.v1')!)[0]
    .document.elements.filter((item: { isDeleted: boolean }) => !item.isDeleted).length)).toBe(0);
  await button('Back to notes').click();
  await button('Tasks').click();
  await page.getByText('Check lighting').click();
  await page.getByText('Go to fragment').click();
  await expect(page.locator('.fragment-warning')).toContainText('Fragment no longer found');
  await button('Back to notes').click();
  await button('Delete · Design').click();
  await expect(page.getByText('Note in Trash')).toBeVisible();
  await page.reload();
  await button('Tasks').click();
  await page.getByText('Check lighting').click();
  await expect(page.getByText('No linked notes yet.')).toBeVisible();
});

test('combines keyboard filters and keeps project colours across edits, casing and reload', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/');
  await button('Tasks').click();
  for (const project of ['Garden plan', 'GARDEN   Plan', '', 'A'.repeat(100)]) {
    await button('+ Task').click();
    await page.getByLabel('Task title').fill(project || 'Unassigned');
    await page.getByLabel('Project').fill(project);
    await button('Create').click();
    if (project === 'Garden plan') {
      await button('Edit').click();
      await page.getByLabel('Section').selectOption('next');
      await button('Save').click();
      await expect(page.getByRole('status')).toHaveText('Saved');
    }
    await button('Back to tasks').last().click();
  }
  await page.setViewportSize({ width: 320, height: 410 });
  const list = page.getByRole('dialog').locator('.task-body');
  const last = page.locator('.task-row').last();
  await last.scrollIntoViewIfNeeded();
  const position = await list.evaluate(el => el.scrollTop);
  expect(position).toBeGreaterThan(0);
  await last.click();
  await page.keyboard.press('Escape');
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBe(position);
  await page.setViewportSize({ width: 320, height: 640 });
  const projects = page.locator('.projects button');
  await expect(projects).toHaveCount(4);
  const garden = projects.filter({ hasText: /garden/i });
  const tone = await garden.evaluate(el => getComputedStyle(el, '::before').backgroundColor);
  const rows = page.locator('.task-row .project').filter({ hasText: /garden/i });
  expect(await rows.evaluateAll(tags => tags.map(el =>
    getComputedStyle(el, '::before').backgroundColor))).toEqual([tone, tone]);
  await garden.focus();
  await page.keyboard.press('Space');
  await expect(garden).toBeFocused();
  await expect(garden).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.task-row')).toHaveCount(2);
  await page.getByRole('dialog').getByRole('searchbox').fill('plan');
  await button('Next').click();
  await expect(page.locator('.task-row')).toHaveCount(1);
  await page.locator('.task-row').click();
  expect(await page.locator('.task-bar .project').evaluate(el =>
    getComputedStyle(el, '::before').backgroundColor)).toBe(tone);
  await button('Back to tasks').click();
  await expect(garden).toHaveAttribute('aria-pressed', 'true');
  await expect(button('Next')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('dialog').getByRole('searchbox')).toHaveValue('plan');
  await page.reload();
  await button('Tasks').click();
  await expect(page.locator('.task-row .project').filter({ hasText: /garden/i })).toHaveCount(2);
  expect(await garden.evaluate(el => getComputedStyle(el, '::before').backgroundColor)).toBe(tone);
  await button('No project').click();
  await expect(page.locator('.task-row')).toHaveText([/Unassigned/]);
  await page.locator('.task-row').click();
  await button('Delete task').click();
  await expect(button('No project')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.task-row')).toHaveCount(0);
  await button('Restore').click();
  await expect(page.locator('.task-row')).toHaveText([/Unassigned/]);
  expect(await page.locator('dialog[open] .task-body').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('previews an unsaved Markdown draft safely and keeps the source on a narrow screen', async ({ page }) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/');
  await button('Tasks').click();
  await button('+ Task').click();
  await page.getByLabel('Task title').fill('Plan the courtyard lighting');
  await page.getByLabel('Project').fill('Garden');
  const description = page.getByLabel('Description · Markdown');
  const source = [
    '## Walkthrough', 'Check **evening visibility** on the [site plan](https://example.org/plan).', '',
    '- [x] Mark entrances', '- [ ] Confirm distances', '', '| Zone | Lights |', '| --- | --- |',
    '| Gate | 2 |', '| Path | 6 |', '', '```ts', 'const count = 8;', '```',
    '', '<img src=x onerror=alert(1)>', '', '[bad](javascript:alert(1)) [data](data:text/html,x)',
    '![remote](https://example.org/image)', 'x'.repeat(14000),
  ].join('\n');
  await description.fill(source);
  await page.getByLabel('Project').fill('A'.repeat(100));
  await button('Preview').click();
  const md = page.locator('.task-markdown');
  await expect(md.locator('h2')).toHaveText('Walkthrough');
  await expect(md.locator('table tbody tr')).toHaveCount(2);
  await expect(md.locator('input').first()).toBeChecked();
  await expect(md.locator('input').last()).toBeDisabled();
  await expect(md.locator('pre code')).toContainText('const count');
  await expect(md.locator('img,script')).toHaveCount(0);
  await expect(md.locator('a[href]')).toHaveCount(1);
  await expect(md.locator('a[href]')).toHaveAttribute('href', 'https://example.org/plan');
  await expect(page.locator('.task-row')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCSS('width', page.viewportSize()!.width + 'px');
  await page.setViewportSize({ width: 320, height: 568 });
  const body = page.getByRole('dialog').locator('.task-body');
  expect(await body.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const edit = page.locator('.task-bar').getByRole('button', { name: 'Edit' });
  await expect(edit).toBeInViewport({ ratio: 1 });
  const position = await edit.boundingBox();
  await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
  expect(await edit.boundingBox()).toEqual(position);
  await edit.click();
  await expect(description).toHaveValue(source);
  await description.focus();
  await page.setViewportSize({ width: 320, height: 310 });
  await expect(button('Preview')).toBeInViewport();
  await button('Preview').click();
  await button('Create').click();
  await expect(page.getByRole('heading', { name: '#1' })).toBeVisible();
  await expect(md.locator('h2')).toHaveText('Walkthrough');
});