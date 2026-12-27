/// <reference path="../trial/backend/sdk.d.ts" />
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { db } from 'sdk';
import endpoint from '../trial/backend/endpoints/sharing';
import { note } from '../trial/backend/lib/note';
import notesEndpoint from '../trial/backend/endpoints/note';
import tasksEndpoint from '../trial/backend/endpoints/tasks';
import filesEndpoint from '../trial/backend/endpoints/attachments';
import backupsEndpoint from '../trial/backend/endpoints/backups';
import { agentReply } from '../trial/backend/lib/agent';
import { tasks } from '../trial/backend/lib/tasks';
import { purgeExpiredOwners } from '../trial/backend/lib/maintenance';
import { partSize } from '../trial/backend/lib/file';
import { backups } from '../trial/backend/lib/backups';
import type { Page, Snapshot } from '../trial/backend/lib/archive';
import type { Board, Card, Result } from '../trial/backend/lib/taskModel';
import type { ShareRequest } from '../trial/backend/lib/sharing';
import { database } from '../trial/testDatabase';

vi.mock('sdk', () => ({ db: {}, cache: {}, EndpointError: Error }));

const owner = 7;
const recipient = 8;
const stranger = 9;
const ctx = { initData: { user: { id: recipient } } };
const task = { kind: 'task', id: crypto.randomUUID() } as const;
const fields = { title: 'Roses', project: 'Garden', description: 'Water', milestones: [], proof: '' };
const createTask = () => tasks(db, owner, { action: 'create', id: task.id, title: 'Plant',
  source: { key: 'note:drawing', revision: 1 } });
const entry = { kind: 'note', id: 'drawing' } as const;
const content = '{"version":1,"elements":[]}';
const invite = { action: 'invite', ...entry, revision: 1, recipient, role: 'edit' } as const;
async function grant(request: Extract<ShareRequest, { action: 'invite' }> = invite) {
  const { token, handle } = await call(owner, request);
  const { kind, id, recipient } = request;
  expect(await call(recipient, { action: 'accept', token: token! })).toEqual({ ok: true });
  expect(await call(owner, { action: 'approve', kind, id, recipient, handle: handle! })).toEqual({ ok: true });
  return { kind, id, owner, handle: handle! };
}
function call(id: number, input: ShareRequest) {
  return endpoint(input, { initData: { user: { id } } });
}

beforeEach(async () => {
  Object.assign(db, database());
  await note(db, owner, { action: 'put', id: entry.id, title: 'Garden', content, revision: 0 });
});
afterEach(() => { vi.restoreAllMocks(); });

test('only the pinned person may consent and only the owner may then approve this invitation', async () => {
  const { token, handle } = await call(owner, invite);
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  const accept = { action: 'accept', token: token! } as const;
  const approval = { action: 'approve', ...entry, recipient, handle: handle! } as const;
  expect(await call(stranger, { action: 'inspect', token: token! })).toEqual({ error: 'unavailable' });
  expect(await call(stranger, { ...accept, recipient } as ShareRequest)).toEqual({ error: 'unavailable' });
  expect(await call(owner, approval)).toEqual({ error: 'unavailable' });
  expect(await call(recipient, { action: 'inspect', token: token! })).toMatchObject({
    invitation: { owner, kind: 'note', role: 'edit' },
  });
  expect(await call(recipient, accept)).toEqual({ ok: true });
  expect(await call(recipient, accept)).toEqual({ error: 'unavailable' });
  expect(await call(recipient, approval)).toEqual({ error: 'unavailable' });
  expect(await call(recipient, { action: 'incoming' })).toEqual({
    me: recipient, items: [], waiting: [{ owner, kind: 'note', role: 'edit', expires: expect.any(Number) }],
  });
  expect(await call(owner, approval)).toEqual({ ok: true });
  expect(await call(recipient, { action: 'incoming' })).toMatchObject({
    items: [{ ...entry, owner, handle, role: 'edit', title: 'Garden' }],
  });
});

