import { api } from 'sdk';

type Message = {
  chat: { id: number };
  from?: { language_code?: string };
  text?: string;
};

const ru = {
  open: 'Открыть Карман',
  text: `Привет! В Кармане можно рисовать, вести заметки и планировать задачи.

• Нажмите «Создать заметку», добавьте текст или рисунок и дождитесь «Сохранено».
• Откройте «Задачи» → «+ Задача». Чтобы связать задачу с заметкой, откройте в заметке «Задачи» → «Привязать задачу».
• Ищите заметки по названию и тексту, а задачи — по номеру, названию или проекту.
• Удалённое можно вернуть из корзины в течение 30 дней.

Как работать с агентом
У владельца должен быть отдельно настроен агент с навыком karman и Telegram CLI (tgcloud).
Пишите агенту в личном чате. Этот бот сам запросы к заметкам не выполняет.

«Прочитай заметку „Двор“».
«Создай задачу „Купить семена“».
«Нарисуй схему двора и покажи превью без записи».
Если всё подходит — «Добавь эту схему в заметку „Двор“».`,
};

const en = {
  open: 'Open Karman',
  text: `Welcome to Karman! Draw, take notes and plan tasks.

• Tap “Create note”, add text or a drawing and wait for “Saved”.
• Open “Tasks” → “+ Task”. To link a task, open “Tasks” → “Link task” inside a note.
• Search notes by title or text and tasks by number, title or project.
• Restore deleted items from Trash within 30 days.

Working with an agent
The owner needs a separately configured agent with the karman skill and Telegram CLI (tgcloud).
Message that agent privately. This bot does not process requests about your notes.

“Read the Courtyard note.”
“Create a task to buy seeds.”
“Draw a courtyard plan and show a preview without saving.”
If it looks right, ask “Add this plan to the Courtyard note.”`,
};

export default async function message(input: Message) {
  if (!/^\/start(?:@karman_notes_bot)?(?:\s|$)/i.test(input.text ?? '')) return;
  const copy = /^ru(?:-|$)/i.test(input.from?.language_code ?? '') ? ru : en;
  await api.sendMessage({
    chat_id: input.chat.id,
    text: copy.text,
    reply_markup: { inline_keyboard: [[{ text: copy.open, url: 'https://t.me/karman_notes_bot?startapp' }]] },
  });
}