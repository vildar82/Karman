import type { api } from 'sdk';
import type { Database } from './note.js';
import { directSender, type Message } from './agent.js';
import { sha256 } from './archive.js';
import { agentPrompt, connectButton } from './connect.js';
import { taskButton } from './reminders.js';
import { tasks } from './tasks.js';
import type { Result } from './taskModel.js';

const unsupported = [
  'edit_date', 'is_from_offline', 'sender_business_bot', 'is_paid_post', 'web_app_data', 'pinned_message',
  'rich_message', 'caption', 'media_group_id', 'document', 'photo', 'video', 'voice', 'audio', 'sticker',
  'animation', 'video_note', 'paid_media', 'story', 'poll', 'contact', 'location', 'dice', 'game',
];

// Inspect every line before deriving any persistent fields. Never quote a suspected credential.
function looksSensitive(text: string) {
  if (/share_[a-f0-9]{64}/i.test(text)) return true;
  if (/\d{5,16}:[\w-]{15,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|Bearer\s+\S+|:\/\/[^\s/:]+:[^\s/]+@/i.test(text))
    return true;
  if (/(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-|glpat-|eyJ)[\w-]{12,}/.test(text)) return true;
  if (/(?:token|токен|пароль|pass(?:word|wd)?|pwd|секрет|secret|api[ _-]?key|ключ api)["']?\s*[:=—]\s*\S/i.test(text))
    return true;
  if (/^\s*(?:мой |my )?(?:password|пароль|токен|token|api key|secret|[\w-]+_token)\s+\S/im.test(text)) return true;
  return text.split(/\r?\n/).some(line => {
    const value = line.trim();
    if (/^(?:password|пароль)\d+$/i.test(value)) return true;
    const mixedCase = /[A-Z]/.test(value) && /[a-z]/.test(value);
    if (/^[\w+/=-]{24,512}$/.test(value) && (/\d/.test(value) || mixedCase)) return true;
    if (!/^\S{8,128}$/.test(value) || value.includes('://') || !/[a-zа-я]/i.test(value)) return false;
    const symbols = value.match(/[!@#$%^&*?+=]/g)?.length ?? 0;
    if (!/\d/.test(value)) return mixedCase && symbols >= 2;
    return symbols > 0 || (mixedCase && /^[a-z0-9]+$/i.test(value));
  });
}

function fields(text: string) {
  const first = text.split(/\r?\n/, 1)[0];
  const title = first.trim();
  if (!title || title !== first || title.length > 200) {
    const preview = title || text.trim().split(/\r?\n/, 1)[0];
    const short = preview.slice(0, 199).replace(/[\uD800-\uDBFF]$/, '') + '…';
    return { title: preview.length > 200 ? short : preview, description: text, full: true };
  }
  return { title, description: text.slice(first.length).replace(/^\r?\n/, ''), full: false };
}

export async function chatTask(db: Database, send: typeof api.sendMessage, input: Message, ru: boolean) {
  const owner = directSender(input);
  const { message_id: messageId, text } = input;
  if (!owner || input.from?.is_bot !== false || !messageId || !text || unsupported.some(key => key in input)) return;
  if (text.trim() === agentPrompt(true) || text.trim() === agentPrompt(false)) {
    await send({ chat_id: owner, text: ru
      ? 'Отправьте эту инструкцию своему AI-агенту. Настройки доступны в /agents.'
      : 'Send these instructions to your agent. Open /agents for settings.' });
    return;
  }
  if (looksSensitive(text)) {
    await send({
      chat_id: owner, text: ru
        ? 'Задача не создана. Не отправляйте токены и пароли в чат. Для подключения откройте /agents.'
        : 'Task not created. Never send tokens or passwords in chat. Open /agents to connect your bot.',
      reply_markup: { inline_keyboard: [[connectButton(ru)]] },
    });
    return;
  }
  if (text.trimStart().startsWith('/')) return;
  // A stable UUID per private message uses the existing owner-scoped key, even after trash cleanup.
  const hash = await sha256('chat:' + owner + ':' + messageId);
  const id = hash.slice(0, 32).replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
  const { title, description, full } = fields(text);
  const result = await tasks(db, owner, { action: 'create', id, title, description }) as Result;
  if (!result.ok || !result.card) {
    if (!result.ok && result.error === 'invalid') {
      await send({ chat_id: owner, text: ru
        ? 'Задача не создана. Отправьте текст покороче.' : 'Task not created. Send a shorter message.' });
    }
    return;
  }

  // Claim the initial operation once. A failed send reopens it only while the card is untouched.
  const claim = (previous: string, next: string) => db.run(
    `UPDATE task_cards SET operation=:next
     WHERE owner=:owner AND id=:id AND revision=1 AND deleted=0 AND operation=:previous`,
    { ':owner': owner, ':id': id, ':next': next, ':previous': previous });
  if (!(await claim(id, 'chat-confirmation')).rowsAffected) return;
  const number = result.card.number;
  const saved = ru ? `Задача #${number} во «Входящих».` : `Task #${number} added to Inbox.`;
  const hint = ru ? 'Весь текст сохранён в описании.' : 'The full message is in the description.';
  try {
    await send({
      chat_id: owner, text: full ? saved + ' ' + hint : saved, protect_content: true,
      reply_markup: { inline_keyboard: [
        [taskButton(id, ru)],
        [{ text: ru ? 'В корзину' : 'Move to Trash', callback_data: 'trash:' + id }],
      ] },
    });
  } catch (error) {
    await claim('chat-confirmation', id);
    throw error;
  }
}