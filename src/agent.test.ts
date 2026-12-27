/// <reference path="../trial/backend/sdk.d.ts" />
import { beforeEach, expect, test, vi } from 'vitest';
import { api, db } from 'sdk';
import message from '../trial/backend/handlers/message';
import callback from '../trial/backend/handlers/callback_query';
import managed from '../trial/backend/handlers/managed_bot';
import { database } from '../trial/testDatabase';
import { agentReply } from '../trial/backend/lib/agent';
import { note } from '../trial/backend/lib/note';
import { tasks } from '../trial/backend/lib/tasks';
import { backups } from '../trial/backend/lib/backups';
import type { Snapshot } from '../trial/backend/lib/archive';

vi.mock('sdk', () => ({ db: {}, api: { sendMessage: vi.fn(), getChat: vi.fn(),
  getMe: async () => ({ id: 23 }),
  answerCallbackQuery: vi.fn(async () => true), editMessageText: vi.fn(async () => true) } }));
const user = { id: 7, is_bot: false };
const bot = { id: 7000000001, is_bot: true };
const event = { user, bot };
const register = () => managed(event, { update: { managed_bot: event } });
const input = (text: string, from = user, message_id = 2) =>
  ({ chat: { id: from.id, type: 'private' }, from, text, message_id });
const allow = () => agentReply(db, input('/allow ' + bot.id));
async function run(op: string, args = {}, request = crypto.randomUUID()) {
  const reply = await agentReply(db, input('/k ' + JSON.stringify({ request, op, ...args }), bot));
  expect(reply).toMatch('K1 ' + request + ' ');
  expect(reply!.length).toBeLessThanOrEqual(4096);
  return JSON.parse(reply!.slice(40));
}
beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(api.getChat).mockResolvedValue({ id: bot.id, username: 'GardenBot' });
  Object.assign(db, database(true));
  await db.run('CREATE TABLE managed_bots(bot INTEGER PRIMARY KEY, creator INTEGER, disputed INTEGER, permission INTEGER)', {});
  await register();
});

test('only private direct messages and explicit grants from the creator work', async () => {
  const grant = input('/allow ' + bot.id);
  for (const change of [{ chat: { id: 7, type: 'group' } }, { forward_origin: {} },
    { via_bot: {} }, { business_connection_id: 'x' }, { chat: { type: 'private', id: 8 } }]) {
    expect(await agentReply(db, { ...grant, ...change })).toBeUndefined();
  }
  await agentReply(db, input(grant.text, { ...user, id: 8 }));
  expect(await run('notes')).toEqual({ error: 'denied' });
  await message(input('/agents'));
  expect(api.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ chat_id: 7,
    text: expect.stringContaining(String(bot.id)) }));
  await allow();
  expect((await run('notes')).data).toHaveLength(1);
  await agentReply(db, input('/revoke ' + bot.id, user, 4));
  await allow();
  expect(await run('notes')).toEqual({ error: 'denied' });
});

test('managed bot updates close an existing grant and ownership disputes block new grants', async () => {
  await allow();
  await register();
  expect(await run('tasks')).toEqual({ error: 'denied' });
  const changed = { user: { ...user, id: 8 }, bot };
  await managed(changed, { update: { managed_bot: changed } });
  await agentReply(db, input('/allow ' + bot.id, user, 5));
  expect(await run('tasks')).toEqual({ error: 'denied' });
});

test('agent cannot select owner or read foreign items, delete or overwrite a drawing', async () => {
  await allow();
  await note(db, 8, { action: 'put', id: 'foreign', title: 'private', revision: 0,
    content: '{"version":1,"elements":[]}' });
  expect(await run('notes', { owner: 8 })).toEqual({ error: 'invalid' });
  expect(await run('note-read', { key: 'note:foreign' })).toEqual({ error: 'missing' });
  expect(await run('note-delete', { key: 'first:sketch', revision: 6 })).toEqual({ error: 'invalid' });
  const edit = { key: 'first:sketch', revision: 6, text: 'Двор', title: 'План' };
  expect((await run('note-edit', edit)).revision).toBe(7);
  expect(await run('note-edit', edit)).toEqual({ error: 'conflict' });
  expect((await run('notes', { query: 'двор' })).data).toHaveLength(1);
  const row = await note(db, 7, { action: 'load' }) as { content: string };
  expect(JSON.parse(row.content).elements).toMatchObject([{ id: 'stroke' }, { text: 'Двор' }]);
});