test('edits compare the note revision and live grant in the write itself', async () => {
  const access = await grant();
  const open = { ...access, action: 'open' } as const;
  const save = { ...access, action: 'saveNote', content, title: 'Roses', revision: 1 } as const;
  expect(await call(recipient, open)).toMatchObject({ note: { title: 'Garden', revision: 1, content } });
  expect(await call(stranger, open)).toEqual({ error: 'unavailable' });
  expect(await call(stranger, save)).toEqual({ error: 'unavailable' });
  const changes = await Promise.all([call(recipient, save), call(recipient, { ...save, title: 'Lily' })]);
  expect(changes).toContainEqual({ revision: 2 });
  expect(changes).toContainEqual({ error: 'conflict' });
  await call(owner, { ...entry, action: 'revoke', recipient, handle: access.handle });
  expect(await call(recipient, open)).toEqual({ error: 'unavailable' });
  expect(await call(recipient, { ...save, revision: 2 })).toEqual({ error: 'unavailable' });
  expect(await note(db, owner, { action: 'open', id: entry.id })).toMatchObject({ revision: 2 });
});

test('unverified users, bots, self grants, forged identities and unknown capabilities fail closed', async () => {
  for (const user of [undefined, { id: 0 }, { id: owner, is_bot: true }, { id: 2.5 }]) {
    await expect(endpoint(invite, { initData: { user } })).rejects.toThrow();
  }
  for (const override of [{ recipient: owner }, { recipient: 0 }, { role: 'admin' }, { kind: 'unknown' }]) {
    expect(await call(owner, { ...invite, ...override } as ShareRequest)).toEqual({ error: 'unavailable' });
  }
  const access = await grant();
  expect(await call(recipient, { ...invite, owner, recipient: stranger } as ShareRequest)).not.toHaveProperty('token');
  expect(await call(recipient, { ...access, action: 'manage' })).toEqual({ grants: [] });
  expect(await call(recipient, { ...access, action: 'revoke', recipient })).toEqual({ error: 'unavailable' });
  for (const action of ['delete', 'restore', 'attach', 'board', 'allow', 'remove', 'sendToMe']) {
    expect(await call(recipient, { ...access, action } as ShareRequest)).toEqual({ error: 'unavailable' });
  }
  const { grants } = await call(owner, { action: 'manage', ...entry });
  expect(grants).toEqual([{
    recipient, handle: access.handle, role: 'edit', state: 'active', expires: expect.any(Number),
  }]);
});

test('only hashes persist, racing claims have one winner and approval still requires a live invitation', async () => {
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const issued = await Promise.all([call(owner, invite), call(owner, invite)]);
  expect(issued).toContainEqual({ error: 'duplicate' });
  const { token, handle } = issued.find(row => row.token)!;
  expect(JSON.stringify(await db.all('SELECT * FROM entry_shares', {}))).not.toContain(token);
  const accept = { action: 'accept', token: token! } as const;
  expect(await call(recipient, { ...accept, token: '0'.repeat(64) })).toEqual({ error: 'unavailable' });
  const results = await Promise.all([call(recipient, accept), call(recipient, accept)]);
  expect(results).toContainEqual({ ok: true });
  expect(results).toContainEqual({ error: 'unavailable' });
  expect(await db.get('SELECT digest FROM entry_shares', {})).toEqual({ digest: null });
  vi.mocked(Date.now).mockReturnValue(now + 86400000);
  const approve = { action: 'approve', ...entry, recipient, handle: handle! } as const;
  expect(await call(owner, approve)).toEqual({ error: 'unavailable' });
  const next = await call(owner, invite);
  expect(next.token).not.toBe(token);
  expect(await call(recipient, accept)).toEqual({ error: 'unavailable' });
  expect(await call(owner, approve)).toEqual({ error: 'unavailable' });
  vi.mocked(Date.now).mockReturnValue(now + 2 * 86400000);
  expect(await call(recipient, { ...accept, token: next.token! })).toEqual({ error: 'unavailable' });
  await purgeExpiredOwners(db);
  expect(await db.all('SELECT * FROM entry_shares', {})).toEqual([]);
});

