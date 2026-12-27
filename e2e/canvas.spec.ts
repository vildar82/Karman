import { expect, test, type Page } from '@playwright/test';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { draw } from '../trial/backend/lib/drawing';
import { note } from '../trial/backend/lib/note';
import { database } from '../trial/testDatabase';
import {
  captureClipboard, checkCut, checkDetach, checkDuplicate, checkLayout, checkWholeCut, copyScene, drag, drawDiagram,
  geometry, longCaption,
} from './diagram';

test.use({ locale: 'en-US' });

function openDiagram(page: Page, group = false) {
  const pair = group ? 'pair' : null;
  return openItems(page, [
    ['rectangle', 'a', 320, 160, 140, 100, 'A', 20, '#d6f6ec', null, pair],
    ['ellipse', 'b', 660, 160, 140, 100, 'B', 20, '#e6f0ff', null, null],
    ['diamond', 'c', 320, 410, 140, 100, null, 20, '#e6f0ff', null, pair],
    ['arrow', 'a', 'b', 'Next', 16, null, null],
    ['arrow', 'c', 'a', null, 16, null, null],
    ['arrow', 'b', 'c', null, 16, null, null],
    ['line', 640, 430, 790, 430, null, null],
  ]);
}

async function openItems(page: Page, items: unknown[]) {
  const db = database();
  const id = crypto.randomUUID();
  await draw(db, 1, { request: id, title: 'Plan', revision: 0, items });
  const row = await note(db, 1, { action: 'open', id }) as { content: string };
  const document = JSON.parse(row.content);
  await page.goto('/');
  await page.evaluate(({ id, document }) => {
    const date = new Date().toISOString();
    localStorage.setItem('karman.notes.v1', JSON.stringify([
      { id, document, title: 'Plan', revision: 1, createdAt: date, updatedAt: date },
    ]));
  }, { id, document });
  await page.reload();
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await expect(page.locator('canvas.interactive')).toBeVisible();
  return document.elements as ExcalidrawElement[];
}

function scene(page: Page) {
  return page.evaluate(() => {
    const elements: ExcalidrawElement[] = JSON.parse(localStorage.getItem('karman.notes.v1')!)[0].document.elements;
    return elements.filter(e => !e.isDeleted);
  });
}

test('Delete removes all incident arrows and captions in one undoable edit', async ({ page }) => {
  const original = await openDiagram(page);
  const [a, , b, bLabel, c, ab, , ca, bc, line] = original;
  const ids = async () => (await scene(page)).map(e => e.id);
  const remaining = [b.id, bLabel.id, c.id, bc.id, line.id];
  await page.locator('canvas.interactive').click({ position: { x: a.x + 20, y: a.y + 20 } });
  await page.keyboard.press('Delete');
  await expect.poll(ids).toEqual(remaining);
  expect((await scene(page))[0].boundElements).toEqual([
    { type: 'text', id: bLabel.id }, { type: 'arrow', id: bc.id },
  ]);
  await page.keyboard.press('Control+z');
  await expect.poll(ids).toEqual(original.map(e => e.id));
  const restored = await scene(page);
  expect(restored[5]).toMatchObject({ id: ab.id, startBinding: { elementId: a.id }, endBinding: { elementId: b.id } });
  expect(restored[7]).toMatchObject({ id: ca.id, startBinding: { elementId: c.id }, endBinding: { elementId: a.id } });
  expect(restored[6]).toMatchObject({ text: 'Next', containerId: ab.id });
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(ids).toEqual(remaining);
  await page.getByRole('button', { name: 'Back to notes' }).click();
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  expect(await ids()).toEqual(remaining);
});

async function tool(page: Page, name: string) {
  await page.locator('label').filter({ has: page.getByRole('radio', { name, exact: true }) }).click();
}