test('attachments stay private during agent reads and survive agent edits', async () => {
  await allow();
  const id = crypto.randomUUID();
  await run('task-create', { fields: { title: 'Task' } }, id);
  const files = JSON.stringify([{ id: crypto.randomUUID(), name: 'private.txt',
    type: 'text/plain', size: 3, data: 'YWJj' }]);
  for (const table of ['trial_notes', 'task_cards']) {
    await db.run(`UPDATE ${table} SET files=:files WHERE owner=7`, { ':files': files });
  }
  const key = 'first:sketch';
  for (const result of [await run('task-read', { id }), await run('note-read', { key }),
    await run('tasks'), await run('notes')]) {
    expect(JSON.stringify(result)).not.toMatch(/private\.txt|YWJj/);
  }
  expect((await run('task-edit', { id, revision: 1, fields: { title: 'New' } })).revision).toBe(2);
  expect((await run('note-edit', { key, revision: 6, text: 'New' })).revision).toBe(7);
  for (const table of ['trial_notes', 'task_cards']) {
    expect(await db.get(`SELECT files FROM ${table} WHERE owner=7`, {})).toEqual({ files });
  }
});

test('create, link, edit, search and unlink with revision checks', async () => {
  await allow();
  const request = crypto.randomUUID();
  const { key } = await run('note-create', { title: 'Garden', text: 'tree' }, request);
  expect((await run('note-create', { title: 'Duplicate' }, request)).error).toBe('conflict');
  expect((await run('note-read', { key })).data.text).toBe('tree');
  const fields = { title: 'Plant', project: 'Home', description: 'oak' };
  const id = crypto.randomUUID();
  await run('task-create', { fields }, id);
  await run('task-create', { fields }, id);
  expect((await run('tasks', { query: 'home' })).data).toHaveLength(1);
  expect((await run('task-link', { id, revision: 1, key, noteRevision: 1 })).revision).toBe(2);
  expect((await run('task-edit', { id, revision: 1, fields })).error).toBe('conflict');
  expect((await run('task-edit', { id, revision: 2, fields: { status: 'doing' } })).revision).toBe(3);
  expect((await run('task-read', { id })).data).toMatchObject({ ...fields, status: 'doing', links: [{ key }] });
  expect((await run('task-unlink', { id, revision: 3, key, linkRevision: 2 })).revision).toBe(4);
  expect((await run('task-read', { id })).data.links).toEqual([]);
});

test('an agent can edit a deadline but cannot arm or silently move an owner reminder', async () => {
  await allow();
  const dueAt = Math.ceil(Date.now() / 60000) * 60000 + 3600000;
  const reminder = { at: dueAt, language: 'en' as const };
  const { id: created } = await run('task-create', { fields: { title: 'A', dueAt } });
  expect((await run('task-read', { id: created })).data.dueAt).toBe(dueAt);
  const id = crypto.randomUUID();
  await tasks(db, 7, { action: 'create', id, title: 'B', dueAt, reminder });
  const target = { id, revision: 1 };
  for (const fields of [{ reminder }, { dueAt: null }]) {
    expect(await run('task-edit', { ...target, fields })).toEqual({ error: 'invalid' });
  }
  await run('task-edit', { ...target, fields: { title: 'C' } });
  expect((await run('task-read', { id })).data).toMatchObject({ title: 'C', dueAt, reminder });
});

test('the personal bot schedules, completes and stops a series without exposing or copying files', async () => {
  await allow();
  const dueAt = Date.UTC(2032, 0, 4, 10);
  const repeat = { unit: 'week', interval: 2, zone: 'UTC', weekdays: [1, 3] };
  const { id } = await run('task-create', { fields: { title: 'Test', dueAt, repeat } });
  expect((await run('tasks')).data[0]).toMatchObject({ dueAt, repeat });
  const files = '[{"name":"test.txt"}]';
  await db.run('UPDATE task_cards SET files=:files WHERE owner=7', { ':files': files });
  expect((await run('task-edit', { id, revision: 1, fields: { status: 'archive' } })).error).toBe('invalid');
  const nextAt = Date.UTC(2032, 1, 3, 10);
  const { revision } = await run('task-edit', { id, revision: 1, fields: { repeat: { ...repeat, nextAt } } });
  const finish = { id, revision, fields: { status: 'archive', proof: 'Checked' } };
  const { nextId } = await run('task-edit', finish);
  expect((await run('task-edit', finish)).error).toBe('conflict');
  expect((await run('task-read', { id: nextId })).data).toMatchObject({ dueAt: nextAt, repeat, status: 'inbox' });
  expect(await db.all('SELECT files FROM task_cards WHERE owner=7 ORDER BY number', {}))
    .toEqual([{ files }, { files: null }]);
  expect((await run('task-edit', { id: nextId, revision: 1, fields: { repeat: null } })).revision).toBe(2);
  expect((await run('task-read', { id: nextId })).data).not.toHaveProperty('repeat');
});

const diagram = [
  ['rectangle', 'a', 0, 0, 160, 90, 'Идея', 20, '#e6f0ff', '#112233', 'left'],
  ['ellipse', 'b', 330, 0, 160, 90, 'План', 20, null, null, null],
  ['arrow', 'a', 'b', 'оценить', 16, null, null],
];