test('a view grant for the first drawing cannot cross to a same-ID note, write, or survive trash', async () => {
  await note(db, owner, { action: 'save', id: entry.id, revision: 0, content });
  const first = { ...entry, kind: 'first' } as const;
  const access = await grant({ ...invite, ...first, role: 'view' });
  const open = { ...access, action: 'open' } as const;
  expect(await call(recipient, open)).toEqual({ note: { id: entry.id, revision: 1, title: null, content } });
  expect(await call(recipient, { ...open, ...entry })).toEqual({ error: 'unavailable' });
  expect(await call(recipient, { ...access, action: 'saveNote', revision: 1, title: 'Change', content }))
    .toEqual({ error: 'unavailable' });
  const waiting = await call(owner, { ...invite, ...first, recipient: stranger });
  await note(db, owner, { action: 'delete', legacy: true, id: first.id, revision: 1 });
  expect(await call(recipient, open)).toEqual({ error: 'unavailable' });
  expect(await call(recipient, { action: 'incoming' })).toMatchObject({ items: [] });
  await note(db, owner, { action: 'restore', legacy: true, id: first.id, revision: 2 });
  expect(await call(recipient, open)).toEqual({ error: 'unavailable' });
  expect(await call(stranger, { action: 'accept', token: waiting.token! })).toEqual({ error: 'unavailable' });
  const fresh = await grant({ ...invite, ...first, revision: 3 });
  expect(await call(recipient, open)).toEqual({ error: 'unavailable' });
  expect(await call(owner, { ...access, action: 'revoke', recipient })).toEqual({ error: 'unavailable' });
  expect(await call(recipient, { ...fresh, action: 'saveNote', revision: 3, title: 'Rose', content }))
    .toEqual({ revision: 4 });
  await purgeExpiredOwners(db);
  expect(await db.all('SELECT handle FROM entry_shares', {})).toEqual([{ handle: fresh.handle }]);
});

test('a task editor cannot traverse links or change board, reminders, series or grants', async () => {
  const dueAt = (Math.floor(Date.now() / 60000) + 120) * 60000;
  const reminder = { at: dueAt, language: 'en' } as const;
  const repeat = { unit: 'day', interval: 1, zone: 'UTC' } as const;
  await tasks(db, owner, { action: 'create', id: task.id, title: 'Plant', dueAt, reminder, repeat,
    source: { key: 'note:drawing', revision: 1 } });
  const access = await grant({ ...invite, ...task });
  const open = { ...access, action: 'open' } as const;
  const save = { ...access, action: 'saveTask', revision: 1, fields } as const;
  const shared = await call(recipient, open);
  expect(shared.task).toMatchObject({ title: 'Plant', links: [], dueAt, repeat });
  expect(JSON.stringify(shared)).not.toMatch(/drawing|reminder|delivery|nextId|operation/);
  for (const extra of [{ reminder: null }, { dueAt }, { status: 'archive' }, { links: [] }, { repeat: null }]) {
    expect(await call(recipient, { ...save, fields: { ...fields, ...extra } })).toEqual({ error: 'invalid' });
  }
  expect(await call(stranger, save)).toEqual({ error: 'unavailable' });
  expect(await call(recipient, save)).toMatchObject({ revision: 2, task: { ...fields, links: [] } });
  expect(await call(recipient, save)).toEqual({ error: 'conflict' });
  const read = { action: 'read', id: task.id } as const;
  const current = await tasks(db, owner, read) as Card;
  expect(current).toMatchObject({ revision: 2, ...fields, links: [{ key: 'note:drawing' }], reminder, repeat, dueAt });
  const edit = { action: 'edit', id: task.id, operation: crypto.randomUUID(),
    fields: { ...current, status: 'archive', proof: 'Complete' } } as const;
  expect(await tasks(db, owner, { ...edit, revision: 1 })).toEqual({ ok: false, error: 'conflict' });
  const completed = await tasks(db, owner, { ...edit, revision: 2 }) as Result;
  expect(completed).toMatchObject({ ok: true, card: { nextId: expect.any(String) } });
  expect((await call(recipient, open)).task).not.toHaveProperty('nextId');
  expect((await call(recipient, { action: 'incoming' })).items).toHaveLength(1);
  expect((await tasks(db, owner, { action: 'board' }) as Board).tasks).toHaveLength(2);
  await tasks(db, owner, { action: 'delete', id: task.id, revision: 3, operation: crypto.randomUUID() });
  expect(await call(recipient, open)).toEqual({ error: 'unavailable' });
  await tasks(db, owner, { action: 'restore', id: task.id, revision: 4, operation: crypto.randomUUID() });
  expect(await call(recipient, open)).toEqual({ error: 'unavailable' });
});

