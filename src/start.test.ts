/// <reference path="../trial/backend/sdk.d.ts" />
import { beforeEach, expect, test, vi } from 'vitest';
import { api } from 'sdk';
import message from '../trial/backend/handlers/message';

vi.mock('sdk', () => ({ api: { sendMessage: vi.fn() } }));

const send = vi.mocked(api.sendMessage);
const chat = { id: 123 };

beforeEach(() => { send.mockClear(); });

test.each([
  ['/start', 'ru', 'Открыть Карман', 'покажи превью без записи'],
  ['/start example', 'en', 'Open Karman', 'preview without saving'],
  ['/start@Karman_Notes_Bot example', 'ru-RU', 'Открыть Карман', 'покажи превью без записи'],
  ['/start@karman_notes_bot', undefined, 'Open Karman', 'preview without saving'],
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
  expect(payload.text).toContain('Telegram CLI (tgcloud)');
  expect(payload.text).not.toContain('example');
});

test.each([undefined, 'hello', '/help', '/starter', 'say /start', '/start@another_bot'])(
  'ignores unrelated messages (%s)', async text => {
    await message({ chat, text });
    expect(send).not.toHaveBeenCalled();
  });