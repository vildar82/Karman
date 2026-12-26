import { db, EndpointError } from 'sdk';
import { tasks } from '../lib/tasks.js';
import type { TaskRequest } from '../lib/taskModel.js';

export default async function (input: TaskRequest, ctx: { initData?: { user?: { id: number } } }) {
  const owner = ctx.initData?.user?.id;
  if (!owner) throw new EndpointError('Missing user');
  return tasks(db, owner, input);
}