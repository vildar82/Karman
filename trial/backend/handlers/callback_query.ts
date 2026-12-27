import { api, db } from 'sdk';
import { sendInstructions } from '../lib/connect.js';
import { sendMenu } from '../lib/agentMenu.js';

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