test('new diagrams, groups and bindings remain editable through append and the original text API', async () => {
  const request = crypto.randomUUID();
  const key = 'note:' + request;
  const create = { revision: 0, title: 'План', items: diagram };
  expect(await run('draw', create, request)).toEqual({ error: 'denied' });
  await allow();
  expect(await run('draw', create, request)).toMatchObject({ key, revision: 1 });
  expect(await run('draw', create, request)).toMatchObject({ key, revision: 1, replay: true });
  expect(await run('draw', { ...create, title: 'Changed' }, request)).toEqual({ error: 'conflict' });
  const read = async () => {
    const row = await note(db, user.id, { action: 'open', id: request }) as { content: string };
    return JSON.parse(row.content).elements;
  };
  const before = await read();
  const [a, label, b, , arrow, caption] = before;
  expect(a.groupIds).toHaveLength(1);
  expect(label).toMatchObject({ containerId: a.id, groupIds: a.groupIds, text: 'Идея' });
  expect(a.boundElements).toContainEqual({ type: 'arrow', id: arrow.id });
  expect(b.boundElements).toContainEqual({ type: 'arrow', id: arrow.id });
  expect(arrow).toMatchObject({ startBinding: { elementId: a.id }, endBinding: { elementId: b.id },
    boundElements: [{ type: 'text', id: caption.id }] });
  const append = { key, revision: 1, items: [
    ['diamond', 'a', 0, 0, 240, 120, 'Готово?', 18, null, null, 'left'],
    ['line', 0, 140, 240, 140, null, 'left'],
    ['text', 0, 150, 'Финиш', 16, null, null],
  ] };
  expect(await run('draw', append)).toMatchObject({ key, revision: 2 });
  expect(await run('note-edit', { key, revision: 2, text: 'Дальше' })).toMatchObject({ key, revision: 3 });
  const after = await read();
  expect(after.slice(0, before.length)).toEqual(before);
  expect(after[6].groupIds).toEqual(after[8].groupIds);
  expect(after[6].groupIds).not.toEqual(a.groupIds);
  expect((await run('note-read', { key })).data).toMatchObject({ title: 'План', revision: 3,
    text: 'Идея\nПлан\nоценить\nГотово?\nФиниш\nДальше' });
  expect((await run('notes', { query: 'готово?' })).data).toHaveLength(1);
});

test('draw rejects foreign keys, invalid geometry and oversized packets without partial writes', async () => {
  await allow();
  await note(db, 8, { action: 'put', id: 'other', title: 'A', revision: 0, content: '{"version":1,"elements":[]}' });
  expect(await run('draw', { key: 'note:other', revision: 1, items: diagram })).toEqual({ error: 'missing' });
  const create = { title: 'New', revision: 0, items: diagram };
  expect(await run('draw', { ...create, key: 'first:sketch' })).toEqual({ error: 'invalid' });
  expect(await run('draw', { ...create, elements: [] })).toEqual({ error: 'invalid' });
  for (const item of [
    diagram[0], ['ellipse', 'c', 0, 0, -10, 40, null, 20, null, null, null],
    ['line', 0, 0, 0, 0, null, null], ['text', 0, 0, 'A'.repeat(400), 72, null, null],
    ['arrow', 'a', 'not-found', null, 16, null, null], ['text', 0, 0, 'A'.repeat(4096), 12, null, null],
  ]) {
    expect(await run('draw', { ...create, items: [...diagram, item] })).toEqual({ error: 'invalid' });
  }
  expect((await run('notes')).data).toHaveLength(1);
});

test('draw appends once to the original sketch, retaining strokes, task anchors and backup compatibility', async () => {
  await allow();
  const stroke = { type: 'freedraw', id: 'pen', x: 5, y: 700, height: 100, points: [[0, 0], [0, 100]] };
  await note(db, 7, { action: 'save', id: 'sketch', revision: 6,
    content: JSON.stringify({ version: 1, elements: [stroke] }) });
  const key = 'first:sketch';
  const source = { key, revision: 7, element: 'pen' };
  const id = crypto.randomUUID();
  await tasks(db, 7, { action: 'create', id, title: 'Review', source });
  const request = crypto.randomUUID();
  const args = { key, revision: 7, items: diagram };
  expect(await run('draw', args, request)).toMatchObject({ key, revision: 8 });
  expect(await run('draw', args, request)).toMatchObject({ key, revision: 8, replay: true });
  expect(await run('draw', args)).toEqual({ error: 'conflict' });
  const row = await note(db, 7, { action: 'load' }) as { content: string };
  expect(row).toMatchObject({ id: 'sketch', title: null, revision: 8 });
  const elements = JSON.parse(row.content).elements;
  expect(elements).toHaveLength(7);
  expect(elements[0]).toEqual(stroke);
  expect(elements[1].y).toBeGreaterThanOrEqual(864);
  expect((await run('task-read', { id })).data.links).toEqual([{ ...source, revision: 1 }]);
  const snapshot = await backups(db, 7, { action: 'create', id: crypto.randomUUID() }) as Snapshot;
  await backups(db, 7, { ...snapshot, action: 'restore', language: 'ru' });
  const copy = await note(db, 7, { action: 'open', id: 'copy-' + snapshot.digest + '-0' });
  expect(copy).toMatchObject({ content: row.content });
});

