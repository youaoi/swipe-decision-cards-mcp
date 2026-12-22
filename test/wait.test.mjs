import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startApp } from '../src/app.mjs';
import { createStore } from '../src/store.mjs';
import { waitForCard } from '../src/wait.mjs';

async function setup(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-wait-'));
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const app = await startApp({ dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, undoSeconds: 0, lang: 'en', auth: 'off', ...options });
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${app.mcpPort}/mcp`), {
    requestInit: { headers: { authorization: 'Bearer test-key' } },
  }));
  t.after(async () => {
    await client.close();
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const call = async (name, args = {}) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  const create = async () => {
    await call('update_project', { project: 'game', name: 'Game' });
    return call('create_card', {
      project: 'game', guidelines_rev: 1, asker: 'a', title: 'T', question: 'Build it?', yes_label: 'Build', no_label: 'Skip', yes_reason: 'ok',
    });
  };
  return { app, call, create, client };
}

test('wait_command は、指定したときだけ create_card が返す', async (t) => {
  const off = await setup(t);
  assert.equal((await off.create()).wait_command, undefined);
  assert.equal((await off.call('get_settings')).server.wait_command_available, undefined);

  const on = await setup(t, { waitCommand: true });
  const created = await on.create();
  assert.match(created.wait_command, /bin\/cli\.mjs' wait --card '[^']+' --data-dir '/);
  assert.equal((await on.call('get_settings')).server.wait_command_available, true);
});

test('waitForCard は回答で返り、時間切れも伝える', async () => {
  let status = 'open';
  const store = { getCard: () => ({ id: 'c_x', rev: 1, status, verdict: status === 'open' ? null : { approved: true } }) };
  let clock = 0;
  const sleep = async (ms) => { clock += ms; if (clock >= 4000) status = 'answered'; };
  const answered = await waitForCard({ store, cardId: 'c_x', timeoutMs: 60_000, intervalMs: 2000, sleep, now: () => clock });
  assert.deepEqual([answered.done, answered.status, answered.verdict.approved], [true, 'answered', true]);

  status = 'open'; clock = 0;
  const late = await waitForCard({ store, cardId: 'c_x', timeoutMs: 3000, intervalMs: 2000, sleep: async (ms) => { clock += ms; }, now: () => clock });
  assert.deepEqual([late.done, late.status], [false, 'open']);
});

test('wait コマンドは、別のプロセスから回答を待って終了する', async (t) => {
  const { app, create } = await setup(t, { waitCommand: true });
  const { card_id: id, wait_command: command } = await create();
  const child = spawn('/bin/sh', ['-c', command], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const exited = new Promise((resolve) => child.on('close', resolve));
  const guard = setTimeout(() => child.kill(), 20_000);
  t.after(() => clearTimeout(guard));
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(child.exitCode, null, '回答前は待ち続ける');
  app.store.answer(id, { rev: 1, decision: 'approve' });
  assert.equal(await exited, 0);
  const result = JSON.parse(out);
  assert.deepEqual([result.done, result.card_id, result.status, result.verdict.approved], [true, id, 'answered', true]);

  // 待つ時間を過ぎたら、終了コード 2
  const second = (await create()).wait_command.replace(" wait ", " wait --timeout 0.01 ");
  const timedOut = spawnSync('/bin/sh', ['-c', second], { encoding: 'utf8' });
  assert.equal(timedOut.status, 2);
  assert.equal(JSON.parse(timedOut.stdout).done, false);
});

test('wait_command の案内は、オプションが有効なときだけ載せる', async (t) => {
  const off = await setup(t);
  const on = await setup(t, { waitCommand: true });
  const rules = async (s) => (await s.call('get_project', { project: 'game' })).fixed_rules.join('\n');
  await off.call('update_project', { project: 'game', name: 'G' });
  await on.call('update_project', { project: 'game', name: 'G' });
  assert.doesNotMatch(await rules(off), /wait_command/);
  assert.match(await rules(on), /wait_command/);
  const desc = async (s) => (await s.client.listTools()).tools.find((x) => x.name === 'create_card').description;
  assert.doesNotMatch(await desc(off), /wait_command/);
  assert.match(await desc(on), /wait_command/);
});

test('答え直しの取り消し可能な時間内は、verdict.changing が付き、wait は待ち続ける', async (t) => {
  let now = Date.parse('2026-01-01T00:00:00Z');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-changing-'));
  const store = createStore({ dataDir: dir, lang: 'en', undoSeconds: 5, now: () => now });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  store.updateProject({ project: 'game' });
  const { id } = store.createCard({ project: 'game', guidelines_rev: 1, asker: 'a', title: 'T', question: 'Build it?', yes_label: 'Build', no_label: 'Skip', yes_reason: 'ok' });
  store.answer(id, { rev: 1, decision: 'approve', method: 'button' });
  assert.equal(store.getCard(id).verdict, null);
  now += 6000;
  assert.equal(store.getCard(id).verdict.changing, undefined);
  store.answer(id, { rev: 1, decision: 'reject', method: 'button' });
  const pending = store.getCard(id);
  assert.equal(pending.verdict.approved, true);
  assert.equal(pending.verdict.changing, true);
  const waiting = await waitForCard({ store, cardId: id, timeoutMs: 0 });
  assert.equal(waiting.done, false);
  now += 6000;
  assert.equal(store.getCard(id).verdict.approved, false);
  assert.equal(store.getCard(id).verdict.changing, undefined);
});
