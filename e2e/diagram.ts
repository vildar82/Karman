import { expect, type Page } from '@playwright/test';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';

type ReadScene = () => Promise<ExcalidrawElement[]>;

export async function drag(page: Page, x: number, y: number, dx: number, dy: number) {
  const box = (await page.locator('canvas.interactive').boundingBox())!;
  await page.mouse.move(box.x + x, box.y + y);
  await page.mouse.down();
  // Excalidraw samples the first move per frame. Give the final point its own frame.
  await page.mouse.move(box.x + x + dx * 0.9, box.y + y + dy * 0.9, { steps: 9 });
  await page.evaluate(() => new Promise<number>(resolve => requestAnimationFrame(resolve)));
  await page.mouse.move(box.x + x + dx, box.y + y + dy);
  await page.mouse.up();
}

export async function captureClipboard(page: Page) {
  await page.evaluate(() => {
    navigator.clipboard.writeText = async value => { window.sessionStorage.setItem('test-clipboard', value); };
  });
}

export async function drawDiagram(page: Page) {
  const canvas = page.locator('canvas.interactive');
  await expect(canvas).toBeVisible();
  await captureClipboard(page);
  await page.locator('label').filter({ has: page.getByRole('radio', { name: 'Rectangle' }) }).click();
  await drag(page, 385, 180, 170, 112);
  await page.keyboard.press('o');
  await drag(page, 808, 180, 170, 112);
  await page.keyboard.press('a');
  await drag(page, 562, 236, 239, 0);
  await canvas.dblclick({ position: { x: 675, y: 236 } });
  await page.locator('textarea').fill('Проверить');
  await page.keyboard.press('Escape');
  await expect(page.locator('.editor-header [role=status]')).toHaveText('Saved');
}

async function paste(page: Page) {
  await page.locator('canvas.interactive').click({ position: { x: 340, y: 140 } });
  await page.locator('canvas.interactive').hover({ position: { x: 640, y: 500 } });
  await page.evaluate(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', sessionStorage.getItem('test-clipboard')!);
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }));
  });
}

async function copied(page: Page): Promise<ExcalidrawElement[]> {
  return page.evaluate(() => JSON.parse(sessionStorage.getItem('test-clipboard')!).elements);
}

export async function copyScene(page: Page) {
  await page.locator('canvas.interactive').click({ position: { x: 340, y: 140 } });
  await page.evaluate(() => sessionStorage.removeItem('test-clipboard'));
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+c');
  return copied(page);
}

export function geometry(scene: ExcalidrawElement[]) {
  return scene.map(e => ({
    id: e.id, type: e.type, x: e.x, y: e.y, width: e.width, height: e.height, angle: e.angle,
    bound: e.boundElements?.map(b => b.id).sort() ?? [],
    ...e.type === 'arrow' && { points: e.points, start: e.startBinding, end: e.endBinding },
    ...e.type === 'text' && { text: e.text, originalText: e.originalText, container: e.containerId },
  }));
}

export const longCaption = [
  ['rectangle', 'a', 310, 120, 160, 30, 'WWWW 8888 WWWW', 16, '#d6f6ec', null, null],
  ['diamond', 'c', 310, 380, 160, 100, 'Aux', 16, '#e6f0ff', null, null],
  ['arrow', 'c', 'a', 'In', 16, null, null],
];

export async function checkLayout(page: Page, read: ReadScene, action: 'move' | 'delete' | 'nudge', centered = false) {
  const original = await read();
  const [shape, , diamond, , arrow] = original;
  expect(shape).toMatchObject({ height: 30, width: 160 });
  if (arrow.type !== 'arrow') throw Error('Missing connector');
  expect(arrow.y + arrow.points.at(-1)![1] - shape.y - shape.height).toBe(6);
  const canvas = page.locator('canvas.interactive');
  const box = (await canvas.boundingBox())!;
  const left = centered ? (box.width - shape.width) / 2 : shape.x;
  const top = centered ? (box.height - (diamond.y + diamond.height - shape.y)) / 2 : shape.y;
  const x = left + 20, y = top + shape.height / 2;
  if (action === 'move') await drag(page, x, y, 0, 46);
  else {
    await canvas.click({ position: { x, y } });
    await page.keyboard.press(action === 'delete' ? 'Delete' : 'Shift+ArrowDown');
  }
  if (action === 'delete') await expect.poll(read).toHaveLength(2);
  else await expect.poll(async () => (await read())[0].y).toBe(shape.y + (action === 'move' ? 46 : 5));
  const after = geometry(await read());
  const current = async () => geometry(await read());
  await page.keyboard.press('Control+z');
  await expect.poll(current).toEqual(geometry(original));
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(current).toEqual(after);
  await page.keyboard.press('Control+z');
  await expect.poll(current).toEqual(geometry(original));
}

export async function checkDetach(page: Page, read: ReadScene, revision: () => Promise<number>, buttons = false) {
  const original = geometry(await read());
  const canvas = page.locator('canvas.interactive');
  const undo = () => buttons ? page.getByRole('button', { name: 'Undo', exact: true }).click()
    : page.keyboard.press('Control+z');
  await canvas.click({ position: { x: 595, y: 236 } });
  await drag(page, 562, 236, 55, -120);
  await undo();
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeEnabled();
  await expect(page.locator('.editor-header [role=status]')).toHaveText('Saved');
  expect(geometry(await read())).toEqual(original);
  const restored = await revision();
  await canvas.click({ position: { x: 300, y: 90 } });
  // Advance past autosave even when the click should leave the document clean.
  await page.clock.fastForward(1000);
  await expect(page.locator('.editor-header [role=status]')).toHaveText('Saved');
  expect(await revision()).toBe(restored);
  expect(geometry(await read())).toEqual(original);
  if (buttons) await page.getByRole('button', { name: 'Redo', exact: true }).click();
  else await page.keyboard.press('Control+Shift+z');
  await expect.poll(async () => (await read())[2]).toMatchObject({ startBinding: null, y: 116 });
  await undo();
  await expect.poll(async () => geometry(await read())).toEqual(original);
  await drag(page, 385, 215, 0, 190);
  await expect.poll(async () => (await read())[0].y).toBe(370);
  const [from, to, arrow] = await read();
  expect(arrow.y).toBeGreaterThan(330);
  expect(arrow).toMatchObject({ startBinding: { elementId: from.id }, endBinding: { elementId: to.id } });
  expect(from.boundElements).toEqual([{ id: arrow.id, type: 'arrow' }]);
}

