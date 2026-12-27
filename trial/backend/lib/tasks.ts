import { hasElement, isId, planChange, prepare, publicCard, sourceOf, validMutation, visible } from './taskModel.js';
import type { Board, Card, Link, Mutation, NoteRef, Result, StoredCard, Summary, TaskRequest } from './taskModel.js';
import type { Database } from './note.js';

type Row = Omit<Summary, 'links' | 'repeat'> & { links: string; rule?: string };
type FullRow = Row & { details: string; operation: string; deleted: number };
const columns = 'id, number, title, project, status, updated, revision, links';

async function noteRefs(db: Database, owner: number) {
  return await db.all(
    `SELECT 'first:' || id AS key, title, revision FROM trial_notes WHERE owner = :owner AND deleted IS NULL
     UNION ALL SELECT 'note:' || id, title, revision FROM notes WHERE owner = :owner AND deleted IS NULL`,
    { ':owner': owner }) as NoteRef[];
}

async function read(db: Database, owner: number, id: string): Promise<StoredCard | undefined> {
  const row = await db.get(
    `SELECT ${columns}, details, operation, deleted FROM task_cards WHERE owner = :owner AND id = :id`,
    { ':owner': owner, ':id': id }) as FullRow | null;
  if (!row) return;
  const { details, links, deleted, ...summary } = row;
  return { ...summary, ...JSON.parse(details), deleted, links: JSON.parse(links) };
}

async function change(db: Database, owner: number, input: Mutation): Promise<Result> {
  if (!validMutation(input)) return { ok: false, error: 'invalid' };
  const old = await read(db, owner, input.id);
  const plan = planChange(input, old, Date.now());
  if ('ok' in plan) return plan;
  const { card: next, following } = plan;
  const { id, number, title, project, status, revision, operation, updated, deleted, links, ...details } = next;
  const params: Record<string, string | number> = {
    ':id': id, ':owner': owner, ':title': title, ':project': project, ':status': status,
    ':revision': revision, ':operation': operation, ':updated': updated, ':deleted': Number(deleted),
    ':links': JSON.stringify(links), ':details': JSON.stringify(details),
  };
  const source = sourceOf(input);
  let condition = '1';
  if (source) {
    const [kind, noteId] = source.key.split(':');
    const table = kind === 'first' ? 'trial_notes' : 'notes';
    const where = 'owner = :owner AND id = :note AND revision = :version AND deleted IS NULL';
    const noteParams = { ':owner': owner, ':note': noteId, ':version': source.revision };
    if (source.element) {
      const note = await db.get(`SELECT content FROM ${table} WHERE ${where}`, noteParams) as
        { content: string } | null;
      if (!note || !hasElement(JSON.parse(note.content).elements, source.element)) return { ok: false, error: 'note' };
    }
    // The final write also verifies the note, including edits or deletion since the element check.
    condition = `EXISTS (SELECT 1 FROM ${table} WHERE ${where})`;
    Object.assign(params, noteParams);
  }
  const entering = status === 'doing' && (old?.status !== 'doing' || !!old.deleted);
  if (entering) {
    condition += ` AND (SELECT COUNT(*) FROM task_cards
      WHERE owner = :owner AND status = 'doing' AND deleted = 0) < 2`;
  }
  // Allocate numbers and enforce the WIP limit in the same statement that writes the card.
  let result;
  if (following && input.action === 'edit') {
    // Both rows come from one revision-guarded SELECT. A racing edit or delete produces zero rows.
    // UPSERT updates the original in place, leaving files and the delivery claim on that row alone.
    const { created, description, history, milestones, completed, proof, dueAt, reminder, repeat } = following;
    result = await db.run(`INSERT INTO task_cards
        (owner,id,number,title,project,status,details,links,revision,operation,updated,deleted)
      SELECT :owner, iif(child,:child,:id),
        iif(child,(SELECT MAX(number)+1 FROM task_cards WHERE owner=:owner),number),
        :title,:project,iif(child,'inbox',:status),iif(child,:fresh,:details),iif(child,:refs,:links),
        iif(child,1,:revision),iif(child,:child,:operation),:updated,:deleted
      FROM task_cards CROSS JOIN (SELECT 0 AS child UNION ALL SELECT 1)
      WHERE owner=:owner AND id=:id AND revision=:expected AND deleted=0
        AND NOT EXISTS (SELECT 1 FROM task_cards WHERE owner=:owner AND id=:child)
      ON CONFLICT(owner,id) DO UPDATE SET title=excluded.title, project=excluded.project, status=excluded.status,
        details=excluded.details, revision=excluded.revision, operation=excluded.operation, updated=excluded.updated`,
      { ...params, ':expected': input.revision, ':child': following.id, ':refs': JSON.stringify(following.links),
        ':fresh': JSON.stringify({ created, description, history, milestones, completed, proof, dueAt, reminder,
          repeat }) });
    if (result.rowsAffected === 2) return { ok: true, card: publicCard(next) };
  } else if (input.action === 'create') {
    result = await db.run(`INSERT INTO task_cards
        (owner, id, number, title, project, status, details, links, revision, operation, updated, deleted)
        SELECT :owner, :id, (SELECT COALESCE(MAX(number), 0) + 1 FROM task_cards WHERE owner = :owner),
          :title, :project, :status, :details, :links, :revision, :operation, :updated, :deleted
        WHERE ${condition} ON CONFLICT DO NOTHING`, params);
  } else {
    result = await db.run(`UPDATE task_cards SET title = :title, project = :project, status = :status,
        details = :details, links = :links, revision = :revision, operation = :operation,
        updated = :updated, deleted = :deleted,
        share_epoch = CASE WHEN deleted = :deleted THEN share_epoch ELSE coalesce(share_epoch,0) + 1 END
        WHERE owner = :owner AND id = :id AND revision = :expected AND deleted = :previous AND ${condition}`,
      { ...params, ':expected': input.revision, ':previous': Number(old?.deleted ?? 0) });
  }
  if (result.rowsAffected === 1 && input.action !== 'create') return { ok: true, card: publicCard(next) };
  const latest = await read(db, owner, id);
  if (result.rowsAffected === 1 && latest && !latest.deleted) return { ok: true, card: publicCard(latest) };
  const retry = prepare(input, latest, Date.now());
  if ('ok' in retry) return retry;
  return { ok: false, error: source ? 'note' : entering ? 'limit' : 'conflict' };
}

