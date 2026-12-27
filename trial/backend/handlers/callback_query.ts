import { api, db } from 'sdk';
import { sendInstructions } from '../lib/connect.js';
import { sendMenu } from '../lib/agentMenu.js';
import { tasks } from '../lib/tasks.js';
import { isId, type Result } from '../lib/taskModel.js';

type Callback = {
  id: string;
  from: { id: number; is_bot: boolean; language_code?: string };
  data?: string;
  message?: {
    message_id: number;
    from?: { id: number };
    chat: { type: string; id: number };
    date: number;
    forward_origin?: unknown;
    business_connection_id?: string;
    reply_markup?: { inline_keyboard: { callback_data?: string; text: string }[][] };
  };
};

export default async function callback(query: Callback) {
  const answer = (text: string) => api.answerCallbackQuery({ callback_query_id: query.id, text });
  const owner = query.from?.id;
  const ru = /^ru(?:-|$)/i.test(query.from?.language_code ?? '');
  const stale = ru ? 'Кнопка устарела. Откройте /agents.' : 'Button expired. Open /agents.';
  const m = query.message;
  const match = /^agent:([1-9]\d{0,15}):(-?\d{1,16})$/.exec(query.data ?? '');
  if (!m?.date || m.from?.id !== 9116516595 || m.forward_origin || m.business_connection_id ||
      m.chat.type !== 'private' || m.chat.id !== owner || query.from.is_bot !== false ||
      !Number.isSafeInteger(owner) || owner <= 0 || !Number.isSafeInteger(m.message_id) || m.message_id <= 0) {
    await answer(ru ? 'Откройте /agents в личном чате с Карманом.' : 'Open /agents in a private chat with Karman.');
    return;
  }
  if (query.data === 'connect') {
    await api.answerCallbackQuery({ callback_query_id: query.id, text: '' }).catch(() => undefined);
    await sendInstructions(owner, query.from.language_code);
    return;
  }
  if (query.data?.startsWith('trash:')) {
    const id = query.data.slice(6);
    // The client supplies data. Only accept the button attached to this bot's actual confirmation.
    const attached = m.reply_markup?.inline_keyboard.flat().some(button => button.callback_data === query.data);
    const result = attached && isId(id)
      ? await tasks(db, owner, { action: 'delete', id, revision: 1, operation: id }) as Result : null;
    if (!result?.ok) {
      await answer(ru ? 'Кнопка устарела. Проверьте задачу в Кармане.' : 'Button expired. Check the task in Karman.');
      return;
    }
    const text = ru ? 'Задача в корзине. Восстановить можно в Кармане.' : 'Task in Trash. Restore it in Karman.';
    await answer(text).catch(() => undefined);
    await api.editMessageText({ chat_id: owner, message_id: m.message_id, text }).catch(() => undefined);
    return;
  }
  if (!match) {
    await answer(ru ? 'Откройте /agents.' : 'Open /agents.');
    return;
  }
  const bot = Number(match[1]);
  const previous = Number(match[2]);
  if (!Number.isSafeInteger(bot) || !Number.isSafeInteger(previous) || Math.abs(previous) >= m.message_id) {
    await answer(stale);
    return;
  }
  const allow = previous <= 0;
  // Each new menu has a fresh chat message ID, shared with the ordering used by /allow and /revoke.
  const result = await db.run(
    `UPDATE managed_bots SET permission = :decision
     WHERE creator = :owner AND bot = :bot AND disputed = 0 AND coalesce(permission, 0) = :previous`,
    { ':owner': owner, ':bot': bot, ':previous': previous, ':decision': allow ? m.message_id : -m.message_id });
  if (!result.rowsAffected) {
    await answer(stale);
    return;
  }
  const status = ru ? (allow ? 'Доступ открыт' : 'Доступ отозван') : (allow ? 'Access granted' : 'Access revoked');
  await answer(status).catch(() => undefined);
  await api.editMessageText({ chat_id: owner, message_id: m.message_id, text: status + ' · ' + bot })
    .catch(() => undefined);
  await sendMenu(owner, ru);
}