test('revocation between reading and writing a task invalidates a pending edit', async () => {
  await createTask();
  const access = await grant({ ...invite, ...task });
  const pending = call(recipient, { ...access, action: 'saveTask', revision: 1, fields });
  await call(owner, { ...access, action: 'revoke', recipient });
  expect(await pending).toEqual({ error: 'unavailable' });
  expect(await tasks(db, owner, { action: 'read', id: task.id })).toMatchObject({ revision: 1, title: 'Plant' });
});

test('only files from the granted record are readable, with permission checked for every chunk', async () => {
  const file = { id: crypto.randomUUID(), name: 'sample.txt', type: 'text/plain', size: 45003 };
  const data = 'YWJj'.repeat(15001);
  const files = JSON.stringify([{ ...file, data }]);
  await note(db, owner, { action: 'save', id: entry.id, revision: 0, content });
  for (const table of ['notes', 'trial_notes']) await db.run(`UPDATE ${table} SET files=:files`, { ':files': files });
  const access = await grant();
  const target = { ...entry, revision: 1, access };
  expect(await filesEndpoint({ ...target, action: 'list' }, ctx)).toEqual({ items: [file] });
  const read = { ...target, action: 'read', fileId: file.id, offset: 0 } as const;
  expect(await filesEndpoint(read, ctx)).toEqual({ data: data.slice(0, partSize) });
  expect(await filesEndpoint(read, { initData: { user: { id: stranger } } })).toEqual({ error: 'changed' });
  expect(await filesEndpoint({ ...read, kind: 'first' }, ctx)).toEqual({ error: 'changed' });
  for (const action of ['remove', 'sendToMe'] as const) {
    expect(await filesEndpoint({ ...read, action }, ctx)).toEqual({ error: 'invalid' });
  }
  for (const action of ['part', 'add'] as const) {
    expect(await filesEndpoint({ ...read, action, file, data, digest: '0'.repeat(64), index: 0 }, ctx))
      .toEqual({ error: 'invalid' });
  }
  const snap = await backups(db, owner, { action: 'create', id: crypto.randomUUID() }) as Snapshot;
  let payload = '';
  let offset: number | null = 0;
  while (offset !== null) {
    const page = await backups(db, owner, { action: 'read', id: snap.id, offset }) as Page;
    payload += page.part;
    offset = page.next;
  }
  expect(JSON.parse(payload).version).toBe(3);
  expect(payload).not.toContain(access.handle);
  await backups(db, owner, { action: 'restore', id: snap.id, digest: snap.digest, language: 'ru' });
  expect((await call(recipient, { action: 'incoming' })).items).toHaveLength(1);
  await call(owner, { ...access, action: 'revoke', recipient });
  expect(await filesEndpoint({ ...read, offset: partSize }, ctx)).toEqual({ error: 'changed' });
});