for (const method of ['eraser', 'menu', 'button', 'Backspace']) {
  test(`${method} deletes a labelled shape and its arrows with one Undo`, async ({ page }) => {
    const group = method === 'menu';
    const original = await openDiagram(page, group);
    const [a, , b, bLabel, c, , , , bc, line] = original;
    const position = { x: a.x + 25, y: a.y + 25 };
    if (method === 'eraser') await tool(page, 'Eraser');
    await page.locator('canvas.interactive').click({ position, button: group ? 'right' : 'left' });
    if (group) {
      await expect(page.getByRole('button', { name: /library|copy as (png|svg)/i })).toHaveCount(0);
      await page.getByRole('listitem').getByRole('button', { name: /^Delete/ }).click();
    }
    if (method === 'button') await page.getByRole('button', { name: 'Delete', exact: true }).click();
    if (method === 'Backspace') await page.keyboard.press('Backspace');
    const ids = async () => (await scene(page)).map(e => e.id);
    await expect.poll(ids).toEqual(group ? [b.id, bLabel.id, line.id] : [b.id, bLabel.id, c.id, bc.id, line.id]);
    expect((await scene(page))[0].boundElements?.map(e => e.id)).toEqual(group ? [bLabel.id] : [bLabel.id, bc.id]);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(ids).toEqual(original.map(e => e.id));
    expect((await scene(page))[5]).toMatchObject({
      startBinding: { elementId: a.id }, endBinding: { elementId: b.id },
    });
  });
}

async function newDiagram(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create note' }).click();
  await page.locator('.editor-header input').fill('Plan');
  await drawDiagram(page);
}

for (const action of ['move', 'delete'] as const) {
  test(`Undo restores draw caption and arrow gap after ${action} and reopening`, async ({ page }) => {
    const original = await openItems(page, longCaption);
    await checkLayout(page, () => scene(page), action);
    await page.getByRole('button', { name: 'Back to notes' }).click();
    await page.getByRole('button', { name: 'Plan', exact: true }).click();
    await captureClipboard(page);
    expect(geometry(await copyScene(page))).toEqual(geometry(original));
  });
}

test('Undo after detaching an arrow survives a blank click without a new revision', async ({ page }) => {
  await page.clock.install();
  await newDiagram(page);
  await checkDetach(page, () => scene(page),
    () => page.evaluate(() => JSON.parse(localStorage.getItem('karman.notes.v1')!)[0].revision));
});

for (const group of [false, true]) {
  test(`Undo records one step per arrow key release on a saved ${group ? 'group' : 'rectangle'}`, async ({ page }) => {
    const items = [['rectangle', 'a', 320, 148, 140, 100, null, 20, '#d6f6ec', null, group ? 'pair' : null]];
    if (group) items.push(['rectangle', 'b', 620, 148, 140, 100, null, 20, '#d6f6ec', null, 'pair']);
    const original = await openItems(page, items);
    const current = async () => geometry(await scene(page));
    for (const [key, step] of [['Shift+ArrowDown', 5], ['ArrowDown', 1], ['held', 3]] as const) {
      await page.locator('canvas.interactive').click({ position: { x: original[0].x + 20, y: 200 } });
      if (key === 'held') {
        for (let i = 0; i < step; i++) await page.keyboard.down('ArrowDown');
        await page.keyboard.up('ArrowDown');
      } else await page.keyboard.press(key);
      const moved = geometry(original).map(e => ({ ...e, y: e.y + step }));
      await expect.poll(current).toEqual(moved);
      await page.keyboard.press('Control+z');
      await expect.poll(current).toEqual(geometry(original));
      await page.keyboard.press('Control+Shift+z');
      await expect.poll(current).toEqual(moved);
      await page.keyboard.press('Control+z');
      await expect.poll(current).toEqual(geometry(original));
    }
  });
}

test('arrow keys select and navigate editable text without moving its shape', async ({ page }) => {
  const [shape] = await openDiagram(page);
  await page.locator('canvas.interactive').dblclick({ position: { x: shape.x + 50, y: shape.y + 50 } });
  const text = page.locator('textarea');
  await text.fill('АБВ');
  await text.press('Home');
  await text.press('ArrowRight');
  await text.press('Shift+ArrowRight');
  await page.keyboard.insertText('Я');
  await expect(text).toHaveValue('АЯВ');
  await text.press('Escape');
  await expect.poll(async () => (await scene(page))[1]).toMatchObject({ text: 'АЯВ' });
  expect((await scene(page))[0]).toMatchObject({ x: shape.x, y: shape.y });
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await scene(page))[1]).toMatchObject({ text: 'A' });
});

