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

export async function sendMenu(owner: number) {
  const entries = await db.all(
    'SELECT bot, permission FROM managed_bots WHERE creator = :owner AND disputed = 0 ORDER BY bot LIMIT 40',
    { ':owner': owner }) as Entry[];
  const rows = await Promise.all(entries.map(async ({ bot, permission }) => {
    const name = await label(bot);
    const enabled = (permission ?? 0) > 0;
    return {
      line: (enabled ? '🟢 ' : '🔴 ') + (name === String(bot) ? name : name + ' · ' + bot)
        + (enabled ? ' — доступ открыт' : ' — доступ закрыт'),
      button: {
        text: (enabled ? 'Отозвать доступ · ' : 'Разрешить · ') + name,
        callback_data: 'agent:' + bot + ':' + (permission ?? 0),
      },
    };
  }));
  await api.sendMessage({
    chat_id: owner,
    text: [
      'Персональные боты Кармана', '',
      ...(rows.length ? rows.map(r => r.line) : ['У вас пока нет персональных ботов.']),
      '', 'Разрешение даёт обладателю токена бота право читать и изменять все ваши активные заметки и задачи.',
      'Включите Bot-to-Bot в BotFather. Не отправляйте токен в чат.',
    ].join('\n'),
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [
      ...rows.map(r => [r.button]),
      [connectButton(true)],
      [{ text: 'Создать персонального бота', url: 'https://t.me/newbot/karman_notes_bot' }],
    ] },
  });
}
