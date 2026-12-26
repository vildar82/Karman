import { primaryKey, integer, table, text } from 'sdk/db';

export const trialNotes = table('trial_notes', {
  owner: integer('owner').primaryKey(),
  id: text('id').notNull(),
  title: text('title'),
  revision: integer('revision').notNull(),
  content: text('content').notNull(),
});

export const notes = table('notes', {
  owner: integer('owner').notNull(),
  id: text('id').notNull(),
  title: text('title').notNull(),
  revision: integer('revision').notNull(),
  content: text('content').notNull(),
  updated: integer('updated').notNull(),
}, t => ({ pk: primaryKey({ columns: [t.owner, t.id] }) }));