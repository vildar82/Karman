/// <reference path="../trial/backend/sdk.d.ts" />
import { beforeEach, expect, test, vi } from 'vitest';
import { api, db } from 'sdk';
import message from '../trial/backend/handlers/message';
import callback from '../trial/backend/handlers/callback_query';
import { instructions } from '../trial/backend/lib/connect';
import { trash } from '../trial/backend/lib/trash';
import { tasks } from '../trial/backend/lib/tasks';
import type { Board } from '../trial/backend/lib/taskModel';
import { database } from '../trial/testDatabase';

vi.mock('sdk', () => ({ db: {}, api: { sendMessage: vi.fn(), answerCallbackQuery: vi.fn(async () => true),
  editMessageText: vi.fn(async () => true) } }));

const send = vi.mocked(api.sendMessage);
const from = { id: 7, is_bot: false, language_code: 'ru-RU' };
const chat = { type: 'private', id: from.id };
const input = { chat, from, message_id: 42, text: 'Сад\n\n- **Посадить** дуб  \n  - Полить\n' };
const board = (owner = from.id) => tasks(db, owner, { action: 'board' }) as Promise<Board>;

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(db, database());
});

test('a private message creates one Inbox task and links the exact card even on concurrent delivery', async () => {
  await Promise.all([message(input), message(input)]);
  await message(input);
  const rows = (await board()).tasks;
  expect(rows).toMatchObject([{ title: 'Сад', status: 'inbox', number: 1, revision: 1 }]);
  const id = rows[0].id;
  expect(await tasks(db, from.id, { action: 'read', id })).toMatchObject({
    description: '\n- **Посадить** дуб  \n  - Полить\n',
  });
  expect(send).toHaveBeenCalledTimes(1);
  const answer = send.mock.calls[0][0];
  expect(answer.text).toContain('#1');
  expect(answer.reply_markup!.inline_keyboard[0][0]).toEqual({
    text: 'Открыть задачу', url: 'https://t.me/karman_notes_bot?startapp=task_' + id,
  });
});

test('failed confirmation can be retried without another write to the task', async () => {
  send.mockRejectedValueOnce(Error('offline'));
  await expect(message(input)).rejects.toThrow('offline');
  const [saved] = (await board()).tasks;
  expect(saved).toMatchObject({ number: 1, revision: 1 });
  await message(input);
  expect((await board()).tasks).toEqual([saved]);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
});

test('identical new messages are independent, including a matching message ID in another chat', async () => {
  await message(input);
  await message({ ...input, message_id: 43 });
  await message({ ...input, from: { ...from, id: 8 }, chat: { ...chat, id: 8 } });
  const rows = (await board()).tasks;
  expect(rows).toHaveLength(2);
  const [other] = (await board(8)).tasks;
  expect(other.number).toBe(1);
  expect(rows.map(row => row.id)).not.toContain(other.id);
});

