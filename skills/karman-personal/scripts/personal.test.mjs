import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function simulate(mode) {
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
        if (body.chat_id !== id || command.op !== (process.env.MODE === 'ping' ? 'ping' : 'notes')) throw Error();
        request = command.request;
        offset = command.offset ?? 0;
        result = {chat:{id}};
      }
      if (method === 'getUpdates') {
        const other = {update_id:1,message:{from:{id:999}}};
        if (process.env.MODE === 'foreign') result = [other];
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
    fileURLToPath(new URL('./personal.mjs', import.meta.url))], {
    env: { ...process.env, KARMAN_PERSONAL_ID: '123', KARMAN_PERSONAL_TOKEN: 'fake', MODE: mode },
    encoding: 'utf8', input: JSON.stringify({op: mode === 'ping' ? 'ping' : mode === 'write' ? 'task-create' : 'notes'}), timeout: 5000,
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
  const result = simulate('ping');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { connected: true });
});

test('writes require an explicit switch', () => {
  assert.match(simulate('write').stderr, /missing --write/);
});
