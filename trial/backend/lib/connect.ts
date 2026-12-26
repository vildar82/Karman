import { api } from 'sdk';

const skill = 'https://github.com/vildar82/Karman/tree/51d7abfba3a698b3d9887c6a1144fc8549bc71a4/skills/karman-personal';

export function connectButton(ru: boolean) {
  return { text: ru ? 'Подключить AI-агента' : 'Connect an AI agent', callback_data: 'connect' };
}

export function instructions(ru: boolean) {
  const prompt = ru
    ? 'Установи навык ' + skill + ' и помоги подключить Карман. Не проси токен в чате. Проверь доступ только через ping.'
    : 'Install the skill at ' + skill + ' and help me connect Karman. Never ask for tokens in chat. Only run ping to check access.';
  const steps = ru ? [
    'Как подключить AI-агента',
    '1. В /agents выберите отдельного бота или создайте нового. В BotFather включите для него Bot-to-Bot.',
    '2. В /agents нажмите «Разрешить» рядом со своим ботом. Обладатель его токена сможет читать и менять ваши заметки и задачи.',
    '3. Скопируйте инструкцию ниже и отправьте её агенту с поддержкой навыков и Node.js 22+.',
    '4. В настройках среды агента укажите ID бота из /agents в KARMAN_PERSONAL_ID. Токен этого бота из BotFather добавьте как секрет KARMAN_PERSONAL_TOKEN. Не вставляйте токен в чат.',
    'После проверки попросите агента показать задачи. Отключить доступ можно в /agents.',
  ] : [
    'Connect an AI agent',
    '1. Select or create a dedicated bot in /agents. Enable Bot-to-Bot for it in BotFather.',
    '2. In /agents grant it access. Anyone with its token can read and edit your notes and tasks.',
    '3. Copy the prompt below into an agent that supports skills and Node.js 22+.',
    '4. Set KARMAN_PERSONAL_ID to the bot ID from /agents in the agent environment. Store its BotFather token as the secret KARMAN_PERSONAL_TOKEN. Never paste tokens in chat.',
    'After the check, ask your agent to list tasks. Revoke access in /agents.',
  ];
  return {
    text: [...steps, prompt].join('\n\n'),
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [
      [{ text: ru ? 'Скопировать для агента' : 'Copy prompt', copy_text: { text: prompt } }],
      [{ text: ru ? 'Открыть навык на GitHub' : 'View skill on GitHub', url: skill }],
    ] },
  };
}

export async function sendInstructions(owner: number, language?: string) {
  await api.sendMessage({ chat_id: owner, ...instructions(/^ru(?:-|$)/i.test(language ?? '')) });
}