test('long English first line retains the whole source and a Unicode-safe preview', async () => {
  const text = 'a'.repeat(198) + '🌱' + 'b'.repeat(3896);
  await message({ ...input, text, from: { ...from, language_code: 'en' } });
  const [row] = (await board()).tasks;
  expect(row.title).toEqual('a'.repeat(198) + '…');
  expect(await tasks(db, from.id, { action: 'read', id: row.id })).toMatchObject({ description: text });
  expect(send.mock.calls[0][0]).toMatchObject({
    text: expect.stringMatching(/Task #1.*Inbox.*description/),
    reply_markup: { inline_keyboard: [[{ text: 'Open task' }], [{ text: 'Move to Trash' }]] },
  });
});

test('ordinary punctuation and password-related tasks remain usable', async () => {
  await message({ ...input, text: 'Shopping!\nChange password\nСменить пароль\nhttps://example.org/1?view=2' });
  expect((await board()).tasks).toMatchObject([{ title: 'Shopping!' }]);
});

test('an oversized description is rejected explicitly without saving a partial message', async () => {
  await message({ ...input, text: 'Дом\n' + 'а'.repeat(16001) });
  expect((await board()).tasks).toHaveLength(0);
  expect(send.mock.calls[0][0].text).toContain('не создана');
});

test('only direct, ordinary human text can create a card', async () => {
  for (const change of [
    { from: undefined }, { from: { id: 7 } }, { from: { ...from, is_bot: true } },
    { chat: { ...chat, id: 8 } }, { chat: { ...chat, type: 'group' } }, { message_id: 0 },
    { via_bot: {} }, { forward_origin: {} }, { sender_chat: {} }, { guest_query_id: 'x' },
    { business_connection_id: 'x' }, { sender_business_bot: {} }, { is_from_offline: true },
    { text: '   /unknown' }, { text: '/start@other' }, { text: '  \n' },
    { text: undefined, photo: [], caption: 'image' }, { text: undefined, pinned_message: input },
    { web_app_data: {} }, { rich_message: {} }, { document: {} }, { edit_date: 33 }, { voice: {} },
  ]) await message({ ...input, ...change });
  expect(send).not.toHaveBeenCalled();
  expect((await board()).tasks).toHaveLength(0);
});

test.each(['ru', 'en'])('suspected credentials stay out of storage and answers (%s)', async language_code => {
  const example = '123456789:' + 'a'.repeat(35);
  for (const text of [
    example, 'Setup\n' + example, 'KARMAN_PERSONAL_TOKEN=synthetic', 'Пароль: тест', 'password hunter2',
    'bot_token="test"', 'Authorization: Bearer synthetic', 'AbcD12$!xy', 'ghp_' + 'X'.repeat(36),
    'Проверить доступ\nhttps://example.org/?api_key=synthetic', '/agents ' + example,
    'https://user:synthetic@example.org', 'Passw0rd!', 'KARMAN_PERSONAL_TOKEN synthetic',
    'Open https://t.me/karman_notes_bot?startapp=share_' + 'a'.repeat(64),
    'MySecret1234', 'Ключ API: тест', 'Пример\n' + 'a1b2'.repeat(8), 'password123', 'P@ssword!',
    'Проверить\nпароль — пример', 'KARMAN_PERSONAL_TOKEN\nsynthetic', 'токен бота: пример',
  ]) {
    send.mockClear();
    await message({ ...input, text, from: { ...from, language_code } });
    expect(send).toHaveBeenCalledTimes(1);
    const answer = send.mock.calls[0][0];
    expect(JSON.stringify(answer)).not.toContain(text);
    expect(JSON.stringify(answer)).not.toMatch(/synthetic|пример|hunter2|123456789/);
    expect(answer.text).toContain(language_code === 'ru' ? 'не создана' : 'not created');
    expect(answer.reply_markup!.inline_keyboard[0][0]).toMatchObject({ callback_data: 'connect' });
  }
  expect((await board()).tasks).toHaveLength(0);
});

test.each([true, false])('a copied setup prompt belongs with the agent, not in Inbox (%s)', async ru => {
  const guide = instructions(ru);
  const button = guide.reply_markup.inline_keyboard[0][0];
  if (!('copy_text' in button)) throw Error('Missing prompt');
  await message({ ...input, text: button.copy_text.text, from: { ...from, language_code: ru ? 'ru' : 'en' } });
  expect((await board()).tasks).toHaveLength(0);
  expect(send.mock.calls[0][0].text).toContain(ru ? 'агенту' : 'your agent');
});

async function confirmation() {
  await message(input);
  const reply_markup = send.mock.calls[0][0].reply_markup!;
  const button = reply_markup.inline_keyboard[1][0];
  if (!('callback_data' in button)) throw Error('Missing undo');
  return { id: 'query', from, data: button.callback_data, message: {
    chat, date: 1, message_id: 43, from: { id: 9116516595 }, reply_markup,
  } };
}

test('undo moves just the confirmed task to Trash, even when repeated or redelivered', async () => {
  const query = await confirmation();
  const [row] = (await board()).tasks;
  await message({ ...input, message_id: 44 });
  const [second] = (await board()).tasks;
  await callback({ ...query, data: 'trash:' + second.id });
  await callback({ ...query, from: { ...from, id: 8 } });
  expect((await board()).tasks).toHaveLength(2);
  await callback(query);
  await callback(query);
  await message(input);
  expect((await board()).tasks).toEqual([second]);
  expect(await trash(db, from.id)).toMatchObject([{ id: row.id, revision: 2 }]);
  expect(api.editMessageText).toHaveBeenCalledWith(expect.objectContaining({
    text: expect.stringContaining('корзин'),
  }));
  await tasks(db, from.id, { action: 'restore', id: row.id, revision: 2, operation: crypto.randomUUID() });
  await callback(query);
  expect((await board()).tasks).toHaveLength(2);
});

test('a stale confirmation cannot trash a subsequent edit', async () => {
  const query = await confirmation();
  const [row] = (await board()).tasks;
  const fields = { ...row, title: 'Edit', description: '', milestones: [], proof: '' };
  await tasks(db, from.id, { action: 'edit', id: row.id, revision: 1, operation: crypto.randomUUID(), fields });
  await callback(query);
  expect((await board()).tasks).toMatchObject([{ title: 'Edit', revision: 2 }]);
  expect(api.editMessageText).not.toHaveBeenCalled();
});