export async function checkDuplicate(page: Page, read: ReadScene, method: 'keyboard' | 'button', shared = false) {
  const canvas = page.locator('canvas.interactive');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await canvas.click({ position: { x: 595, y: 236 } });
  if (method === 'button') await button('Duplicate').click();
  else await page.keyboard.press('Control+d');
  await expect.poll(read).toHaveLength(6);
  const before = await read();
  const [from, to] = before;
  const arrows = before.filter(e => e.type === 'arrow');
  expect(arrows).toHaveLength(2);
  for (const shape of [from, to]) {
    expect(shape.boundElements?.map(b => b.id).sort()).toEqual(arrows.map(a => a.id).sort());
  }
  for (const arrow of arrows) {
    expect(arrow).toMatchObject({ startBinding: { elementId: from.id }, endBinding: { elementId: to.id } });
    expect(before.find(e => e.id === arrow.boundElements?.[0].id)).toMatchObject({
      text: 'Проверить', containerId: arrow.id,
    });
  }
  await page.keyboard.press('Escape');
  await drag(page, 385, 215, 0, 190);
  await expect.poll(async () => (await read())[0].y).toBe(from.y + 190);
  const moved = await read();
  for (const arrow of arrows) {
    const current = moved.find(e => e.id === arrow.id)!;
    expect(current.y).toBeGreaterThan(arrow.y + 95);
    expect(current).toMatchObject({ startBinding: { elementId: from.id }, endBinding: { elementId: to.id } });
  }
  for (const key of ['Delete', 'Control+Shift+z']) {
    await page.keyboard.press(key);
    await expect.poll(read).toMatchObject([{ id: to.id, boundElements: [] }]);
    await page.keyboard.press('Control+z');
    await expect.poll(read).toHaveLength(6);
    expect(geometry(await read())).toEqual(geometry(moved));
  }
  await page.keyboard.press('Control+z');
  await expect.poll(async () => geometry(await read())).toEqual(geometry(before));
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(async () => geometry(await read())).toEqual(geometry(moved));
  await button(shared ? 'Back' : 'Back to notes').click();
  await page.getByText('Plan', { exact: true }).click();
  await expect(button('Undo')).toBeDisabled();
  expect(geometry(await copyScene(page))).toEqual(geometry(moved));
}

export async function checkCut(page: Page, read: ReadScene, method: 'keyboard' | 'menu') {
  await expect.poll(read).toMatchObject([
    { type: 'rectangle' }, { type: 'ellipse' }, { type: 'arrow' }, { text: 'Проверить' },
  ]);
  const original = await read();
  const [from, to, arrow, caption] = original;
  const position = { x: 385, y: 215 };
  await page.locator('canvas.interactive').click({ position, button: method === 'menu' ? 'right' : 'left' });
  if (method === 'menu') await page.getByRole('listitem').getByRole('button', { name: /^Cut/ }).click();
  else await page.keyboard.press('Control+x');
  const remaining = [
    { id: to.id, boundElements: [{ id: arrow.id }] },
    { id: arrow.id, startBinding: null, endBinding: { elementId: to.id }, boundElements: [{ id: caption.id }] },
    { id: caption.id, containerId: arrow.id, text: 'Проверить' },
  ];
  await expect.poll(read).toMatchObject(remaining);
  expect(await copied(page)).toMatchObject([{ id: from.id }]);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => geometry(await read())).toEqual(geometry(original));
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(read).toMatchObject(remaining);
  await paste(page);
  await expect.poll(read).toMatchObject([...remaining, { type: 'rectangle', boundElements: [] }]);
  await page.getByRole('button', { name: 'Back to notes' }).click();
  await page.getByRole('button', { name: 'Create note' }).click();
  await page.locator('.editor-header input').fill('Destination');
  await paste(page);
  await expect(page.locator('.editor-header [role=status]')).toHaveText('Saved');
  expect(await copyScene(page)).toMatchObject([{ type: 'rectangle', boundElements: [] }]);
  await page.getByRole('button', { name: 'Back to notes' }).click();
  await page.getByRole('searchbox').fill('проверить');
  await expect(page.getByRole('button', { name: 'Destination', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  expect(await copyScene(page)).toMatchObject([...remaining, { type: 'rectangle', boundElements: [] }]);
}

export async function checkWholeCut(page: Page, read: ReadScene) {
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+x');
  await expect.poll(read).toEqual([]);
  expect(await copied(page)).toHaveLength(4);
  await paste(page);
  await expect.poll(read).toHaveLength(4);
  const [from, to, arrow, caption] = await read();
  expect(from.boundElements).toEqual([{ type: 'arrow', id: arrow.id }]);
  expect(to.boundElements).toEqual(from.boundElements);
  expect(arrow).toMatchObject({
    startBinding: { elementId: from.id }, endBinding: { elementId: to.id },
    boundElements: [{ type: 'text', id: caption.id }],
  });
  expect(caption).toMatchObject({ containerId: arrow.id, text: 'Проверить' });
}