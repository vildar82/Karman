// Use a dedicated bot with a single consumer. Never log Bot API URLs or raw errors.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const manager = 9116516595;
const token = process.env.KARMAN_PERSONAL_TOKEN;
const personal = Number(process.env.KARMAN_PERSONAL_ID);
let failure = 'Check personal bot settings and JSON on stdin';
async function call(method, body = {}) {
  failure = method + ' failed. Check the result before retrying.';
  const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000), redirect: 'error',
  });
  const payload = await response.json();
  if (!response.ok || !payload.ok) throw Error();
  return payload.result;
}

function trusted(message) {
  return message?.from?.id === manager && message.from.is_bot && message.chat?.id === manager
    && message.chat.type === 'private' && !message.forward_origin && !message.via_bot && !message.business_connection_id;
}

async function exchange(command) {
  const request = command.request ?? randomUUID();
  const text = '/k ' + JSON.stringify({ ...command, request });
  failure = 'Invalid request UUID or command longer than 4096 characters';
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(request) || text.length > 4096) throw Error();
  const pending = await call('getUpdates', { timeout: 0 });
  failure = 'Dedicated bot queue contains unrelated messages. No command sent.';
  if (pending.length >= 100 || pending.some(u => !trusted(u.message))) throw Error();
  const before = new Set(pending.map(u => u.update_id));
  const sent = await call('sendMessage', { chat_id: manager, text, protect_content: true,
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
      if (updates.slice(0, index + 1).every(u => trusted(u.message))) {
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

try {
  if (!token || !Number.isSafeInteger(personal) || personal <= 0 || personal === manager) throw Error();
  const command = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  if (!command || typeof command.op !== 'string') throw Error();
  const reads = ['ping', 'tasks', 'notes', 'task-read', 'note-read'];
  const writes = ['task-create', 'task-edit', 'task-link', 'task-unlink', 'note-create', 'note-edit'];
  if (!reads.includes(command.op) && !(writes.includes(command.op) && process.argv[2] === '--write')) {
    failure = 'Unsupported operation or missing --write';
    throw Error();
  }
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
} catch {
  console.error(failure);
  process.exitCode = 1;
}
