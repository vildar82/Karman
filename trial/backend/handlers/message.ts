import { api, db } from 'sdk';
import { agentReply, directSender, type Message } from '../lib/agent.js';
import { sendMenu } from '../lib/agentMenu.js';
import { connectButton } from '../lib/connect.js';
import { chatTask } from '../lib/chatTask.js';

const ru = {
  open: 'Открыть Карман',
  text: `Привет! В Кармане можно рисовать, вести заметки и планировать задачи.

Отправьте боту личное сообщение, чтобы добавить задачу во «Входящие».
Первая строка — название, остальные — описание в Markdown.
В ответе можно открыть задачу или убрать её в корзину. Не отправляйте токены и пароли.

• Нажмите «Создать заметку», добавьте текст или рисунок и дождитесь «Сохранено».
• Откройте «Задачи» → «+ Задача». Чтобы связать задачу с заметкой, откройте в заметке «Задачи» → «Привязать задачу».
• Ищите заметки по названию и тексту, а задачи — по номеру, названию или проекту.
• Чтобы добавить фото или документ, откройте запись и нажмите «Вложения».
• Удалённое можно вернуть из корзины в течение 30 дней.

Как работать с агентом
Для персонального бота откройте /agents. Команды давайте своему агенту.
Telegram CLI (tgcloud) нужен только администратору Кармана.

«Прочитай заметку „Двор“».
«Создай задачу „Купить семена“».
«Найди заметки про сад».
«Добавь в заметку „Двор“ список растений».`,
};

const en = {
  open: 'Open Karman',
  text: `Welcome to Karman! Draw, take notes and plan tasks.

Send a private text message to add a task to Inbox. The first line is the title and the rest is a Markdown description.
Use the reply to open the task or move it to Trash. Never send tokens or passwords here.

• Tap “Create note”, add text or a drawing and wait for “Saved”.
• Open “Tasks” → “+ Task”. To link a task, open “Tasks” → “Link task” inside a note.
• Search notes by title or text and tasks by number, title or project.
• To add a photo or document, open the saved entry and tap Attachments.
• Restore deleted items from Trash within 30 days.

Working with an agent
Use /agents to manage your personal bot. Give instructions to your agent.
Only the Karman administrator needs Telegram CLI (tgcloud).

“Read the Courtyard note.”
“Create a task to buy seeds.”
“Find my garden notes.”
“Append a plant list to the Courtyard note.”`,
};

export default async function message(input: Message) {
  if (typeof input.text !== 'string' || !input.text.trim()) return;
  if (input.from?.is_bot && (!input.text.startsWith('/k ') || input.from.id === (await api.getMe({})).id)) return;
  if (/^\/agents(?:@karman_notes_bot)?\s*$/i.test(input.text)) {
    const owner = directSender(input);
    if (owner && input.from?.is_bot === false) {
      await sendMenu(owner, /^ru(?:-|$)/i.test(input.from.language_code ?? ''));
    }
    return;
  }
  if (/^\/(allow|revoke|k)(?:\s|$)/.test(input.text)) {
    const text = await agentReply(db, input);
    if (text) await api.sendMessage({
      chat_id: input.chat.id, text, protect_content: input.from?.is_bot === true, link_preview_options: { is_disabled: true },
    });
    return;
  }
  const copy = /^ru(?:-|$)/i.test(input.from?.language_code ?? '') ? ru : en;
  if (!/^\/start(?:@karman_notes_bot)?(?:\s|$)/i.test(input.text)) {
    return chatTask(db, reply => api.sendMessage(reply), input, copy === ru);
  }
  await api.sendMessage({
    chat_id: input.chat.id,
    text: copy.text,
    reply_markup: { inline_keyboard: [
      [{ text: copy.open, url: 'https://t.me/karman_notes_bot?startapp' }],
      ...(input.chat.type === 'private' && input.from?.is_bot === false ? [[connectButton(copy === ru)]] : []),
    ] },
  });
}