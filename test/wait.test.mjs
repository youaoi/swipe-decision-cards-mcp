import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import diagnostics from 'node:diagnostics_channel';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { fileURLToPath } from 'node:url';
import { startApp } from '../src/app.mjs';
import { callTool, connect, waitRemote } from '../src/client.mjs';
import { createNotifier } from '../src/notify.mjs';
import { createStore } from '../src/store.mjs';
import { checkWait, createCheck, waitCommandFor, waitForCard, waitQuery } from '../src/wait.mjs';

const CLI = fileURLToPath(new URL('../bin/cli.mjs', import.meta.url));

// 別プロセスで CLI を動かす。CARDS_* の指定は、呼び出し元の環境から引き継がない
function runCli(args, env = {}) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CARDS_')));
  const child = spawn(process.execPath, [CLI, ...args], { env: { ...inherited, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = { stdout: '', stderr: '' };
  child.stdout.on('data', (d) => { out.stdout += d; });
  child.stderr.on('data', (d) => { out.stderr += d; });
  const guard = setTimeout(() => child.kill(), 20_000);
  out.exited = new Promise((resolve) => child.on('close', (code) => { clearTimeout(guard); resolve(code); }));
  out.child = child;
  return out;
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const CARD = { asker: 'a', title: 'T', question: 'Build it?', yes_label: 'Build', no_label: 'Skip', yes_reason: 'ok' };

// 時刻を動かせる store
function fakeStore(t, { undoSeconds = 0 } = {}) {
  const clock = { now: Date.parse('2026-01-01T00:00:00Z') };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-check-'));
  const store = createStore({ dataDir: dir, lang: 'en', undoSeconds, now: () => clock.now });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  store.updateProject({ project: 'game' });
  const create = () => store.createCard({ project: 'game', guidelines_rev: 1, ...CARD }).id;
  return { store, clock, create, dir };
}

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

test('wait_command は、全体かプロジェクトの設定がオフなら返さない', async (t) => {
  const { app, call, create } = await setup(t, { waitCommand: true });
  const rules = async () => (await call('get_project', { project: 'game' })).fixed_rules.filter((rule) => rule.includes('wait_command')).length;
  assert.ok((await create()).wait_command);
  assert.equal(await rules(), 1);
  assert.equal((await call('get_settings')).settings.wait_command, true);

  // プロジェクトだけオフ。ほかのプロジェクトは返す
  await call('update_project', { project: 'game', wait_command: false });
  assert.equal((await create()).wait_command, undefined);
  assert.equal(await rules(), 0);
  await call('update_project', { project: 'other' });
  assert.equal(app.store.getProject('other').wait_command, true);

  // 全体オフは、プロジェクトがオンでも返さない。指定しない項目は変えない
  await call('update_project', { project: 'game', wait_command: true });
  await call('update_settings', { wait_command: false });
  await call('update_settings', { language: 'en' });
  assert.equal(app.store.getSettings().wait_command, false);
  assert.equal((await create()).wait_command, undefined);
  assert.equal(await rules(), 0);

  await call('update_settings', { wait_command: true });
  assert.ok((await create()).wait_command);
  assert.throws(() => app.store.updateSettings({ wait_command: 'false' }));
  assert.throws(() => app.store.updateProject({ project: 'game', wait_command: 0 }));

  // 画面の API でも切り替えられる
  const post = (path, body) => fetch(`http://127.0.0.1:${app.webPort}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-cards-client': 'web' }, body: JSON.stringify(body),
  }).then((res) => res.json());
  assert.equal((await post('/api/settings', { wait_command: false })).settings.wait_command, false);
  assert.equal((await post('/api/projects/game', { wait_command: false })).project.wait_command, false);
});

test('wait_command の列がないデータは、オンとして移行する', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-wait-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createStore({ dataDir: dir, lang: 'en' });
  store.updateProject({ project: 'game' });
  store.close();
  const db = new DatabaseSync(path.join(dir, 'system.sqlite'));
  db.exec('ALTER TABLE projects DROP COLUMN wait_command');
  db.close();
  // 移行前でも、読み取り専用（wait コマンド）で開ける
  const readOnly = createStore({ dataDir: dir, readOnly: true });
  assert.equal(readOnly.getProject('game').wait_command, true);
  readOnly.close();
  const reopened = createStore({ dataDir: dir, lang: 'en' });
  t.after(() => reopened.close());
  assert.equal(reopened.getProject('game').wait_command, true);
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

test('複数カード：all と any、途中で open に戻るカード、重複と上限', (t) => {
  const { store, create } = fakeStore(t);
  const [a, b] = [create(), create()];
  const all = waitQuery({ cardIds: [a, b, a] });
  assert.deepEqual(all, { cardIds: [a, b], mode: 'all' });
  store.answer(a, { rev: 1, decision: 'approve' });
  const partial = checkWait(store, all);
  assert.deepEqual([partial.done, partial.cards.map((c) => c.card_id), partial.pending], [false, [a], [b]]);
  assert.equal(checkWait(store, { cardIds: [a, b], mode: 'any' }).done, true);
  // 回答済みのカードが直されて open に戻れば、また待つ
  store.updateCard({ card_id: a, patch: { title: 'T2' } });
  store.answer(b, { rev: 1, decision: 'reject' });
  assert.deepEqual(checkWait(store, all).pending, [a]);
  store.answer(a, { rev: 2, decision: 'approve' });
  assert.equal(checkWait(store, all).done, true);

  const many = Array.from({ length: 21 }, (_, i) => `c_${i}`);
  assert.throws(() => waitQuery({ cardIds: many }), { key: 'error.waitCards' });
  assert.throws(() => waitQuery({ cardIds: [a], project: 'game' }), { key: 'error.waitTarget' });
  assert.throws(() => waitQuery({}), { key: 'error.waitTarget' });
  assert.throws(() => waitQuery({ cardIds: [a], mode: 'some' }), { key: 'error.oneOf' });
  assert.throws(() => waitQuery({ project: 'game', since: 'x' }), { key: 'error.waitSince' });
});

test('プロジェクトの待ち：取り消した回答とクローズでは返らず、cursor で間の回答を拾う', (t) => {
  const { store, clock, create } = fakeStore(t, { undoSeconds: 5 });
  const [a, b, c] = [create(), create(), create()];
  const since = clock.now;
  clock.now += 10;
  const { response_id: undone } = store.answer(a, { rev: 1, decision: 'approve' });
  store.undo(a, undone);
  store.updateCard({ card_id: b, close_reason: 'done' });
  clock.now += 60_000;
  const none = checkWait(store, { project: 'game', since });
  assert.deepEqual([none.done, none.cards, none.cursor], [false, [], clock.now - 1000]);

  store.answer(c, { rev: 1, decision: 'approve' });
  clock.now += 6000;
  const found = checkWait(store, { project: 'game', since: none.cursor });
  assert.deepEqual([found.done, found.cards.map((x) => x.card_id)], [true, [c]]);
  assert.equal(checkWait(store, { project: 'game', since: found.cursor }).done, false);

  // 答え直しの取り消し可能な間は、cursor を回答の手前に止める。取り消せば、前の回答を拾える
  store.answer(a, { rev: 1, decision: 'approve' });
  const before = found.cursor;
  clock.now += 6000;
  const redo = store.answer(a, { rev: 1, decision: 'reject' });
  const changing = checkWait(store, { project: 'game', since: before });
  assert.equal(changing.done, false);
  store.undo(a, redo.response_id);
  const after = checkWait(store, { project: 'game', since: changing.cursor });
  assert.deepEqual(after.cards.map((x) => [x.card_id, x.verdict.approved]), [[a, true]]);
  assert.throws(() => checkWait(store, { project: 'nothing' }), { key: 'error.noProject' });
});

test('読み取り専用：稼働中と終了後に読め、書けず、古い形は変えない', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-readonly-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const writer = createStore({ dataDir: dir, lang: 'en', undoSeconds: 0 });
  writer.updateProject({ project: 'game' });
  writer.updateProject({ project: 'empty' });
  const { id } = writer.createCard({ project: 'game', guidelines_rev: 1, ...CARD });
  const running = createStore({ dataDir: dir, readOnly: true });
  assert.equal(running.getCard(id).status, 'open');
  writer.answer(id, { rev: 1, decision: 'approve' });
  assert.equal(running.getCard(id).verdict.approved, true);
  assert.throws(() => running.updateProject({ project: 'game', name: 'X' }), /readonly/i);
  assert.deepEqual(running.answeredSince('empty', 0, Date.now()), []);
  running.close();
  writer.close();
  assert.equal(fs.existsSync(path.join(dir, 'system.sqlite-wal')), false);
  const stopped = createStore({ dataDir: dir, readOnly: true });
  assert.equal(stopped.getCard(id).status, 'answered');
  stopped.close();

  const db = new DatabaseSync(path.join(dir, 'system.sqlite'));
  db.exec('ALTER TABLE projects DROP COLUMN paused');
  db.close();
  assert.throws(() => createStore({ dataDir: dir, readOnly: true }), { key: 'error.oldData' });
  const failed = spawnSync(process.execPath, [CLI, 'wait', '--card', id, '--data-dir', dir, '--lang', 'en'], { encoding: 'utf8' });
  assert.deepEqual([failed.status, /older format/.test(failed.stderr)], [1, true]);
  const check = new DatabaseSync(path.join(dir, 'system.sqlite'), { readOnly: true });
  assert.ok(!check.prepare('PRAGMA table_info(projects)').all().some((c) => c.name === 'paused'));
  check.close();
});

test('GET /wait：認証、指定の誤り、保留の時間切れ、切断、停止', async (t) => {
  const { app, create } = await setup(t);
  const { card_id: id } = await create();
  const base = `http://127.0.0.1:${app.mcpPort}/wait`;
  const get = (query, init = {}) => fetch(`${base}?${query}`, { ...init, headers: { authorization: 'Bearer test-key' } });
  assert.equal((await fetch(`${base}?card=${id}`)).status, 401);
  assert.equal((await get(`card=${id}`, { method: 'POST' })).status, 405);
  for (const query of ['', `card=${id}&project=game`, `card=${id}&hold=56`, `card=${id}&mode=x`]) {
    assert.equal((await get(query)).status, 400, query);
  }
  assert.equal((await get('card=c_none&hold=0')).status, 404);
  assert.equal((await get('project=nothing&hold=0')).status, 404);

  const started = Date.now();
  const late = await (await get(`card=${id}&hold=1`)).json();
  assert.deepEqual([late.done, late.pending], [false, [id]]);
  assert.ok(Date.now() - started >= 900);

  const abort = new AbortController();
  const aborted = get(`card=${id}&hold=25`, { signal: abort.signal });
  setTimeout(() => abort.abort(), 100);
  await assert.rejects(aborted);

  // 待っている途中で回答が付けば返る。待っても回答は作られない
  const waiting = get(`card=${id}&hold=25`);
  await pause(200);
  assert.equal(app.store.getCard(id, 'human').history.length, 0);
  app.store.answer(id, { rev: 1, decision: 'approve' });
  const answered = await (await waiting).json();
  assert.deepEqual([answered.done, answered.cards[0].verdict.approved], [true, true]);

  // 待っている間に止められる
  const second = (await create()).card_id;
  const hanging = assert.rejects(get(`card=${second}&hold=25`));
  await pause(100);
  await app.close();
  await hanging;
  app.close = async () => {};
});

test('wait --url：別プロセスで待ち、サーバーの再起動をまたぐ', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-url-'));
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const options = { dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, undoSeconds: 0, lang: 'en', auth: 'off' };
  let app = await startApp(options);
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  app.store.updateProject({ project: 'game' });
  const [a, b] = [0, 1].map(() => app.store.createCard({ project: 'game', guidelines_rev: 1, ...CARD }).id);
  const port = app.mcpPort;
  const url = `http://127.0.0.1:${port}/mcp`;

  // 両方が待ち始めたのを確かめてから止める。プロジェクトは、起点の cursor を受け取った後の2回目の接続
  const seen = [];
  const onRequest = ({ request }) => seen.push(request.url);
  diagnostics.subscribe('http.server.request.start', onRequest);
  t.after(() => diagnostics.unsubscribe('http.server.request.start', onRequest));
  const single = runCli(['wait', '--card', a], { CARDS_URL: url, CARDS_API_KEY_FILE: apiKeyFile });
  const project = runCli(['wait', '--url', url, '--api-key-file', apiKeyFile, '--project', 'game']);
  for (let i = 0; i < 400 && !(seen.some((u) => u.includes(`card=${a}`)) && seen.some((u) => u.includes('since='))); i += 1) await pause(50);
  assert.ok(seen.some((u) => u.includes(`card=${a}`)) && seen.some((u) => u.includes('since=')), single.stderr + project.stderr);
  await app.close();
  app = await startApp({ ...options, mcpPort: port });
  app.store.answer(a, { rev: 1, decision: 'approve' });
  assert.equal(await single.exited, 0, single.stderr);
  assert.deepEqual(Object.keys(JSON.parse(single.stdout)), ['done', 'card_id', 'rev', 'status', 'verdict']);
  assert.equal(await project.exited, 0, project.stderr);
  assert.equal(JSON.parse(project.stdout).cards[0].card_id, a);

  const conn = connect({ url, apiKeyFile });
  const late = await waitRemote(conn, { cardIds: [a, b], mode: 'all' }, { timeoutMs: 0 });
  assert.deepEqual([late.done, late.pending], [false, [b]]);
  const timedOut = runCli(['wait', '--url', url, '--api-key-file', apiKeyFile, '--card', b, '--timeout', '0.01']);
  assert.equal(await timedOut.exited, 2, timedOut.stderr);
  assert.deepEqual(JSON.parse(timedOut.stdout), { done: false, card_id: b, rev: 1, status: 'open' });
  await assert.rejects(waitRemote(conn, { cardIds: ['c_none'] }, { timeoutMs: 60_000 }), /c_none/);
  await assert.rejects(waitRemote({ ...conn, key: 'wrong' }, { cardIds: [b] }, { timeoutMs: 60_000 }), /Unauthorized/);
  await assert.rejects(waitRemote({ base: 'http://127.0.0.1:1', key: 'k' }, { cardIds: [b] }, { timeoutMs: 100, retryMs: 20 }), /Cannot reach/);

  // 転送は追わず、すぐ失敗する
  const redirect = http.createServer((req, res) => res.writeHead(302, { location: `http://127.0.0.1:${port}${req.url}` }).end());
  await new Promise((resolve) => redirect.listen(0, '127.0.0.1', resolve));
  t.after(() => redirect.close());
  await assert.rejects(waitRemote({ base: `http://127.0.0.1:${redirect.address().port}`, key: 'test-key' }, { cardIds: [b] }, { timeoutMs: 60_000 }), /redirect/);
});

test('wait_command の形：npx と name はパスを含まない', async (t) => {
  const args = { cardIds: ['c_a', 'c_b'], dataDir: '/tmp/data', version: '1.2.3' };
  assert.equal(waitCommandFor({ ...args, format: 'npx' }), "npx -y swipe-decision-cards-mcp@1.2.3 wait --card 'c_a' --card 'c_b'");
  assert.equal(waitCommandFor({ ...args, format: 'name' }), "swipe-decision-cards-mcp wait --card 'c_a' --card 'c_b'");
  assert.match(waitCommandFor(args), /--card 'c_a' --card 'c_b' --data-dir '/);
  const named = await setup(t, { waitCommandFormat: 'name' });
  assert.match((await named.create()).wait_command, /^swipe-decision-cards-mcp wait --card 'c_/);
  await assert.rejects(setup(t, { waitCommandFormat: 'x' }), /wait command format/);
});

test('取り消せる時間は 0〜60 秒', async (t) => {
  for (const undoSeconds of [-1, 61, 1.5]) await assert.rejects(setup(t, { undoSeconds }), /undo seconds/);
  const { app, create } = await setup(t);
  const { card_id: id } = await create();
  assert.equal(app.store.answer(id, { rev: 1, decision: 'approve' }).undo_seconds, 0);
  const bad = spawnSync(process.execPath, [CLI, '--undo-seconds', '61'], { encoding: 'utf8' });
  assert.deepEqual([bad.status, /--undo-seconds must be/.test(bad.stderr)], [1, true]);
});

test('プロジェクトの待ち：答え直し中より後の回答は次の回にし、同じ回答を繰り返さない。回答後に閉じたカードは返す', (t) => {
  const { store, clock, create } = fakeStore(t, { undoSeconds: 5 });
  const [a, b, c] = [create(), create(), create()];
  const since = clock.now;
  clock.now += 10;
  store.answer(c, { rev: 1, decision: 'approve' });
  store.updateCard({ card_id: c, close_reason: 'done' });
  clock.now += 6000;
  store.answer(a, { rev: 1, decision: 'approve' });
  clock.now += 6000;
  store.answer(b, { rev: 1, decision: 'approve' });
  clock.now += 7000;
  store.answer(a, { rev: 1, decision: 'reject' });
  const first = checkWait(store, { project: 'game', since });
  assert.deepEqual(first.cards.map((x) => [x.card_id, x.status]), [[c, 'closed']]);
  clock.now += 7000;
  const second = checkWait(store, { project: 'game', since: first.cursor });
  assert.deepEqual(second.cards.map((x) => x.card_id), [b, a]);
  assert.equal(checkWait(store, { project: 'game', since: second.cursor }).done, false);

  // 余裕の時間内に答え直しが確定したカードは、次の回に1度だけ返る
  store.answer(b, { rev: 1, decision: 'reject' });
  clock.now += 5500;
  const early = checkWait(store, { project: 'game', since: second.cursor });
  assert.equal(early.done, false);
  clock.now += 1000;
  assert.deepEqual(checkWait(store, { project: 'game', since: early.cursor }).cards.map((x) => x.card_id), [b]);
});

test('createCheck は、調べ終えた cursor を次の起点にする', (t) => {
  const { store, clock } = fakeStore(t);
  const starts = [];
  const spy = { ...store, answeredSince: (slug, since, until) => (starts.push(since), store.answeredSince(slug, since, until)) };
  const first = clock.now;
  const check = createCheck(spy, { project: 'game', since: first });
  clock.now += 5000;
  check();
  clock.now += 5000;
  check();
  assert.deepEqual(starts, [first, first + 4000]);
});

test('GET /wait の同時数は50まで。超えたら 429', async (t) => {
  const { app, create } = await setup(t);
  const { card_id: id } = await create();
  const abort = new AbortController();
  const get = (hold) => fetch(`http://127.0.0.1:${app.mcpPort}/wait?card=${id}&hold=${hold}`, { headers: { authorization: 'Bearer test-key' }, signal: abort.signal });
  const held = Array.from({ length: 50 }, () => get(25).catch(() => {}));
  await pause(500);
  assert.equal((await get(0)).status, 429);
  abort.abort();
  await Promise.all(held);
  await pause(200);
  const after = await fetch(`http://127.0.0.1:${app.mcpPort}/wait?card=${id}&hold=0`, { headers: { authorization: 'Bearer test-key' } });
  assert.equal(after.status, 200);
});

// 応答を順に返すだけのサーバー
async function stubServer(t, respond) {
  const server = http.createServer((req, res) => {
    const [status, body] = respond(req);
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { base: `http://127.0.0.1:${server.address().port}`, key: 'k' };
}

test('waitRemote は 5xx と 429 を再試行し、プロジェクトの初回の失敗はエラーにする', async (t) => {
  const statuses = [429, 500, 520, 524, 530];
  const conn = await stubServer(t, () => (statuses.length ? [statuses.shift(), {}] : [200, { done: true }]));
  assert.deepEqual(await waitRemote(conn, { cardIds: ['c_a'] }, { timeoutMs: 30_000, retryMs: 10 }), { done: true });
  assert.equal(statuses.length, 0);

  let calls = 0;
  const down = await stubServer(t, () => (calls += 1, [503, {}]));
  await assert.rejects(waitRemote(down, { project: 'game' }, { timeoutMs: 30_000, retryMs: 10 }), /503/);
  assert.equal(calls, 1);
});

test('空の CARDS_URL は未指定。64KB を超える出力も切れない', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-large-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createStore({ dataDir: dir, lang: 'en', undoSeconds: 0 });
  store.updateProject({ project: 'game' });
  const ids = Array.from({ length: 20 }, () => store.createCard({ project: 'game', guidelines_rev: 1, ...CARD }).id);
  for (const id of ids) store.answer(id, { rev: 1, decision: 'reject', note: 'n' });
  // 出力を大きくする
  const db = new DatabaseSync(path.join(dir, 'projects', 'game.sqlite'));
  db.prepare('UPDATE responses SET note = ?').run('x'.repeat(20_000));
  db.close();
  store.close();
  const run = runCli(['wait', ...ids.flatMap((id) => ['--card', id])], { CARDS_URL: '', CARDS_DATA_DIR: dir });
  assert.equal(await run.exited, 0, run.stderr);
  assert.ok(run.stdout.length > 400_000);
  assert.equal(JSON.parse(run.stdout).cards.length, 20);
});

test('CARDS_UNDO_SECONDS で取り消せる時間を指定できる', async (t) => {
  const bad = spawnSync(process.execPath, [CLI], { encoding: 'utf8', env: { ...process.env, CARDS_UNDO_SECONDS: '61' } });
  assert.deepEqual([bad.status, /--undo-seconds must be/.test(bad.stderr)], [1, true]);

  const freePort = () => new Promise((resolve) => {
    const server = http.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-undo-'));
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const [mcpPort, webPort] = [await freePort(), await freePort()];
  const server = runCli(['--api-key-file', apiKeyFile, '--data-dir', dir, '--mcp-port', String(mcpPort), '--web-port', String(webPort), '--auth', 'off'], { CARDS_UNDO_SECONDS: '42' });
  t.after(async () => {
    server.child.kill();
    await server.exited;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  while (!server.stderr.includes('Web ')) await pause(50);
  const conn = connect({ url: `http://127.0.0.1:${mcpPort}`, apiKeyFile });
  await callTool(conn, 'update_project', { project: 'game' });
  const { card_id: id } = await callTool(conn, 'create_card', { project: 'game', guidelines_rev: 1, ...CARD });
  const res = await fetch(`http://127.0.0.1:${webPort}/api/cards/${id}/answer`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-cards-client': 'web' }, body: JSON.stringify({ rev: 1, decision: 'approve' }),
  });
  assert.equal((await res.json()).undo_seconds, 42);
});

test('回答が確定した時刻には索引があり、待ちの検索で使われる', (t) => {
  const { store, create, dir } = fakeStore(t);
  create();
  store.answeredSince('game', 0, 1);
  const db = new DatabaseSync(path.join(dir, 'projects', 'game.sqlite'), { readOnly: true });
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT card_id, MAX(effective_at) FROM responses
    WHERE undone_at IS NULL AND effective_at > ? AND effective_at <= ? GROUP BY +card_id ORDER BY 2`).all(0, 1);
  db.close();
  assert.ok(plan.some((row) => row.detail.includes('responses_effective')));
});

test('--idle は、設定がオンなら待っているカードの通知の予定を早める', async (t) => {
  const { store, create, dir } = fakeStore(t);
  const [a, b] = [create(), create()];
  const later = Date.now() + 3_600_000;
  store.enqueue(a, 1, later);
  store.enqueue(b, 1, later);
  const row = (id) => store.pendingNotifications().find((n) => n.card_id === id);
  const run = async () => {
    const child = runCli(['wait', '--card', a, '--idle', '--timeout', '0.01', '--data-dir', dir]);
    assert.equal(await child.exited, 2, child.stderr);
    assert.equal(child.stderr, '');
  };
  await run();
  assert.equal(row(a).due_at, later, '設定がオフなら変えない');

  store.updateSettings({ notify_idle: true });
  await run();
  const first = row(a).due_at;
  assert.ok(first <= Date.now() + 30_000 && row(a).idle === 1);
  assert.equal(row(b).due_at, later, '待っていないカードは変えない');
  await run();
  assert.equal(row(a).due_at, first, 'もう一度待っても、遅らせない');

  const bad = runCli(['wait', '--project', 'game', '--idle', '--data-dir', dir]);
  assert.notEqual(await bad.exited, 0);
});

test('GET /wait の idle も、同じように早める', async (t) => {
  const { app, call, create } = await setup(t, { ntfyUrl: 'http://127.0.0.1:9/x' });
  app.store.updateSettings({ notify_idle: true });
  const { card_id: id } = await create();
  const row = () => app.store.pendingNotifications().find((n) => n.card_id === id);
  const get = (extra) => fetch(`http://127.0.0.1:${app.mcpPort}/wait?card=${id}&hold=0${extra}`, { headers: { authorization: 'Bearer test-key' } });
  await get('');
  assert.equal(row().idle, 0);
  await get('&idle=1');
  assert.equal(row().idle, 1);
  assert.ok(row().due_at <= Date.now() + 30_000);
  assert.equal((await call('get_settings')).settings.notify_idle, true);
});

test('手が空いて早めた通知は、そう伝わる文になる', async (t) => {
  const { store, clock, create } = fakeStore(t);
  store.updateSettings({ notify_idle: true });
  const sent = [];
  const notifier = createNotifier({
    store, ntfyUrl: 'http://ntfy.invalid/x', now: () => clock.now,
    fetchImpl: async (url, init) => { sent.push(init); return { ok: true }; },
  });
  const [a, b] = [create(), create()];
  for (const id of [a, b]) notifier.schedule(store.getCard(id));
  store.markIdle([a, b]);
  notifier.reschedule(undefined, { digest: true });
  clock.now += 31_000;
  await notifier.flush();
  assert.equal(sent.length, 1);
  assert.match(sent[0].headers.Title, /An agent is waiting \(2/);
});

test('早めた通知が通知しない時間帯に当たると目印を外し、解除すれば他と一緒に早まる', async (t) => {
  const { store, clock, create } = fakeStore(t);
  const hhmm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  store.updateSettings({ notify_idle: true, quiet_start: hhmm(clock.now - 3_600_000), quiet_end: hhmm(clock.now + 3_600_000) });
  const notifier = createNotifier({ store, ntfyUrl: 'http://ntfy.invalid/x', now: () => clock.now, fetchImpl: async () => ({ ok: true }) });
  const a = create();
  notifier.schedule(store.getCard(a));
  store.markIdle([a]);
  clock.now += 31_000;
  await notifier.flush();
  const [row] = store.pendingNotifications();
  assert.equal(row.idle, 0);
  assert.ok(row.due_at > clock.now + 60_000);

  store.updateSettings({ quiet_start: '', quiet_end: '' });
  notifier.reschedule();
  assert.ok(store.pendingNotifications()[0].due_at < row.due_at);
});

test('送る予定がすぐの分は、遅らせずに目印だけを付ける', (t) => {
  const { store, clock, create } = fakeStore(t);
  store.updateSettings({ notify_idle: true });
  const a = create();
  store.enqueue(a, 1, clock.now + 5000);
  store.markIdle([a]);
  const [row] = store.pendingNotifications();
  assert.deepEqual([row.idle, row.due_at], [1, clock.now + 5000]);
});

test('--url で待つ場合、idle を付けるのはサーバーに届くまで', async (t) => {
  const urls = [];
  const server = http.createServer((req, res) => {
    urls.push(req.url);
    res.end(JSON.stringify({ done: urls.length > 1, card_id: 'c_a' }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  await waitRemote({ base: `http://127.0.0.1:${server.address().port}`, apiKey: 'k' }, { cardIds: ['c_a'], idle: true }, { timeoutMs: 20_000, retryMs: 10 });
  assert.deepEqual(urls.map((u) => u.includes('idle=1')), [true, false]);
});
