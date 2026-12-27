/// <reference path="../trial/backend/sdk.d.ts" />
import { beforeEach, expect, test, vi } from 'vitest';
import { api } from 'sdk';
import message from '../trial/backend/handlers/message';

vi.mock('sdk', () => ({ db: {}, api: { sendMessage: vi.fn(), getMe: async () => ({ id: 23 }) } }));

const send = vi.mocked(api.sendMessage);
const chat = { id: 123 };

beforeEach(() => { send.mockClear(); });

test('ignores bot echoes even when they look like commands', async () => {
  for (const text of ['/start', '/k {}']) {
    await message({ chat: { id: 23, type: 'private' }, text, from: { id: 23, is_bot: true }, message_id: 2 });
  }
  expect(send).not.toHaveBeenCalled();
});

test.each([
  ['/start', 'ru', 'Открыть Карман', 'Найди заметки про сад'],
  ['/start example', 'en', 'Open Karman', 'Find my garden notes'],
  ['/start@Karman_Notes_Bot example', 'ru-RU', 'Открыть Карман', 'Найди заметки про сад'],
  ['/start@karman_notes_bot', undefined, 'Open Karman', 'Find my garden notes'],
])('sends one plain guide and a Mini App link for %s', async (text, language_code, label, preview) => {
  await message({ chat, text, from: { language_code } });
  expect(send).toHaveBeenCalledTimes(1);
  const [payload] = send.mock.calls[0];
  expect(payload).toEqual({
    chat_id: chat.id,
    text: expect.stringContaining(preview),
    reply_markup: { inline_keyboard: [[{ text: label, url: 'https://t.me/karman_notes_bot?startapp' }]] },
  });
  expect(payload.text.length).toBeLessThan(1024);
  expect(payload.text).toContain(language_code?.startsWith('ru') ? 'Первая строка' : 'first line');
  expect(payload.text).toContain('Markdown');
  expect(payload.text).toContain('Telegram CLI (tgcloud)');
  expect(payload.text).not.toContain('example');
});

test.each([undefined, 'hello', '/help', '/starter', 'say /start', '/start@another_bot'])(
  'ignores unrelated messages (%s)', async text => {
    await message({ chat, text });
    expect(send).not.toHaveBeenCalled();
  });