test('Cut keeps the unselected arrow and Russian caption in the source note', async ({ page }) => {
  await newDiagram(page);
  await checkCut(page, () => scene(page), 'keyboard');
});

test('Cut and paste of a whole diagram preserve internal bindings', async ({ page }) => {
  await newDiagram(page);
  await checkWholeCut(page, () => scene(page));
});

test('duplicating one shape leaves its original arrows behind', async ({ page }) => {
  const [a, , , , , ab, , ca] = await openDiagram(page);
  await page.locator('canvas.interactive').click({ position: { x: a.x + 20, y: a.y + 20 } });
  await page.keyboard.press('Control+d');
  const rectangles = async () => (await scene(page)).filter(e => e.type === 'rectangle');
  await expect.poll(rectangles).toHaveLength(2);
  const [original, copy] = await rectangles();
  expect(original.boundElements).toEqual(a.boundElements);
  expect(copy.boundElements).toMatchObject([{ type: 'text' }]);
  await page.keyboard.press('Delete');
  await expect.poll(rectangles).toHaveLength(1);
  expect((await scene(page)).find(e => e.id === ab.id)).toMatchObject({ startBinding: { elementId: a.id } });
  expect((await scene(page)).find(e => e.id === ca.id)).toMatchObject({ endBinding: { elementId: a.id } });
});

test('opening one-way arrow links is read-only and moving repairs both ends', async ({ page }) => {
  await newDiagram(page);
  await page.getByRole('button', { name: 'Back to notes' }).click();
  const legacy = await page.evaluate(() => {
    const notes = JSON.parse(localStorage.getItem('karman.notes.v1')!);
    const [from, to] = notes[0].document.elements;
    for (const element of notes[0].document.elements) delete element.index;
    from.boundElements = [];
    to.boundElements = [];
    const raw = JSON.stringify(notes);
    localStorage.setItem('karman.notes.v1', raw);
    return raw;
  });
  await page.clock.install();
  await page.reload();
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await expect(page.locator('canvas.interactive')).toBeVisible();
  await page.clock.fastForward(1000);
  expect(await page.evaluate(() => localStorage.getItem('karman.notes.v1'))).toBe(legacy);
  await drag(page, 385, 215, 0, 190);
  await expect.poll(async () => (await scene(page))[2].y).toBeGreaterThan(330);
  const [from, to, arrow] = await scene(page);
  expect(from.boundElements).toEqual([{ type: 'arrow', id: arrow.id }]);
  expect(to.boundElements).toEqual(from.boundElements);
});

test('a duplicated arrow follows both shapes and survives Delete, Undo, Redo and reopening', async ({ page }) => {
  await newDiagram(page);
  await checkDuplicate(page, () => scene(page), 'keyboard');
});

