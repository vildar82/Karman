import { note } from './note.js';
import { draw } from './drawing.js';
import type { Database } from './note.js';
import { tasks } from './tasks.js';
import { isId } from './taskModel.js';
import type { Board, Card, Fields, Mutation, Result } from './taskModel.js';

export type Message = {
  chat: { id: number; type?: string };
  from?: { id?: number; is_bot?: boolean; language_code?: string };
  message_id?: number;
  text?: string;
  forward_origin?: unknown;
  via_bot?: unknown;
  sender_chat?: unknown;
  business_connection_id?: string;
  guest_query_id?: string;
};
type Grant = { creator: number; permission: number };
type Command = {
  op: string; request: string; id?: string; revision?: number; key?: string;
  title?: string; text?: string; query?: string; offset?: number;
  fields?: Partial<Fields>; noteRevision?: number; linkRevision?: number;
};
type Element = { type: string; y: number; height: number; text?: string; originalText?: string; isDeleted?: boolean };
type Row = { title: string | null; revision: number; content: string };
const invalid = { error: 'invalid' };
const denied = { error: 'denied' };
const missing = { error: 'missing' };
const conflict = { error: 'conflict' };

async function permissions(db: Database, owner: number, messageId: number, text: string) {
  const match = /^\/(allow|revoke) ([1-9]\d{0,15})$/.exec(text);
  if (!match || !Number.isSafeInteger(Number(match[2]))) return 'Список ботов и команды — /agents';
  const allow = match[1] === 'allow';
  // Signed owner chat message ID prevents late delivery of an old grant after revocation.
  const result = await db.run(
    `UPDATE managed_bots SET permission = :decision
     WHERE creator = :owner AND bot = :bot AND disputed = 0 AND coalesce(abs(permission),0) < :message`,
    { ':owner': owner, ':bot': Number(match[2]), ':decision': allow ? messageId : -messageId, ':message': messageId });
  if (!result.rowsAffected) return 'Изменений нет. Проверьте /agents';
  return allow ? 'Доступ открыт. Отключить — /revoke ' + match[2] : 'Доступ закрыт.';
}

function page(value: unknown, offset = 0) {
  const json = JSON.stringify(value);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= json.length) return invalid;
  if (!offset && json.length <= 3500) return { data: value };
  let end = Math.min(offset + 1500, json.length);
  if (/[\uD800-\uDBFF]/.test(json[end - 1])) end--;
  return { part: json.slice(offset, end), next: end < json.length ? end : null };
}

function block(elements: Element[], text: string, id: string) {
  const y = elements.reduce((top, e) => Math.max(top, (e.y ?? 0) + Math.abs(e.height ?? 0) + 32), 32);
  if (!Number.isFinite(y)) throw Error('geometry');
  const lines = text.split('\n');
  return { type: 'text', id, x: 32, y, width: Math.max(1, ...lines.map(s => s.length)) * 13,
    height: lines.length * 25, text, originalText: text, fontSize: 20, fontFamily: 2, lineHeight: 1.25,
    textAlign: 'left', verticalAlign: 'top', containerId: null, autoResize: true, angle: 0,
    strokeColor: '#1b1b1f', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 1,
    strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null,
    seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: Date.now(),
    link: null, locked: false };
}

async function notesCommand(db: Database, owner: number, c: Command) {
  if (c.op === 'draw') return draw(db, owner, c);
  if (c.op === 'notes') {
    const rows = await note(db, owner, { action: 'list', query: c.query || ' ' }) as
      { legacy: number; id: string; title: string | null; revision: number }[];
    return page(rows.map(r => ({ key: (r.legacy ? 'first:' : 'note:') + r.id, title: r.title,
      revision: r.revision })), c.offset);
  }
  const create = c.op === 'note-create';
  if (!create && c.op !== 'note-read' && c.op !== 'note-edit') return invalid;
  if (!create && (typeof c.key !== 'string' || !/^(first|note):[\w-]{1,128}$/.test(c.key))) return invalid;
  const legacy = !create && c.key!.startsWith('first:');
  const id = create ? c.request : c.key!.split(':')[1];
  const old = create ? null : await note(db, owner, { action: legacy ? 'load' : 'open', id }) as Row | null;
  if (!create && !old) return missing;
  const doc = old ? JSON.parse(old.content) : { version: 1, elements: [] };
  const elements: Element[] = doc.elements;
  if (c.op === 'note-read' && old) {
    return page({ key: c.key, title: old.title, revision: old.revision,
      text: elements.filter(e => !e.isDeleted && e.type === 'text').map(e => e.originalText ?? e.text).join('\n') }, c.offset);
  }
  if (old && c.revision !== old.revision) return conflict;
  if (c.title !== undefined && (typeof c.title !== 'string' || !c.title.trim() || c.title.length > 120)) return invalid;
  if (create ? !c.title : c.text === undefined && c.title === undefined) return invalid;
  if (c.text !== undefined) {
    if (typeof c.text !== 'string' || !c.text.trim()) return invalid;
    elements.push(block(elements, c.text, c.request));
  }
  const result = await note(db, owner, { action: legacy ? 'updateFirst' : 'put', id,
    title: c.title ?? old?.title ?? 'Первый рисунок', revision: old?.revision ?? 0,
    content: JSON.stringify(doc) }) as { revision?: number };
  return result.revision ? { key: create ? 'note:' + id : c.key, revision: result.revision } : conflict;
}

