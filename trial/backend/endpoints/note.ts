import { db, EndpointError } from 'sdk';
import { note } from '../lib/note.js';
import type { Request } from '../lib/note.js';

export default async function (input: Request, ctx: { initData?: { user?: { id: number } } }) {
  const owner = ctx.initData?.user?.id;
  if (!owner) throw new EndpointError('Missing user');
  return note(db, owner, input);
}