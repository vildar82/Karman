import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function simulate(mode, args = [], command = { op: 'notes', query: 'test' }) {
  const mock = `
    let request, offset = 0;
    globalThis.fetch = async (url, options) => {
      const body = JSON.parse(options.body);
      const method = url.split('/').pop();
      const id = 9116516595;
      let result;
      if (method === 'getMe') result = {id:123,is_bot:true};
      if (method === 'getWebhookInfo') result = {url:''};
      if (method === 'sendMessage') {
        const command = JSON.parse(body.text.slice(3));
        const ping = process.env.MODE === 'ping';
        if (body.chat_id !== (ping ? '@karman_notes_bot' : id)) throw Error();
        if (command.op !== (ping ? 'ping' : 'notes')) throw Error();
        if (process.env.MODE === 'disabled') {
          return {ok:false,json:async()=>({ok:false,description:'Bad Request: BOT_TO_BOT_DISABLED private-detail'})};
        }
        request = command.request;
        offset = command.offset ?? 0;
        result = {chat:{id}};
      }
      if (method === 'getUpdates') {
        const other = {update_id:1,message:{from:{id:999}}};
        if (process.env.MODE === 'full') result = Array(100).fill(other);
        else if (process.env.MODE === 'foreign') result = [other];
        else if (process.env.MODE === 'keep' || process.env.MODE === 'clean') {
          if ('offset' in body) process.exit(3);
          result = [{update_id:2,message:{chat:{id,type:'private'},from:{id,is_bot:true},
            text:'K1 '+request+' {"data":[1]}' }}, other];
          if (request) {
            const reply = {chat:{id,type:'private'},from:{id,is_bot:true},text:'K1 '+request+' {"data":[]}'};
            result.push({update_id:3,message:{...reply,forward_origin:{}}}, {update_id:4,message:reply});
          }
          if (process.env.MODE === 'clean') result = request ? result.slice(-1) : [];
        }
        else if (body.offset || !request) { result = []; request = null; }
        else {
          const page = process.env.MODE === 'ping' ? {connected:true} : offset ? {part:'2]',next:null} : {part:'[1,',next:3};
          result = [{update_id:2,message:{chat:{id,type:'private'},from:{id,is_bot:true},
            text:'K1 '+request+' '+JSON.stringify(page)}}];
        }
      }
      return {ok:true,json:async()=>({ok:true,result})};
    };`;
  return spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(mock),
    fileURLToPath(new URL('./personal.mjs', import.meta.url)), ...args], {
    env: { ...process.env, KARMAN_PERSONAL_ID: '123', KARMAN_PERSONAL_TOKEN: 'fake', MODE: mode },
    encoding: 'utf8', input: JSON.stringify(command), timeout: 5000,
  });
}

test('client joins verified pages', () => {
  const result = simulate('normal');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { data: [1,2] });
});

test('client refuses a shared queue', () => {
  const result = simulate('foreign');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No command sent/);
});

test('ping verifies access without requesting records', () => {
  const result = simulate('ping', [], {op:'ping'});
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { connected: true });
});

test('writes require an explicit switch', () => {
  assert.match(simulate('write', [], {op:'task-create'}).stderr, /missing --write/);
});

test('diagnostic search ignores stale and forwarded replies without acknowledging any updates', () => {
  const result = simulate('keep', ['--keep-queue']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {data:[]});
  assert.equal(simulate('clean', ['--keep-queue']).status, 0);
  assert.match(simulate('full', ['--keep-queue']).stderr, /queue is full/);
});

test('diagnostics cannot list records, write or be combined with write mode', () => {
  for (const command of [{op:'notes'}, {op:'tasks',query:' '}, {op:'task-create'}, {op:'note-read'}]) {
    assert.match(simulate('keep', ['--keep-queue'], command).stderr, /Use --keep-queue alone/);
  }
  assert.match(simulate('keep', ['--write','--keep-queue'], {op:'ping'}).stderr, /Use --keep-queue alone/);
});

test('Bot-to-Bot errors include guidance but never echo Telegram details', () => {
  const result = simulate('disabled');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Enable Bot-to-Bot/);
  assert.doesNotMatch(result.stderr, /private-detail/);
});