test('owner endpoints, personal bot and v4 restore do not inherit shared access', async () => {
  const dueAt = (Math.floor(Date.now() / 60000) + 120) * 60000;
  await tasks(db, owner, { action: 'create', id: task.id, title: 'Plant', dueAt,
    repeat: { unit: 'day', interval: 1, zone: 'UTC' } });
  const access = await grant({ ...invite, ...task });
  await grant();
  expect(await notesEndpoint({ action: 'list', query: 'Garden' }, ctx)).toEqual([]);
  expect(await notesEndpoint({ ...access, action: 'open', id: entry.id }, ctx)).toBeNull();
  expect(await notesEndpoint({ action: 'delete', id: entry.id, legacy: false, revision: 1 }, ctx))
    .toEqual({ conflict: true });
  expect(await tasksEndpoint({ action: 'board' }, ctx)).toEqual({ tasks: [], notes: [] });
  expect(await tasksEndpoint({ ...access, action: 'read' }, ctx)).toBeNull();
  expect(await tasksEndpoint({ ...access, action: 'delete', revision: 1, operation: crypto.randomUUID() }, ctx))
    .toEqual({ ok: false, error: 'missing' });
  const snapshot = await backups(db, owner, { action: 'create', id: crypto.randomUUID() }) as Snapshot;
  const page = await backups(db, owner, { action: 'read', id: snapshot.id, offset: 0 }) as Page;
  expect(JSON.parse(page.part).version).toBe(4);
  expect(page.part).not.toContain(access.handle);
  const restore = { ...snapshot, action: 'restore', language: 'en' } as const;
  expect(await backupsEndpoint({ action: 'list' }, ctx)).toEqual([]);
  await expect(backupsEndpoint({ action: 'read', id: snapshot.id, offset: 0 }, ctx)).rejects.toThrow();
  await expect(backupsEndpoint(restore, ctx)).rejects.toThrow();
  expect(await backups(db, owner, restore)).toMatchObject({ ok: true });
  expect((await call(recipient, { action: 'incoming' })).items).toHaveLength(2);
  const own = await backups(db, recipient, { action: 'create', id: crypto.randomUUID() }) as Snapshot;
  const empty = await backups(db, recipient, { action: 'read', id: own.id, offset: 0 }) as Page;
  expect(JSON.parse(empty.part)).toMatchObject({ tasks: [], notes: [] });
  await db.run('CREATE TABLE managed_bots(bot INTEGER,creator INTEGER,disputed INTEGER,permission INTEGER)', {});
  await db.run('INSERT INTO managed_bots VALUES(99,:recipient,0,1)', { ':recipient': recipient });
  for (const op of ['note-read', 'task-read', 'sharing']) {
    const command = { op, request: crypto.randomUUID(), id: task.id, key: 'note:drawing', handle: access.handle };
    const reply = await agentReply(db, { chat: { id: 99, type: 'private' }, from: { id: 99, is_bot: true },
      message_id: 1, text: '/k ' + JSON.stringify(command) });
    expect(reply).toMatch(/"error":"(missing|invalid)"/);
  }
});

test('an editor can save canvas text but cannot publish active embeds into another account', async () => {
  const access = await grant();
  const element = { id: 'label', x: 10, y: 10, type: 'text', text: 'Water' };
  const scene = (patch: object) => JSON.stringify({ version: 1, elements: [{ ...element, ...patch }] });
  const save = { ...access, action: 'saveNote', title: 'Orchard', revision: 1 } as const;
  for (const patch of [{ type: 'iframe' }, { type: 'embeddable' }, { link: 'data:text/html,example' }]) {
    expect(await call(recipient, { ...save, content: scene(patch) })).toEqual({ error: 'invalid' });
  }
  expect(await call(recipient, { ...save, content: scene({}) })).toEqual({ revision: 2 });
  expect(await note(db, owner, { action: 'open', id: entry.id })).toMatchObject({ content: scene({}) });
  await note(db, owner, { action: 'put', id: entry.id, revision: 2, title: 'Plan',
    content: scene({ type: 'iframe' }) });
  expect(await call(recipient, { ...access, action: 'open' })).toEqual({ error: 'invalid' });
  expect(await call(owner, { ...invite, recipient: stranger, revision: 3 })).toEqual({ error: 'invalid' });
});

test('a cancelled token cannot be revived, and a task viewer cannot edit even by claiming edit rights', async () => {
  await createTask();
  const { token, handle } = await call(owner, { ...invite, ...task });
  await call(owner, { ...task, action: 'revoke', recipient, handle: handle! });
  const access = await grant({ ...invite, ...task, role: 'view' });
  expect(await call(recipient, { action: 'accept', token: token! })).toEqual({ error: 'unavailable' });
  expect(await call(recipient, { ...access, action: 'open' })).toMatchObject({ task: { title: 'Plant', links: [] } });
  const save = { ...access, role: 'edit', action: 'saveTask', fields, revision: 1 } as const;
  expect(await call(recipient, save)).toEqual({ error: 'unavailable' });
  await call(owner, { ...access, action: 'revoke', recipient });
  expect((await call(recipient, { action: 'incoming' })).items).toEqual([]);
  const allowed = await grant({ ...invite, ...task });
  expect(await call(recipient, save)).toEqual({ error: 'unavailable' });
  expect(await call(recipient, { ...save, ...allowed })).toMatchObject({ revision: 2 });
});