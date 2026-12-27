import type { Database } from './note.js';
import { retention } from './taskModel.js';
import { purge } from './trash.js';
import { purgeShares } from './sharing.js';

// Only the scheduled task can discover owners. Never accept an owner or clock from its payload.
export async function purgeExpiredOwners(db: Database) {
  const due = 'deleted > 1 AND deleted <= :cutoff';
  const owners = await db.all(`
    SELECT owner FROM trial_notes WHERE ${due}
    UNION SELECT owner FROM notes WHERE ${due}
    UNION SELECT owner FROM task_cards WHERE ${due}`, { ':cutoff': Date.now() - retention }) as { owner: number }[];
  for (const { owner } of owners) await purge(db, owner);
  await purgeShares(db);
}