test('a hand-drawn connector follows its restored shape and survives reopening', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create note' }).click();
  await tool(page, 'Rectangle');
  await drag(page, 380, 190, 140, 120);
  await tool(page, 'Ellipse');
  await drag(page, 720, 190, 140, 120);
  await tool(page, 'Arrow');
  await drag(page, 527, 250, 186, 0);
  await expect.poll(() => scene(page)).toHaveLength(3);
  const [from, to, arrow] = await scene(page);
  const binding = { id: arrow.id, startBinding: { elementId: from.id }, endBinding: { elementId: to.id } };
  expect(arrow).toMatchObject(binding);
  await page.locator('canvas.interactive').click({ position: { x: 380, y: 220 } });
  await page.keyboard.press('Delete');
  await expect.poll(() => scene(page)).toMatchObject([{ id: to.id }]);
  await page.keyboard.press('Control+z');
  await expect.poll(() => scene(page)).toMatchObject([{ id: from.id }, { id: to.id }, binding]);
  await drag(page, 380, 220, 0, 90);
  await expect.poll(async () => (await scene(page))[2].y).toBeGreaterThan(arrow.y + 30);
  await page.getByRole('button', { name: 'Back to notes' }).click();
  await page.getByRole('button', { name: 'Untitled note', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await drag(page, 380, 310, 0, -90);
  await expect.poll(async () => (await scene(page))[2].y).toBeLessThan(arrow.y + 20);
  expect((await scene(page))[2]).toMatchObject(binding);
});

test('detaching an end keeps the arrow even after deleting the former shape', async ({ page }) => {
  const [a, , b, , , ab] = await openDiagram(page);
  const canvas = page.locator('canvas.interactive');
  await canvas.click({ position: { x: ab.x + 30, y: ab.y } });
  await drag(page, ab.x, ab.y, 35, -120);
  await expect.poll(async () => (await scene(page)).find(e => e.id === ab.id)).toMatchObject({
    startBinding: null, endBinding: { elementId: b.id },
  });
  await canvas.click({ position: { x: a.x + 20, y: a.y + 20 } });
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await scene(page)).some(e => e.id === a.id)).toBe(false);
  expect((await scene(page)).find(e => e.id === ab.id)).toMatchObject({
    startBinding: null, endBinding: { elementId: b.id },
  });
});

test('the small toolbar leaves existing diamonds and lines editable after reopening', async ({ page }) => {
  const [, , , , diamond, , , ca, , line] = await openDiagram(page);
  await drag(page, diamond.x + 70, diamond.y + 50, 90, -30);
  const byId = async (id: string) => (await scene(page)).find(e => e.id === id)!;
  await expect.poll(async () => (await byId(diamond.id)).x).toBeGreaterThan(diamond.x + 75);
  expect(await byId(ca.id)).toMatchObject({ startBinding: { elementId: diamond.id } });
  expect((await byId(ca.id)).x).toBeGreaterThan(ca.x + 40);
  await page.getByRole('button', { name: 'Back to notes' }).click();
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await expect(page.locator('canvas.interactive')).toBeVisible();
  await drag(page, line.x + 60, line.y, 0, 60);
  await expect.poll(async () => (await byId(line.id)).y).toBeGreaterThan(line.y + 50);
  expect(await byId(ca.id)).toMatchObject({ startBinding: { elementId: diamond.id } });
});

test('a thick blue pen stroke is erased as a whole and Undo brings it back', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create note' }).click();
  await tool(page, 'Draw');
  await page.getByTitle('#1971c2', { exact: true }).click();
  await page.getByTitle('Extra bold', { exact: true }).click();
  await drag(page, 460, 210, 200, 100);
  await expect.poll(() => scene(page)).toMatchObject([{ type: 'freedraw', strokeColor: '#1971c2', strokeWidth: 4 }]);
  const stroke = (await scene(page))[0];
  await tool(page, 'Eraser');
  await drag(page, 560, 225, 0, 70);
  await expect.poll(() => scene(page)).toEqual([]);
  await page.keyboard.press('Control+z');
  await expect.poll(() => scene(page)).toMatchObject([{ id: stroke.id, type: 'freedraw' }]);
});

test('hidden library, extra tools and exports stay hidden via shortcuts and context menus', async ({ page }) => {
  await openDiagram(page);
  const canvas = page.locator('canvas.interactive');
  await canvas.click({ position: { x: 600, y: 150 } });
  for (const key of ['d', '3', 'l', '6', '9', 'f', 'k', 'Control+Shift+p', 'Control+/', 'Control+Shift+e']) {
    await page.keyboard.press(key);
    await expect(page.getByRole('radio', { name: 'Selection', exact: true })).toBeChecked();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('combobox')).toHaveCount(0);
  }
  await canvas.click({ position: { x: 600, y: 150 }, button: 'right' });
  await expect(page.getByRole('button', { name: /select all/i })).toBeVisible();
  await expect(page.getByRole('button', { name: /library|copy as (png|svg)|export/i })).toHaveCount(0);
});