async function taskCommand(db: Database, owner: number, c: Command) {
  if (c.op === 'tasks') {
    const board = await tasks(db, owner, { action: 'board' }) as Board;
    const term = c.query?.trim().toLowerCase() ?? '';
    return page(board.tasks.filter(t => [t.number, t.title, t.project, t.status]
      .some(v => String(v).toLowerCase().includes(term))), c.offset);
  }
  let change: Mutation;
  if (c.op === 'task-create') {
    const allowed = ['title', 'project', 'description', 'dueAt'];
    if (!c.fields?.title || Object.keys(c.fields).some(k => !allowed.includes(k))) return invalid;
    change = { action: 'create', id: c.request, title: c.fields.title, dueAt: c.fields.dueAt,
      project: c.fields.project, description: c.fields.description };
  } else {
    if (!isId(c.id)) return invalid;
    const card = await tasks(db, owner, { action: 'read', id: c.id }) as Card | null;
    if (!card) return missing;
    if (c.op === 'task-read') return page(card, c.offset);
    if (c.revision !== card.revision) return conflict;
    const base = { id: c.id, revision: c.revision, operation: c.request };
    if (c.op === 'task-edit') {
      const { title, description, status, project, milestones, proof } = card;
      const fields = { title, description, status, project, milestones, proof, dueAt: card.dueAt };
      if (!c.fields || !Object.keys(c.fields).length ||
          Object.keys(c.fields).some(k => !Object.hasOwn(fields, k))) return invalid;
      if (card.reminder && c.fields.dueAt !== undefined && c.fields.dueAt !== card.dueAt) return invalid;
      change = { ...base, action: 'edit', fields: { ...fields, ...c.fields } };
    } else if (c.op === 'task-link' && typeof c.key === 'string' && c.noteRevision) {
      change = { ...base, action: 'attach', source: { key: c.key, revision: c.noteRevision } };
    } else if (c.op === 'task-unlink' && typeof c.key === 'string' && c.linkRevision) {
      change = { ...base, action: 'detach', key: c.key, linkRevision: c.linkRevision };
    } else return invalid;
  }
  const result = await tasks(db, owner, change) as Result;
  if (!result.ok || !result.card) return result;
  return { id: result.card.id, number: result.card.number, revision: result.card.revision };
}

export function directSender(m: Message) {
  const sender = m.from?.id;
  if (!sender || sender <= 0 || !Number.isSafeInteger(sender) || m.chat.type !== 'private' ||
      m.chat.id !== sender || !m.message_id || !Number.isSafeInteger(m.message_id) || m.message_id < 1 ||
      m.forward_origin || m.sender_chat || m.via_bot || m.business_connection_id || m.guest_query_id) return;
  return sender;
}

export async function agentReply(db: Database, m: Message) {
  const sender = directSender(m);
  if (!sender || !m.message_id) return;
  const text = m.text?.trim() ?? '';
  if (m.from?.is_bot === false) return permissions(db, sender, m.message_id, text);
  if (m.from?.is_bot !== true || !text.startsWith('/k ')) return;
  let prefix = 'K1 - ';
  const grant = () => db.get(
    'SELECT creator, permission FROM managed_bots WHERE bot = :bot AND disputed = 0 AND permission > 0',
    { ':bot': sender }) as Promise<Grant | null>;
  try {
    const c = JSON.parse(text.slice(3)) as Command;
    if (!isId(c?.request)) return prefix + JSON.stringify(invalid);
    prefix = 'K1 ' + c.request + ' ';
    const access = await grant();
    if (!access) return prefix + JSON.stringify(denied);
    if (text.length > 4096 || typeof c.op !== 'string' || (c.query !== undefined && typeof c.query !== 'string') ||
        'owner' in c || 'creator' in c) return prefix + JSON.stringify(invalid);
    if (c.op === 'ping') return prefix + JSON.stringify({ connected: true });
    const result = await (c.op.startsWith('task') ? taskCommand : notesCommand)(db, access.creator, c);
    if ((await grant())?.permission !== access.permission) return prefix + JSON.stringify(denied);
    return prefix + JSON.stringify(result);
  } catch {
    return prefix + '{"error":"failed"}';
  }
}
