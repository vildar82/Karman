import { db, tasks } from 'sdk';
import { dailyBackup } from '../lib/backups.js';

export default async function (input: { after?: number }) {
  const { failed, next } = await dailyBackup(db, input.after);
  if (next !== null) await tasks.enqueue('dailyBackup', { after: next });
  if (failed) throw Error('Backup incomplete');
}