test('mouse, wheel and two contacts move and zoom the canvas', async ({ page }) => {
  await openDiagram(page);
  const box = (await page.locator('canvas.interactive').boundingBox())!;
  const x = box.x + 550, y = box.y + 320;
  async function mark() {
    await tool(page, 'Draw');
    await drag(page, 550, 320, 24, 28);
    await expect(page.locator('.editor-header').getByRole('status')).toHaveText('Saved');
    return (await scene(page)).at(-1)!;
  }
  const before = await mark();
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(x + 100, y, { steps: 6 });
  await page.mouse.up({ button: 'middle' });
  await page.mouse.wheel(0, 100);
  const moved = await mark();
  expect(moved.x).toBeLessThan(before.x - 70);
  expect(moved.y).toBeGreaterThan(before.y + 70);

  const session = await page.context().newCDPSession(page);
  async function gesture(dx: number, spread: number) {
    for (let i = 0; i <= 8; i++) {
      await session.send('Input.dispatchTouchEvent', { type: i ? 'touchMove' : 'touchStart',
        touchPoints: [-1, 1].map(side => ({ x: x + dx * i + side * (80 + spread * i), y })) });
      await page.evaluate(() => new Promise(requestAnimationFrame));
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  await gesture(16, 0);
  const panned = await mark();
  expect(panned.x).toBeLessThan(moved.x - 70);
  const zoom = page.getByText(/^\d+%$/);
  await expect(zoom).toHaveText('100%');
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await expect.poll(async () => parseInt(await zoom.innerText())).toBeGreaterThan(100);
  const scaled = parseInt(await zoom.innerText());
  await gesture(0, 12);
  await expect.poll(async () => parseInt(await zoom.innerText())).toBeGreaterThan(scaled + 20);
  expect((await scene(page)).filter(e => e.type === 'freedraw')).toHaveLength(3);
});

for (const ru of [false, true]) {
  test.describe(ru ? 'Russian mobile' : 'English desktop', () => {
    if (ru) test.use({ viewport: { width: 320, height: 680 }, hasTouch: true, locale: 'ru-RU', colorScheme: 'dark' });

    test('only the seven drawing tools are offered', async ({ page }) => {
      await page.goto('/');
      await page.getByRole('button', { name: ru ? 'Создать заметку' : 'Create note' }).click();
      const names = ru ? ['Выделение области', 'Прямоугольник', 'Эллипс', 'Cтрелка', 'Чертить', 'Текст', 'Ластик']
        : ['Selection', 'Rectangle', 'Ellipse', 'Arrow', 'Draw', 'Text', 'Eraser'];
      const canvas = page.locator('.canvas');
      await expect(canvas.getByRole('radio')).toHaveCount(names.length);
      for (const name of names) {
        const label = canvas.locator('label').filter({ has: page.getByRole('radio', { name, exact: true }) });
        await expect(label).toBeInViewport({ ratio: 1 });
      }
      await expect(canvas.getByRole('checkbox')).toHaveCount(0);
      await expect(canvas.getByRole('button', { name: /More tools|Library|Библиотека|Export|Collaborat/i }))
        .toHaveCount(0);
      await expect(canvas.getByRole('button', { name: ru ? 'Шаг назад' : 'Undo', exact: true })).toBeInViewport();
      await page.screenshot({ path: `test-results/toolbar-${ru ? 'ru' : 'en'}.png` });
      if (ru) {
        await tool(page, 'Прямоугольник');
        await drag(page, 90, 140, 100, 100);
        await page.getByRole('button', { name: 'Удалить', exact: true }).tap();
        await expect(page.locator('.editor-header').getByRole('status')).toHaveText('Сохранено');
        expect(await scene(page)).toEqual([]);
        await page.getByRole('button', { name: 'Шаг назад', exact: true }).tap();
        await expect.poll(() => scene(page)).toMatchObject([{ type: 'rectangle' }]);
      }
    });
  });
}