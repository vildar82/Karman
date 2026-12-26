import { db } from 'sdk';
import { purgeExpiredOwners } from '../lib/maintenance.js';

export default async function () {
  await purgeExpiredOwners(db);
}