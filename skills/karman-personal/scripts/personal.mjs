// Use a dedicated bot with a single consumer. Never log Bot API URLs or raw errors.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DrawingError, prepare } from './drawing.mjs';

const manager = 9116516595;
const token = process.env.KARMAN_PERSONAL_TOKEN;
const personal = Number(process.env.KARMAN_PERSONAL_ID);
const keepQueue = process.argv.slice(2).includes('--keep-queue');
let failure = 'Check personal bot settings and JSON on stdin';
async function call(method, body = {}) {
  failure = method + ' failed. Check the result before retrying.';
  const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000), redirect: 'error',
  });
  const payload = await response.json();
  if (!payload.ok && method === 'sendMessage' && payload.description?.includes('BOT_TO_BOT_DISABLED')) {
    failure = 'Enable Bot-to-Bot for your personal bot in BotFather, then run ping.';
    throw Error();
  }
  if (!response.ok || !payload.ok) throw Error();
  return payload.result;
}

function trusted(message) {
  return message?.from?.id === manager && message.from.is_bot && message.chat?.id === manager
    && message.chat.type === 'private' && !message.forward_origin && !message.via_bot
    && !message.sender_chat && !message.business_connection_id && !message.guest_query_id
    && /^K1 [a-f0-9-]{36} /.test(message.text);
}

function plainPing(command) {
  return command.op === 'ping' && Object.keys(command).length === 1;
}

async function exchange(command) {
  const request = command.request ?? randomUUID();
  const text = '/k ' + JSON.stringify({ ...command, request });
  failure = 'Invalid request UUID or command longer than 4096 characters';
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(request) || text.length > 4096) throw Error();
  const pending = await call('getUpdates', { timeout: 0 });
  failure = 'Bot queue is full. No command sent.';
  if (pending.length >= 100) throw Error();
  failure = 'Dedicated bot queue contains unrelated messages. No command sent.';
  if (!keepQueue && pending.some(u => !trusted(u.message))) throw Error();
  const before = new Set(pending.map(u => u.update_id));
  // Telegram accepts a username on first contact. Never address user data by a mutable username.
  const chat_id = plainPing(command) ? '@karman_notes_bot' : manager;
  const sent = await call('sendMessage', { chat_id, text, protect_content: true,
    link_preview_options: { is_disabled: true } });
  if (sent.chat?.id !== manager) throw Error();
  const prefix = 'K1 ' + request + ' ';
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const updates = await call('getUpdates', { timeout: 3 });
    const index = updates.findIndex(u => !before.has(u.update_id) && trusted(u.message)
      && u.message.text?.startsWith(prefix));
    if (index >= 0) {
      const result = JSON.parse(updates[index].message.text.slice(prefix.length));
      // Acknowledge only a contiguous prefix from Karman, never unrelated updates.
      if (!keepQueue && updates.slice(0, index + 1).every(u => trusted(u.message))) {
        await call('getUpdates', { offset: updates[index].update_id + 1, timeout: 0, limit: 1 })
          .catch(() => console.error('Response received, acknowledgement failed.'));
      }
      return result;
    }
    await new Promise(resolve => setTimeout(resolve, 1100));
  }
  failure = 'No verified reply. Check the result before retrying.';
  throw Error();
}

async function main() {
  let command = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  if (!command || typeof command.op !== 'string') throw Error();
  const reads = ['ping', 'tasks', 'notes', 'task-read', 'note-read'];
  const writes = ['task-create', 'task-edit', 'task-link', 'task-unlink', 'note-create', 'note-edit'];
  if (keepQueue) {
    failure = 'Use --keep-queue alone with ping or a non-empty notes/tasks search.';
    const search = ['notes', 'tasks'].includes(command.op) && typeof command.query === 'string'
      && command.query.trim() && Object.keys(command).length === 2;
    if (process.argv.length !== 3 || !(plainPing(command) || search)) throw Error();
  }
  if (command.op === 'draw') {
    let drawing;
    try {
      drawing = prepare(command, process.argv.slice(2));
    } catch (error) {
      failure = error instanceof DrawingError ? error.message : 'Cannot prepare drawing';
      throw Error();
    }
    if (drawing.preview) return console.log(JSON.stringify(drawing.preview));
    command = drawing.command;
  } else if (!reads.includes(command.op) && !(writes.includes(command.op) && process.argv[2] === '--write')) {
    failure = 'Unsupported operation or missing --write';
    throw Error();
  }
  if (!token || !Number.isSafeInteger(personal) || personal <= 0 || personal === manager) throw Error();
  const me = await call('getMe');
  if (!me.is_bot || me.id !== personal) {
    failure = 'Unexpected personal bot';
    throw Error();
  }
  if ((await call('getWebhookInfo')).url) {
    failure = 'Use a dedicated personal bot without a webhook';
    throw Error();
  }
  let result = await exchange(command);
  if (command.op === 'draw' && !result.error) {
    failure = 'Drawing not confirmed. Read the note before retrying.';
    if (result.key !== (command.key ?? 'note:' + command.request) ||
        result.revision !== command.revision + 1 || 'part' in result) throw Error();
  }
  if (result.part !== undefined && !command.offset) {
    let json = result.part;
    while (result.next !== null) {
      if (result.next !== json.length || json.length > 1000000) throw Error();
      result = await exchange({ ...command, request: randomUUID(), offset: result.next });
      if (result.part === undefined) throw Error();
      json += result.part;
    }
    result = { data: JSON.parse(json) };
  }
  console.log(JSON.stringify(result));
  if (result.error) process.exitCode = 1;
}

try {
  await main();
} catch {
  console.error(failure);
  process.exitCode = 1;
}
