import type { Archive } from './archive.js';
import { storageLimit, storageUsed, type StoredFile } from './file.js';
import type { Database } from './note.js';

// Both writes take their values from the same sealed, unexpired row. A retry after the first
// commit can reuse untouched copies. Never update a row or reuse a tombstone.
const source = `SELECT payload FROM snapshots WHERE owner=:owner AND id=:id
  AND digest=:digest AND created>:cutoff`;
const notes = `SELECT 'copy-' || :digest || '-' || n.key AS id,
    COALESCE(json_extract(n.value,'$.title'),:first) AS title, json_extract(n.value,'$.content') AS content,
    json_extract(n.value,'$.files') AS files
  FROM (${source}) s, json_each(s.payload,'$.notes') n`;
const intact = `SELECT COUNT(*) FROM (${notes}) copy JOIN notes n
  ON n.owner=:owner AND n.id=copy.id AND n.revision=1 AND n.deleted IS NULL
    AND n.content=copy.content AND n.files IS copy.files`;
const cards = `SELECT :prefix || substr('00000000' || t.key,-8) AS id,t.key AS ordinal,t.value AS card
  FROM (${source}) s, json_each(s.payload,'$.tasks') t`;

function fileBytes(rows: { files?: StoredFile[] }[]) {
  return rows.reduce((size, row) =>
    size + (row.files ? new TextEncoder().encode(JSON.stringify(row.files)).length : 0), 0);
}

export async function restore(db: Database, data: Archive, owner: number, id: string, digest: string,
  cutoff: number, language: 'ru' | 'en') {
  const base = { ':owner': owner, ':id': id, ':digest': digest, ':cutoff': cutoff };
  const noteParams = { ...base, ':first': language === 'ru' ? 'Первый рисунок' : 'First drawing' };
  const prefix = digest.slice(0, 24).replace(/^(........)(....)(....)(....)(....)$/, '$1-$2-$3-$4-$5');
  const cardParams = { ...base, ':prefix': prefix };
  const keys = new Map(data.notes.map((n, i) => [n.key, 'note:copy-' + digest + '-' + i]));
  const links = data.tasks.map(t => t.links.map(l => ({ key: keys.get(l.key), element: l.element, revision: 1 })));
  const now = Date.now();
  const check = await db.get(`SELECT
    (SELECT COUNT(*) FROM (${notes}) c JOIN notes n ON n.owner=:owner AND n.id=c.id) AS existing,
    (${intact}) AS valid,
    (SELECT COUNT(*) FROM (${cards}) c JOIN task_cards t ON t.owner=:owner AND t.id=c.id) AS found,
    (SELECT COUNT(*) FROM (${cards}) c JOIN task_cards t ON t.owner=:owner AND t.id=c.id
      AND t.operation=:digest AND t.deleted=0 AND t.revision=1) AS ready`,
    { ...noteParams, ...cardParams }) as { existing: number; valid: number; found: number; ready: number };
  if (check.existing !== check.valid || check.found !== check.ready) throw Error('Conflict');
  if (check.ready === data.tasks.length && check.valid === data.notes.length) return { ok: true, replay: true };

  const noteBytes = check.valid === data.notes.length ? 0 : fileBytes(data.notes);
  const taskBytes = check.ready === data.tasks.length ? 0 : fileBytes(data.tasks);
  const available = storageLimit * 2 - taskBytes;
  if (noteBytes || taskBytes) {
    const usage = await db.get(`SELECT ${storageUsed} AS used`, { ':owner': owner }) as { used: number };
    if (usage.used + noteBytes > available) return { ok: false, error: 'quota' };
  }
  await db.run(`INSERT INTO notes(owner,id,title,revision,content,updated,files)
    SELECT :owner,id,title,1,content,:now,files FROM (${notes})
    WHERE ${storageUsed}<=:limit ON CONFLICT DO NOTHING`,
    { ...noteParams, ':now': now, ':limit': available - noteBytes });
  // Batch all cards, including archive history, in one statement. Do not exceed the WIP limit.
  const result = await db.run(`INSERT INTO task_cards
      (owner,id,number,title,project,status,details,links,revision,operation,updated,deleted,files)
    SELECT :owner,id,(SELECT COALESCE(MAX(number),0) FROM task_cards WHERE owner=:owner)+ordinal+1,
      json_extract(card,'$.title'),json_extract(card,'$.project'),
      CASE json_extract(card,'$.status') WHEN 'doing' THEN 'inbox' ELSE json_extract(card,'$.status') END,
      json_remove(json_extract(card,'$.details'),'$.reminder','$.repeat','$.nextId'),
      json_extract(:links,'$[' || ordinal || ']'),1,:digest,:now,0,json_extract(card,'$.files')
    FROM (${cards}) WHERE (${intact})=:count AND ${storageUsed}<=:limit ON CONFLICT DO NOTHING`,
    { ...noteParams, ...cardParams, ':now': now, ':links': JSON.stringify(links),
      ':count': data.notes.length, ':limit': available });
  const final = await db.get(`SELECT (${intact}) AS valid,
    (SELECT COUNT(*) FROM (${cards}) c JOIN task_cards t ON t.owner=:owner AND t.id=c.id
      AND t.operation=:digest AND t.deleted=0 AND t.revision=1) AS ready`,
    { ...noteParams, ...cardParams }) as { valid: number; ready: number };
  if (final.valid !== data.notes.length || final.ready !== data.tasks.length) throw Error('Incomplete');
  return { ok: true, replay: !result.rowsAffected && check.valid === data.notes.length };
}