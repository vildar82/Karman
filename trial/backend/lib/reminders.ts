import type { Database } from './note.js';

type Send = (message: {
  chat_id: number; text: string; protect_content: boolean; link_preview_options: { is_disabled: boolean };
  reply_markup: { inline_keyboard: { text: string; url: string }[][] };
}) => Promise<unknown>;
type Candidate = {
  owner: number; id: string; revision: number; title: string; number: number;
  at: number; language: string; previous: string; attempts: number;
};

const active = "deleted=0 AND status<>'archive' AND owner>0";
const due = `SELECT *, CASE WHEN lastAt=at THEN tries ELSE 0 END AS attempts FROM (
  SELECT owner,id,revision,title,number,coalesce(delivery,'') AS previous,
    json_extract(details,'$.reminder.at') AS at, json_extract(details,'$.reminder.language') AS language,
    json_extract(delivery,'$.at') AS lastAt, json_extract(delivery,'$.attempt') AS tries,
    json_extract(delivery,'$.retry') AS retry
  FROM task_cards WHERE ${active}
    AND json_extract(details,'$.reminder.at') > json_extract(details,'$.created')
) WHERE at<=:now AND (lastAt IS NOT at OR retry<=:now) ORDER BY at,owner,id LIMIT 5`;

function failure(error: unknown, attempt: number) {
  const e = error as { code?: number; parameters?: { retry_after?: number } } | null;
  const code = e?.code;
  // Only a definite Bot API rejection can be retried without risking a second message.
  if (typeof code !== 'number') return { state: 'unknown' };
  if (attempt >= 5 || (code !== 429 && code < 500)) return { state: 'failed' };
  const seconds = Math.max(e?.parameters?.retry_after ?? 0, 60 * 2 ** (attempt - 1));
  return { state: 'retry', retry: Date.now() + seconds * 1000 };
}

export function taskButton(id: string, ru: boolean) {
  return { text: ru ? 'Открыть задачу' : 'Open task', url: 'https://t.me/karman_notes_bot?startapp=task_' + id };
}

export async function deliver(db: Database, send: Send) {
  const rows = await db.all(due, { ':now': Date.now() }) as Candidate[];
  for (const row of rows) {
    const { owner, id, at, previous, revision } = row;
    const attempt = row.attempts + 1;
    const key = { ':owner': owner, ':id': id };
    // The claim is the send boundary. A stale reader, including a competing retry, cannot claim.
    // Never release on a timeout or a crash after Telegram may have accepted the message.
    const claim = JSON.stringify({ at, attempt, state: 'unknown' });
    const result = await db.run(`UPDATE task_cards SET delivery=:claim
      WHERE owner=:owner AND id=:id AND revision=:revision AND ${active}
        AND json_extract(details,'$.reminder.at')=:at AND coalesce(delivery,'')=:previous`,
      { ...key, ':claim': claim, ':revision': revision, ':at': at, ':previous': previous });
    if (result.rowsAffected !== 1) continue;
    const ru = row.language === 'ru';
    let outcome;
    try {
      await send({
        chat_id: owner, protect_content: true, link_preview_options: { is_disabled: true },
        text: (ru ? '⏰ Задача #' : '⏰ Task #') + row.number + ' · ' + row.title,
        reply_markup: { inline_keyboard: [[taskButton(id, ru)]] },
      });
      outcome = { state: 'sent' };
    } catch (error) {
      outcome = failure(error, attempt);
    }
    await db.run(`UPDATE task_cards SET delivery=:result WHERE owner=:owner AND id=:id AND delivery=:claim`,
      { ...key, ':result': JSON.stringify({ at, attempt, ...outcome }), ':claim': claim });
  }
  return rows.length === 5;
}