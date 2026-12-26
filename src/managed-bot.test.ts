import { expect, test, vi } from 'vitest';
import { creationLink, pairing } from '../experiments/managed-bot';

const user = { id: 11, is_bot: false };
const bot = { id: 22, is_bot: true };

function setup() {
  const session = pairing(user.id, 33);
  const manager = { getManagedBotToken: vi.fn(async () => 'synthetic') };
  const localAgent = { getMe: vi.fn(async (_token: string) => bot) };
  const approve = (owner = user.id, selected = bot.id) => session.approve(owner, selected, manager, localAgent);
  return { session, manager, localAgent, approve };
}

test('the creation link does not preselect a personal bot', () => {
  expect(creationLink()).toBe('https://t.me/newbot/karman_notes_bot');
});

test('only one explicit approval can fetch the selected child token', async () => {
  const { session, manager, localAgent, approve } = setup();
  session.managedBot({ user, bot });
  expect(await approve(99)).toBe(false);
  expect(await approve(user.id, 99)).toBe(false);
  expect(manager.getManagedBotToken).not.toHaveBeenCalled();
  expect(await Promise.all([approve(), approve()])).toEqual([true, false]);
  expect(manager.getManagedBotToken).toHaveBeenCalledExactlyOnceWith({ user_id: bot.id });
  expect(localAgent.getMe).toHaveBeenCalledExactlyOnceWith('synthetic');
});

test.each([
  { user: { ...user, id: 99 }, bot },
  { user, bot: { ...bot, is_bot: false } },
  { user, bot: { ...bot, id: 33 } },
])('untrusted pairing fails before credential lookup', async event => {
  const { session, manager, approve } = setup();
  session.managedBot(event);
  expect(await approve(user.id, event.bot.id)).toBe(false);
  expect(manager.getManagedBotToken).not.toHaveBeenCalled();
});

test('another update for the same child invalidates pending approval', async () => {
  const { session, manager, approve } = setup();
  session.managedBot({ user, bot });
  session.managedBot({ user: { ...user, id: 99 }, bot });
  expect(await approve()).toBe(false);
  expect(manager.getManagedBotToken).not.toHaveBeenCalled();
});

test('a mismatched getMe fails closed', async () => {
  const { session, localAgent, approve } = setup();
  session.managedBot({ user, bot });
  localAgent.getMe.mockResolvedValue({ ...bot, id: 99 });
  expect(await approve()).toBe(false);
});

test('ownership change during lookup prevents handoff', async () => {
  const { session, localAgent, approve } = setup();
  session.managedBot({ user, bot });
  const pending = approve();
  session.managedBot({ user: { ...user, id: 99 }, bot });
  expect(await pending).toBe(false);
  expect(localAgent.getMe).not.toHaveBeenCalled();
});
