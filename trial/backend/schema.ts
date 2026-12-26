import { integer, table, text } from 'sdk/db';

export const trialNotes = table('trial_notes', {
  owner: integer('owner').primaryKey(),
  id: text('id').notNull(),
  revision: integer('revision').notNull(),
  content: text('content').notNull(),
});