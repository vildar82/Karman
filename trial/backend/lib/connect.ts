import { api } from 'sdk';

const skill = 'https://github.com/vildar82/Karman/tree/42b3c17c446a7adaf77fdce7696b36b23e01496b/skills/karman-personal';

export function connectButton(ru: boolean) {
  return { text: ru ? 'Подключить AI-агента' : 'Connect an AI agent', callback_data: 'connect' };
}

export function agentPrompt(ru: boolean) {
  return ru
    ? 'Установи или обнови навык ' + skill +
      ' и помоги подключить Карман. Не проси токен в чате. Проверь доступ только через ping.'
    : 'Install or update the skill at ' + skill +
      ' and help me connect Karman. Never ask for tokens in chat. Only run ping to check access.';
}

export function instructions(ru: boolean) {
  const prompt = agentPrompt(ru);
  const steps = ru ? [
    'Как подключить AI-агента',
    '1. Выберите или создайте отдельного бота в /agents. Не запускайте его и не подключайте к другим сервисам.',
    '2. Откройте своего бота в мини-приложении @BotFather. Включите Bot-to-Bot в настройках. '
      + 'Сверьте имя и ID в /agents и нажмите «Разрешить». Владелец токена сможет читать и менять заметки и задачи.',
    '3. Скопируйте инструкцию ниже и отправьте её агенту с поддержкой навыков и Node.js 22+.',
    '4. Укажите ID из /agents в KARMAN_PERSONAL_ID. Возьмите API Token из карточки этого бота в @BotFather '
      + 'и добавьте как секрет KARMAN_PERSONAL_TOKEN в среду агента. Не вставляйте токен в чат. '
      + 'Если токен недоступен, остановитесь. Не перевыпускайте его ради подключения.',
    'После проверки попробуйте «Покажи схему Идея → План без записи». Отозвать доступ можно в /agents.',
  ] : [
    'Connect an AI agent',
    '1. Select or create a dedicated bot in /agents. Do not start it or connect it to other services.',
    '2. Select your bot in the @BotFather Mini App and enable Bot-to-Bot in settings. '
      + 'Check its name and ID in /agents and grant access. Token holders can read and edit your notes and tasks.',
    '3. Copy the prompt below into an agent that supports skills and Node.js 22+.',
    '4. Set KARMAN_PERSONAL_ID to the ID from /agents. Find API Token on this bot’s page in @BotFather '
      + 'and store it as KARMAN_PERSONAL_TOKEN in the agent’s secret manager. Never paste tokens in chat. '
      + 'If the token is unavailable, stop. Do not regenerate it for setup.',
    'After the check, try “Preview an Idea → Plan diagram without saving.” Revoke access in /agents.',
  ];
  return {
    text: [...steps, prompt].join('\n\n'),
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [
      [{ text: ru ? 'Скопировать для агента' : 'Copy prompt', copy_text: { text: prompt } }],
      [{ text: ru ? 'Навык со схемами на GitHub' : 'Skill with diagrams on GitHub', url: skill }],
    ] },
  };
}

export async function sendInstructions(owner: number, language?: string) {
  await api.sendMessage({ chat_id: owner, ...instructions(/^ru(?:-|$)/i.test(language ?? '')) });
}
