import { primaryKey, integer, table, text } from 'sdk/db';

export const managedBots = table('managed_bots', {
  bot: integer('bot').primaryKey(),
  creator: integer('creator').notNull(),
  permission: integer('permission'),
  disputed: integer('disputed').notNull(),
});

export const snapshots = table('snapshots', {
  owner: integer('owner').notNull(),
  id: text('id').notNull(),
  created: integer('created').notNull(),
  digest: text('digest').notNull(),
  payload: text('payload').notNull(),
}, t => ({ pk: primaryKey({ columns: [t.owner, t.id] }) }));

export const trialNotes = table('trial_notes', {
  files: text('files'),
  owner: integer('owner').primaryKey(),
  id: text('id').notNull(),
  title: text('title'),
  updated: integer('updated'),
  deleted: integer('deleted'),
  revision: integer('revision').notNull(),
  content: text('content').notNull(),
});

export const notes = table('notes', {
  files: text('files'),
  owner: integer('owner').notNull(),
  id: text('id').notNull(),
  title: text('title').notNull(),
  revision: integer('revision').notNull(),
  content: text('content').notNull(),
  updated: integer('updated').notNull(),
  deleted: integer('deleted'),
}, t => ({ pk: primaryKey({ columns: [t.owner, t.id] }) }));

export const taskCards = table('task_cards', {
  files: text('files'),
  owner: integer('owner').notNull(),
  id: text('id').notNull(),
  number: integer('number').notNull(),
  title: text('title').notNull(),
  project: text('project').notNull(),
  status: text('status').notNull(),
  details: text('details').notNull(),
  delivery: text('delivery'),
  links: text('links').notNull(),
  revision: integer('revision').notNull(),
  operation: text('operation').notNull(),
  updated: integer('updated').notNull(),
  deleted: integer('deleted').notNull(),
}, t => ({ pk: primaryKey({ columns: [t.owner, t.id] }) }));