export async function tasks(db: Database, owner: number, input: TaskRequest): Promise<Board | Card | Result | null> {
  if (!Number.isSafeInteger(owner) || owner <= 0) throw Error('Invalid user');
  if (input.action === 'board') {
    const rows = await db.all(
      `SELECT ${columns}, json_extract(details,'$.dueAt') AS dueAt, json_extract(details,'$.repeat') AS rule
       FROM task_cards
       WHERE owner = :owner AND deleted = 0 ORDER BY updated DESC, number DESC`,
      { ':owner': owner }) as Row[];
    const notes = await noteRefs(db, owner);
    return { notes, tasks: rows.map(({ rule, ...row }) => visible({
      ...row, repeat: rule ? JSON.parse(rule) : undefined, links: JSON.parse(row.links) as Link[],
    }, notes)) };
  }
  if (input.action === 'read') {
    if (!isId(input.id)) return null;
    const row = await read(db, owner, input.id);
    if (!row || row.deleted) return null;
    const card = publicCard(row)!;
    if (card.reminder) {
      const result = await db.get(`SELECT json_extract(delivery,'$.state') AS state FROM task_cards
        WHERE owner=:owner AND id=:id AND json_extract(delivery,'$.at')=:at`,
        { ':owner': owner, ':id': input.id, ':at': card.reminder.at }) as { state: Card['delivery'] } | null;
      if (result) card.delivery = result.state;
    }
    return visible(card, await noteRefs(db, owner));
  }
  const result = await change(db, owner, input);
  if (!result.ok || !result.card?.links.length) return result;
  return { ...result, card: visible(result.card, await noteRefs(db, owner)) };
}