test('long text can be read across bounded Telegram replies', async () => {
  await allow();
  const text = '🌱'.repeat(1800);
  const { key } = await run('note-create', { title: 'test', text });
  let offset = 0, value = '';
  do {
    const part = await run('note-read', { key, offset });
    value += part.part;
    offset = part.next;
  } while (offset);
  expect(JSON.parse(value).text).toBe(text);
});

function click(data: string, message_id: number, owner = user) {
  return callback({ id: 'query', data, from: owner, message: {
    date: 1, from: { id: 9116516595 }, message_id, chat: { id: owner.id, type: 'private' },
  } });
}

function latestButton() {
  const menu = vi.mocked(api.sendMessage).mock.calls.at(-1)![0];
  expect(menu.protect_content).toBeFalsy();
  const button = menu.reply_markup!.inline_keyboard[0][0];
  if (!('callback_data' in button)) throw Error('No access button');
  return button;
}

test('copyable menu grants and revokes once, never accepts old buttons or another owner', async () => {
  await message(input('/agents'));
  const grant = latestButton();
  expect(grant.text).toContain('Allow · @GardenBot');
  await click(grant.callback_data, 10, { ...user, id: 8 });
  expect((await run('tasks')).error).toBe('denied');
  await click(grant.callback_data, 10);
  expect((await run('tasks')).data).toEqual([]);
  const revoke = latestButton();
  expect(revoke.text).toContain('Revoke access · @GardenBot');
  await click(revoke.callback_data, 12);
  await click(grant.callback_data, 10);
  expect((await run('tasks')).error).toBe('denied');
  expect(api.editMessageText).toHaveBeenCalledTimes(2);
  await click(latestButton().callback_data, 14);
  expect((await run('tasks')).data).toEqual([]);
});

test('manual revocation invalidates a menu and failed name lookup falls back to ID', async () => {
  await allow();
  vi.mocked(api.getChat).mockRejectedValueOnce(Error('offline'));
  await message(input('/agents'));
  const button = latestButton();
  expect(button.text).toContain(String(bot.id));
  await agentReply(db, input('/revoke ' + bot.id, user, 11));
  await click(button.callback_data, 10);
  expect(api.editMessageText).not.toHaveBeenCalled();
  expect((await run('notes')).error).toBe('denied');
  await message(input('/k ' + JSON.stringify({ op: 'notes', request: crypto.randomUUID() }), bot));
  expect(vi.mocked(api.sendMessage).mock.calls.at(-1)![0].protect_content).toBe(true);
});

test.each(['ru', 'en'])('private onboarding provides a copyable skill prompt without granting access (%s)', async language_code => {
  const owner = { ...user, language_code };
  for (const command of ['/start', '/agents']) {
    await message(input(command, owner));
    const keys = vi.mocked(api.sendMessage).mock.calls.at(-1)![0].reply_markup!.inline_keyboard.flat();
    expect(keys).toContainEqual(expect.objectContaining({
      callback_data: 'connect', text: language_code === 'ru' ? 'Подключить AI-агента' : 'Connect an AI agent',
    }));
    if (command === '/agents') {
      expect(latestButton().text).toBe((language_code === 'ru' ? 'Разрешить' : 'Allow') + ' · @GardenBot');
    }
  }
  await click('connect', 11, owner);
  const info = vi.mocked(api.sendMessage).mock.calls.at(-1)![0];
  const [[copy], [link]] = info.reply_markup!.inline_keyboard;
  if (!('copy_text' in copy) || !('url' in link)) throw Error('missing prompt');
  expect(copy.copy_text.text.length).toBeLessThanOrEqual(256);
  expect(copy.copy_text.text).toContain(link.url);
  expect(info.text).toContain(copy.copy_text.text);
  expect(info.text).toContain('API Token');
  expect(info.text).toContain('KARMAN_PERSONAL_TOKEN');
  expect(link.url).toMatch(/^https:\/\/github\.com\/vildar82\/Karman\/tree\/[a-f0-9]{40}\/skills\/karman-personal$/);
  expect(info.protect_content).toBeFalsy();
  expect(await run('ping')).toEqual({ error: 'denied' });
  await allow();
  expect(await run('ping')).toEqual({ connected: true });
});
