import { db, EndpointError } from 'sdk';
import { sharing, type ShareRequest } from '../lib/sharing.js';

export default async function (input: ShareRequest, ctx: {
  initData?: { user?: { id: number; is_bot?: boolean } };
}) {
  const user = ctx.initData?.user;
  if (!user || user.is_bot || !Number.isSafeInteger(user.id) || user.id <= 0) throw new EndpointError('Missing user');
  return sharing(db, user.id, input);
}