import { api, db, tasks } from 'sdk';
import { deliver } from '../lib/reminders.js';

export default async function () {
  if (await deliver(db, message => api.sendMessage(message))) await tasks.enqueue('remind', {});
}