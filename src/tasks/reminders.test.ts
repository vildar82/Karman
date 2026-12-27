import { afterEach, expect, it, vi } from 'vitest';
import { database } from '../../trial/testDatabase';
import { tasks } from '../../trial/backend/lib/tasks';
import { newFields } from '../../trial/backend/lib/taskModel';
import { deliver } from '../../trial/backend/lib/reminders';

const at = Date.UTC(2030, 0, 1);
const id = crypto.randomUUID();
const planned = { action: 'create', id, title: 'Test', dueAt: at, reminder: { at, language: 'ru' } } as const;
const setup = async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(at - 60000);
  const db = database();
  await tasks(db, 7, planned);
  return { db, now, send: vi.fn(async (_message: unknown) => true) };
};
afterEach(() => { vi.restoreAllMocks(); });

it('skips a missed reminder without losing its lead or inheriting the original delivery claim', async () => {
  const { db, now, send } = await setup();
  const task = crypto.randomUUID();
  const day = 86400000;
  const repeat = { unit: 'day', interval: 1, zone: 'UTC' } as const;
  await tasks(db, 7, { ...planned, id: task, dueAt: at + day, repeat });
  now.mockReturnValue(at);
  await deliver(db, send);
  send.mockClear();
  const finish = async (id: string) => {
    const result = await tasks(db, 7, { action: 'edit', id, revision: 1, operation: crypto.randomUUID(),
      fields: { ...newFields(), title: 'Test', status: 'archive', proof: 'Done' } });
    if (!result || !('ok' in result) || !result.ok) throw Error('Archive failed');
    return result.card!.nextId!;
  };
  now.mockReturnValue(at + day + 60000);
  const next = await finish(task);
  await deliver(db, send);
  expect(send).not.toHaveBeenCalled();
  const third = await finish(next);
  now.mockReturnValue(at + 2 * day);
  await Promise.all([deliver(db, send), deliver(db, send)]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(await tasks(db, 7, { action: 'read', id: third })).toMatchObject({ delivery: 'sent' });
});

it('claims once across concurrent ticks and sends only opted-in owner cards', async () => {
  const { db, now, send } = await setup();
  await tasks(db, 8, { ...planned, reminder: undefined });
  await tasks(db, 9, { ...planned, reminder: { at, language: 'en' } });
  await deliver(db, send);
  expect(send).not.toHaveBeenCalled();
  now.mockReturnValue(at + 70000);
  await Promise.all([deliver(db, send), deliver(db, send)]);
  await tasks(db, 7, { action: 'edit', id, revision: 1, operation: crypto.randomUUID(),
    fields: { ...newFields(), title: 'Edited' } });
  await deliver(db, send);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ chat_id: 7, text: expect.stringContaining('Задача'),
    reply_markup: { inline_keyboard: [[{ text: 'Открыть задачу',
      url: 'https://t.me/karman_notes_bot?startapp=task_' + id }]] } }));
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ chat_id: 9, text: expect.stringContaining('Task') }));
});

it('observes flood control, retries transient rejection once per tick and records success', async () => {
  const { db, now, send } = await setup();
  send.mockRejectedValueOnce({ code: 429, parameters: { retry_after: 185 } }).mockRejectedValueOnce({ code: 503 });
  now.mockReturnValue(at);
  await deliver(db, send);
  now.mockReturnValue(at + 184999);
  await deliver(db, send);
  expect(send).toHaveBeenCalledTimes(1);
  now.mockReturnValue(at + 185000);
  await Promise.all([deliver(db, send), deliver(db, send)]);
  expect(send).toHaveBeenCalledTimes(2);
  expect(await tasks(db, 7, { action: 'read', id })).toMatchObject({ delivery: 'retry' });
  now.mockReturnValue(at + 305000);
  await deliver(db, send);
  expect(send).toHaveBeenCalledTimes(3);
  expect(await tasks(db, 7, { action: 'read', id })).toMatchObject({ delivery: 'sent' });
});

it.each([[{ code: 403 }, 'failed'], [Error('response lost'), 'unknown']] as const)(
  'does not resend after %j', async (error, delivery) => {
    const { db, now, send } = await setup();
    send.mockRejectedValueOnce(error);
    now.mockReturnValue(at);
    await deliver(db, send);
    now.mockReturnValue(at + 86400000);
    await deliver(db, send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await tasks(db, 7, { action: 'read', id })).toMatchObject({ delivery });
  });

it('a cancellation or reschedule between selection and claim wins', async () => {
  const { db, now, send } = await setup();
  const later = at + 3600000;
  const edited = { action: 'edit', id, operation: crypto.randomUUID(), revision: 1,
    fields: { ...newFields(), title: 'Moved', dueAt: later, reminder: { at: later, language: 'en' } } } as const;
  now.mockReturnValue(at);
  await deliver({ ...db, async all(sql, params) {
    const selected = await db.all(sql, params);
    await tasks(db, 7, edited);
    return selected;
  } }, send);
  expect(send).not.toHaveBeenCalled();
  send.mockRejectedValueOnce({ code: 429 });
  now.mockReturnValue(later);
  await deliver(db, send);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining('Moved') }));
  await tasks(db, 7, { ...edited, operation: crypto.randomUUID(), revision: 2,
    fields: { ...edited.fields, reminder: null } });
  now.mockReturnValue(later + 60000);
  await deliver(db, send);
  expect(send).toHaveBeenCalledTimes(1);
});

it.each(['trash', 'archive'])('suppresses elapsed reminders after returning from %s', async place => {
  const { db, now, send } = await setup();
  const target = (revision: number) => ({ id, revision, operation: crypto.randomUUID() });
  const fields = { ...newFields(), title: 'Test' };
  await tasks(db, 7, place === 'trash' ? { ...target(1), action: 'delete' } :
    { ...target(1), action: 'edit', fields: { ...fields, status: 'archive', proof: 'Done' } });
  now.mockReturnValue(at);
  await deliver(db, send);
  await tasks(db, 7, place === 'trash' ? { ...target(2), action: 'restore' } :
    { ...target(2), action: 'edit', fields });
  await deliver(db, send);
  expect(send).not.toHaveBeenCalled();
  expect(await tasks(db, 7, { action: 'read', id })).toMatchObject({ dueAt: at, status: 'inbox', revision: 3 });
});

it('rejects past, malformed or owner-directed reminders before storing anything', async () => {
  const { db } = await setup();
  for (const reminder of [{ ...planned.reminder, at: at - 60000 }, { ...planned.reminder, at: at + 60000 },
    { ...planned.reminder, owner: 8 }, { ...planned.reminder, at: at - 1 }]) {
    expect(await tasks(db, 8, { ...planned, reminder })).toEqual({ ok: false, error: 'invalid' });
  }
  expect(await tasks(db, 8, { action: 'read', id })).toBeNull();
});