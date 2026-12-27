import type { Database, Request } from './note.js';
import { retention } from './taskModel.js';
import type { TrashItem } from './taskModel.js';

// Revision 9 used NULL (notes) or 0 (cards) for live rows and 1 for permanent tombstones.
// A millisecond timestamp keeps trash invisible to those same readers without a schema change.
const expired = 'owner = :owner AND deleted > 1 AND deleted <= :cutoff';

export async function purge(db: Database, owner: number) {
  const params = { ':owner': owner, ':cutoff': Date.now() - retention };
  await db.run(`UPDATE task_cards SET deleted = 1, title = '', project = '', status = 'inbox',
    links = '[]', details = '{}', files = NULL, delivery = NULL, operation = '', revision = revision + 1
    WHERE ${expired}`, params);
  for (const table of ['trial_notes', 'notes']) {
    // Prune before erasing the timestamp so an interrupted run can safely retry.
    const due = await db.get(`SELECT 1 FROM ${table} WHERE ${expired} LIMIT 1`, params);
    if (!due) continue;
    const prefix = table === 'notes' ? 'note:' : 'first:';
    const gone = `SELECT '${prefix}' || id FROM ${table} WHERE ${expired}`;
    await db.run(`UPDATE task_cards SET links = (
      SELECT json_group_array(json(value)) FROM json_each(task_cards.links)
      WHERE json_extract(value, '$.key') NOT IN (${gone})
    ), revision = revision + 1, operation = ''
    WHERE owner = :owner AND EXISTS (
      SELECT 1 FROM json_each(task_cards.links) WHERE json_extract(value, '$.key') IN (${gone})
    )`, params);
    await db.run(`UPDATE ${table} SET deleted = 1, title = '', content = '', files = NULL,
      revision = revision + 1 WHERE ${expired}`, params);
  }
}

export async function trash(db: Database, owner: number) {
  await purge(db, owner);
  const live = 'owner = :owner AND deleted > 1 AND deleted > :cutoff';
  return await db.all(`
    SELECT 'first' AS kind, id, title, revision, deleted, NULL AS number FROM trial_notes WHERE ${live}
    UNION ALL SELECT 'note', id, title, revision, deleted, NULL FROM notes WHERE ${live}
    UNION ALL SELECT 'task', id, title, revision, deleted, number FROM task_cards WHERE ${live}
    ORDER BY deleted DESC`, { ':owner': owner, ':cutoff': Date.now() - retention }) as TrashItem[];
}

export async function moveNote(db: Database, owner: number, input: Extract<Request, { legacy: boolean }>) {
  if (typeof input.legacy !== 'boolean' || typeof input.id !== 'string' ||
      !Number.isSafeInteger(input.revision)) throw Error('Invalid revision');
  const table = input.legacy ? 'trial_notes' : 'notes';
  const restore = input.action === 'restore';
  const now = Date.now();
  const guard = restore ? 'deleted > 1 AND deleted > :time' : 'deleted IS NULL';
  const result = await db.run(
    `UPDATE ${table} SET deleted = ${restore ? 'NULL' : ':time'}, revision = revision + 1,
       share_epoch = coalesce(share_epoch,0) + 1
     WHERE owner = :owner AND id = :id AND revision = :revision AND ${guard}`,
    { ':owner': owner, ':id': input.id, ':revision': input.revision, ':time': restore ? now - retention : now });
  if (result.rowsAffected !== 1) return { conflict: true };
  // Keep fragment IDs and link revisions intact. Invalidate open cards whose visible links changed.
  await db.run(`UPDATE task_cards SET revision = revision + 1, operation = '', updated = :now
    WHERE owner = :owner AND deleted = 0 AND EXISTS (
      SELECT 1 FROM json_each(task_cards.links) WHERE json_extract(value, '$.key') = :key
    )`, { ':owner': owner, ':now': now, ':key': (input.legacy ? 'first:' : 'note:') + input.id });
  return restore ? { restored: true } : { deleted: true };
}