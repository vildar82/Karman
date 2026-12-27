import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

function simulate(mode, args = [], command = { op: 'notes', query: 'test' }) {
  const mock = `
    let request, drawing, offset = 0;
    globalThis.fetch = async (url, options) => {
      if (process.env.MODE === 'offline') process.exit(4);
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
        if (process.env.MODE === 'draw') {
          if (command.op !== 'draw' || !body.protect_content || body.text.length > 4096 || drawing) process.exit(5);
          drawing = {key:command.key ?? 'note:' + command.request, revision:command.revision + 1, items:command.items};
        } else if (process.env.MODE === 'repeat') {
          const { fields } = command;
          if (command.op !== 'task-edit' || command.revision !== 2 || fields.dueAt !== 1956902400000 ||
            fields.repeat.zone !== 'Europe/Berlin' || fields.repeat.weekdays.join() !== '1,3') process.exit(5);
        } else if (command.op !== (ping ? 'ping' : 'notes')) throw Error();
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
          const page = process.env.MODE === 'repeat' ? {revision:3} :
            process.env.MODE === 'ping' ? {connected:true} : offset ? {part:'2]',next:null} : {part:'[1,',next:3};
          result = [{update_id:2,message:{chat:{id,type:'private'},from:{id,is_bot:true},
            text:'K1 '+request+' '+JSON.stringify(drawing ?? page)}}];
        }
      }
      return {ok:true,json:async()=>({ok:true,result})};
    };`;
  return spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(mock),
    fileURLToPath(new URL('./personal.mjs', import.meta.url)), ...args], {
    env: { MODE: mode, TEMP: process.env.TEMP, SystemRoot: process.env.SystemRoot,
      ...(mode === 'offline' ? {} : { KARMAN_PERSONAL_ID: '123', KARMAN_PERSONAL_TOKEN: 'fake' }) },
    encoding: 'utf8', input: JSON.stringify(command), timeout: 5000,
  });
}

test('client joins verified pages', () => {
  const result = simulate('normal');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { data: [1,2] });
});

const drawing = {
  op: 'draw', request: randomUUID(), title: 'Схема', revision: 0, items: [
    { type: 'rectangle', id: 'a', x: 0, y: 0, width: 180, height: 90, text: 'Идея', group: 'start' },
    { type: 'ellipse', id: 'b', x: 0, y: 190, width: 180, height: 90, text: 'План' },
    { type: 'arrow', from: 'a', to: 'b', text: 'оценить', size: 16 },
    { type: 'text', x: 0, y: 305, text: '<script>&' },
  ],
};

test('offline preview escapes labels and authorizes only this exact draft with --write', () => {
  const preview = simulate('offline', [], drawing);
  assert.equal(preview.status, 0, preview.stderr);
  const { svg, prepared, characters } = JSON.parse(preview.stdout);
  const image = readFileSync(svg, 'utf8');
  unlinkSync(svg);
  rmdirSync(dirname(svg));
  assert.match(image, /Идея/);
  assert.match(image, /&lt;script&gt;&amp;/);
  assert.doesNotMatch(image, /<script/);
  assert.ok(characters < JSON.stringify(drawing).length);
  assert.match(simulate('offline', ['--write'], drawing).stderr, /Preview/);
  const args = ['--write', prepared];
  assert.match(simulate('offline', args, { ...drawing, title: 'Changed' }).stderr, /Preview/);
  assert.match(simulate('offline', ['--keep-queue'], drawing).stderr, /Use --keep-queue alone/);
  const result = simulate('draw', args, drawing);
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.key, 'note:' + drawing.request);
  assert.deepEqual(receipt.items[2], ['arrow', 'a', 'b', 'оценить', 16, null, null]);
  assert.equal(receipt.items[3][3], '<script>&');
});

test('bad geometry, unsafe SVG values and commands too large after packing never reach Telegram', () => {
  const shape = drawing.items[0];
  for (const item of [{ ...shape, width: 2001 }, { ...shape, fill: 'url(x)' }, { ...shape, text: 'A'.repeat(80) },
    { ...shape, link: 'x' }, drawing.items[2]]) {
    assert.equal(simulate('offline', [], { ...drawing, items: [item] }).status, 1);
  }
  const items = Array(24).fill({ type: 'text', x: 0, y: 0, text: 'ю'.repeat(200) });
  assert.match(simulate('offline', [], { ...drawing, items }).stderr, /4096/);
});

test('one compact Telegram request preserves a long append and its exact revision', () => {
  const items = Array.from({ length: 52 }, (_, i) => ({
    type: 'rectangle', id: 'n' + i, x: 0, y: i * 90, width: 160, height: 70, text: 'Шаг ' + i,
  }));
  const append = { op: 'draw', request: randomUUID(), key: 'first:sketch', revision: 7, items };
  assert.ok(JSON.stringify(append).length > 4096);
  const preview = simulate('offline', [], append);
  assert.equal(preview.status, 0, preview.stderr);
  const { svg, prepared } = JSON.parse(preview.stdout);
  unlinkSync(svg);
  rmdirSync(dirname(svg));
  const args = ['--write', prepared];
  assert.match(simulate('offline', args, { ...append, revision: 8 }).stderr, /Preview/);
  const result = simulate('draw', args, append);
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.revision, 8);
  assert.deepEqual(receipt.items.map(item => item[6]), items.map(item => item.text));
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

test('only write mode passes the exact deadline and repeat rule to the personal bot', () => {
  const command = { op: 'task-edit', id: randomUUID(), revision: 2, fields: { dueAt: 1956902400000,
    repeat: { unit: 'week', interval: 2, weekdays: [1, 3], zone: 'Europe/Berlin' } } };
  assert.match(simulate('repeat', [], command).stderr, /missing --write/);
  assert.match(simulate('repeat', ['--keep-queue'], command).stderr, /Use --keep-queue alone/);
  const result = simulate('repeat', ['--write'], command);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { revision: 3 });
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
