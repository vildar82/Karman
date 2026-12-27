import { db, EndpointError } from 'sdk';
import { backups } from '../lib/backups.js';
import type { BackupRequest } from '../lib/archive.js';

export default async function (input: BackupRequest, ctx: { initData?: { user?: { id: number } } }) {
  const owner = ctx.initData?.user?.id;
  if (!owner) throw new EndpointError('Missing user');
  try { return await backups(db, owner, input); }
  catch { throw new EndpointError('Backup unavailable'); }
}