/// <reference path="../trial/backend/sdk.d.ts" />
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, expect, test, vi } from 'vitest';
import { db } from 'sdk';
import managedBot from '../trial/backend/handlers/managed_bot';

vi.mock('sdk', () => ({ db: { run: vi.fn() } }));

const user = { id: 6000000001, is_bot: false };
const bot = { id: 7000000002, is_bot: true };
const event = { user, bot };
const sql = new DatabaseSync(':memory:');
sql.exec('CREATE TABLE managed_bots(bot INTEGER PRIMARY KEY, creator INTEGER NOT NULL, disputed INTEGER NOT NULL, permission INTEGER)');

beforeEach(() => {
  sql.exec('DELETE FROM managed_bots');
  vi.mocked(db.run).mockClear().mockImplementation(async (query, params) => ({
    rowsAffected: Number(sql.prepare(query).run(params).changes),
  }));
});

function deliver(payload: Parameters<typeof managedBot>[0]) {
  return managedBot(payload, { update: { managed_bot: payload } });
}

test('repeated delivery stores one pair without credentials', async () => {
  await deliver(event);
  await deliver(event);
  expect(sql.prepare('SELECT * FROM managed_bots').all()).toEqual([
    { bot: bot.id, creator: user.id, permission: null, disputed: 0 },
  ]);
  expect(sql.prepare('SELECT changes() AS writes').get()).toEqual({ writes: 0 });
});

test('conflicting ownership permanently flags the first pair without transferring it', async () => {
  await deliver(event);
  await deliver({ user: { ...user, id: 42 }, bot });
  await deliver(event);
  expect(sql.prepare('SELECT * FROM managed_bots').all()).toEqual([
    { bot: bot.id, creator: user.id, permission: null, disputed: 1 },
  ]);
});

test('requires the matching managed_bot update', async () => {
  await managedBot(event, { update: {} });
  await managedBot(event, { update: { managed_bot: { user, bot: { ...bot, id: 1 } } } });
  expect(db.run).not.toHaveBeenCalled();
});

test.each([
  {},
  { user: bot, bot },
  { user, bot: user },
  { user, bot: { ...bot, id: user.id } },
  { user, bot: { ...bot, id: 0 } },
  { user: { ...user, id: 2 ** 53 }, bot },
])('rejects malformed registration %#', async payload => {
  await deliver(payload);
  expect(db.run).not.toHaveBeenCalled();
});
