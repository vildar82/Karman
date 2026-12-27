import { api, db } from 'sdk';
import { connectButton } from './connect.js';

type Entry = { bot: number; permission: number | null };

async function label(bot: number) {
  try {
    const chat = await api.getChat({ chat_id: bot });
    if (chat.id === bot && chat.username && /^\w{1,32}$/.test(chat.username)) return '@' + chat.username;
  } catch {
    // A failed username lookup must not prevent revocation by ID.
  }
  return String(bot);
}

export async function sendMenu(owner: number, ru: boolean) {
  const copy = ru ? {
    title: 'Персональные боты Кармана', empty: 'У вас пока нет персональных ботов.',
    enabled: 'доступ открыт', disabled: 'доступ закрыт', revoke: 'Отозвать доступ', allow: 'Разрешить',
    warning: 'Разрешение даёт обладателю токена бота право читать и изменять все ваши активные заметки и задачи.',
    setup: 'Включите Bot-to-Bot в BotFather. Не отправляйте токен в чат.', create: 'Создать персонального бота',
  } : {
    title: 'Personal Karman bots', empty: 'You have no personal bots yet.',
    enabled: 'access granted', disabled: 'access denied', revoke: 'Revoke access', allow: 'Allow',
    warning: 'Granting access lets anyone with the bot token read and edit all your active notes and tasks.',
    setup: 'Enable Bot-to-Bot in BotFather. Never paste tokens in chat.', create: 'Create personal bot',
  };
  const entries = await db.all(
    'SELECT bot, permission FROM managed_bots WHERE creator = :owner AND disputed = 0 ORDER BY bot LIMIT 40',
    { ':owner': owner }) as Entry[];
  const rows = await Promise.all(entries.map(async ({ bot, permission }) => {
    const name = await label(bot);
    const enabled = (permission ?? 0) > 0;
    return {
      line: (enabled ? '🟢 ' : '🔴 ') + (name === String(bot) ? name : name + ' · ' + bot)
        + ' — ' + (enabled ? copy.enabled : copy.disabled),
      button: {
        text: (enabled ? copy.revoke : copy.allow) + ' · ' + name,
        callback_data: 'agent:' + bot + ':' + (permission ?? 0),
      },
    };
  }));
  await api.sendMessage({
    chat_id: owner,
    text: [
      copy.title, '', ...(rows.length ? rows.map(r => r.line) : [copy.empty]), '', copy.warning, copy.setup,
    ].join('\n'),
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [
      ...rows.map(r => [r.button]),
      [connectButton(ru)],
      [{ text: copy.create, url: 'https://t.me/newbot/karman_notes_bot' }],
    ] },
  });
}
