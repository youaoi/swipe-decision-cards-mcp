import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startApp } from '../src/app.mjs';
import { createNotifier, nextDigestTime } from '../src/notify.mjs';
import { createStore } from '../src/store.mjs';

async function setup(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-test-'));
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const app = await startApp({ dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, undoSeconds: 0, ...options });
  const mcpBase = `http://127.0.0.1:${app.mcpPort}`;
  const webBase = `http://127.0.0.1:${app.webPort}`;
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${mcpBase}/mcp`), {
    requestInit: { headers: { authorization: 'Bearer test-key' } },
  }));
  t.after(async () => {
    await client.close();
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const body = result.content[0].text;
    return result.isError ? { error: body } : JSON.parse(body);
  };
  const post = async (url, body, headers = { 'x-cards-client': 'web' }) => {
    const res = await fetch(`${webBase}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { app, call, post, mcpBase, webBase, client };
}

const card = (extra = {}) => ({
  project: 'game', guidelines_rev: 1, asker: 'agent-a', title: '件名', question: 'この形で実装します。よいですか？',
  yes_label: '実装する', no_label: '見送る', yes_reason: '前回の指摘を反映したため', ...extra,
});

test('認証と公開範囲', async (t) => {
  const { mcpBase, webBase } = await setup(t);
  assert.equal((await fetch(`${mcpBase}/mcp`, { method: 'POST' })).status, 401);
  assert.equal((await fetch(`${mcpBase}/mcp`, { method: 'POST', headers: { authorization: 'Bearer wrong' } })).status, 401);
  assert.equal((await fetch(`${mcpBase}/api/state`)).status, 404, 'MCP 側の口から画面の API は見えない');
  assert.equal((await fetch(`${mcpBase}/healthz`)).status, 200);
  assert.equal((await fetch(`${webBase}/mcp`)).status, 404);
  const foreignHost = await new Promise((resolve) => {
    http.get(`${webBase}/api/state`, { headers: { host: 'evil.example' } }, (res) => resolve(res.statusCode));
  });
  assert.equal(foreignHost, 403);
});

test('方針の版と文字数の制限', async (t) => {
  const { call } = await setup(t);
  assert.match((await call('create_card', card())).error, /ありません/);
  const { project } = await call('update_project', { project: 'game', name: 'サンプル' });
  assert.equal(project.guidelines_rev, 1);
  assert.match((await call('create_card', card({ guidelines_rev: 9 }))).error, /方針/);
  assert.match((await call('create_card', card({ question: 'あ'.repeat(161) }))).error, /160文字/);
  assert.match((await call('create_card', card({ no_label: '' }))).error, /no_label/);
  assert.ok((await call('create_card', card({ question: '😀'.repeat(160) }))).card_id);
  const changed = await call('update_project', { project: 'game', card_guidelines: '短く書く' });
  assert.equal(changed.project.guidelines_rev, 2);
  assert.match((await call('create_card', card())).error, /短く書く/);
});

test('回答・条件つき承認・取り消し・聞き返し', async (t) => {
  const { call, post } = await setup(t);
  await call('update_project', { project: 'game' });
  const { card_id } = await call('create_card', card());
  const answer = (body) => post(`/api/cards/${card_id}/answer`, { rev: 1, decision: 'approve', ...body });

  assert.equal((await post(`/api/cards/${card_id}/answer`, { rev: 1, decision: 'approve' }, {})).status, 403, '独自ヘッダーなしは拒否');
  assert.equal((await answer({ reasons: ['ない理由'] })).status, 400);
  assert.equal((await answer({ decision: 'other' })).status, 400);
  assert.equal((await answer({ reasons: ['条件あり'], note: 'iPad の確認後' })).status, 200);
  let got = await call('get_card', { card_id });
  assert.equal(got.status, 'answered');
  assert.equal(got.verdict.approved, true);
  assert.equal(got.verdict.has_conditions, true);

  assert.equal((await call('reply_card', { card_id, text: '確認しました' })).rev, 2);
  got = await call('get_card', { card_id });
  assert.equal(got.status, 'open');
  assert.equal(got.verdict, null);
  assert.equal(got.history.length, 1, '前の回答は履歴に残る');
  assert.equal((await answer({})).status, 409, '古い rev では回答できない');

  await post(`/api/cards/${card_id}/answer`, { rev: 2, decision: 'other', reasons: ['保留'] });
  assert.equal((await call('get_card', { card_id })).status, 'hold');
  await post(`/api/cards/${card_id}/answer`, { rev: 2, decision: 'other', reasons: ['前提が違う'] });
  assert.equal((await call('get_card', { card_id })).status, 'returned');
});

test('確定前の回答は AI に見せず、取り消せる', async (t) => {
  const { call, post, webBase } = await setup(t, { undoSeconds: 60 });
  await call('update_project', { project: 'game' });
  const { card_id } = await call('create_card', card());
  const answered = await post(`/api/cards/${card_id}/answer`, { rev: 1, decision: 'approve', method: 'swipe' });
  assert.equal(answered.body.card.status, 'answered');
  assert.equal((await call('get_card', { card_id })).status, 'open');
  assert.equal((await call('get_card', { card_id })).verdict, null);
  assert.equal((await post(`/api/cards/${card_id}/undo`, { response_id: answered.body.response_id })).status, 200);
  const state = await (await fetch(`${webBase}/api/state`)).json();
  assert.equal(state.cards[0].status, 'open');
});

test('重要カードはスワイプで承認できない', async (t) => {
  const { call, post } = await setup(t);
  await call('update_project', { project: 'game' });
  const { card_id } = await call('create_card', card({ risk: 'high' }));
  const url = `/api/cards/${card_id}/answer`;
  assert.equal((await post(url, { rev: 1, decision: 'approve', method: 'swipe' })).status, 403);
  assert.equal((await post(url, { rev: 1, decision: 'approve', method: 'button' })).status, 403);
  assert.equal((await post(url, { rev: 1, decision: 'approve', method: 'sheet' })).status, 200);
});

test('選択式は予想した選択肢が初期値', async (t) => {
  const { call, post } = await setup(t);
  await call('update_project', { project: 'game' });
  const { card_id } = await call('create_card', card({
    kind: 'choice', no_label: undefined,
    options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], predicted: ['b'],
  }));
  const { body } = await post(`/api/cards/${card_id}/answer`, { rev: 1, decision: 'approve' });
  assert.deepEqual(body.card.verdict.selected, ['b']);
});

test('添付のアップロードは1回だけで、HTML は表示させない', async (t) => {
  const { call, webBase } = await setup(t);
  await call('update_project', { project: 'game' });
  const image = await call('create_upload', { project: 'game', filename: 'shot.png' });
  const page = await call('create_upload', { project: 'game', filename: 'evil.html' });
  const put = (url, body) => fetch(url, { method: 'PUT', body });
  assert.equal((await put(image.upload_url, 'PNGDATA')).status, 201);
  assert.equal((await put(image.upload_url, 'PNGDATA')).status, 404, '使用済みの URL は使えない');
  assert.equal((await put(page.upload_url, '<script>1</script>')).status, 201);
  const { card_id } = await call('create_card', card({ attachments: [{ upload_id: image.upload_id }, { upload_id: page.upload_id }] }));
  const [first, second] = (await call('get_card', { card_id })).attachments;
  const shown = await fetch(`${webBase}/files/game/${first.id}`, { headers: { range: 'bytes=0-2' } });
  assert.equal(shown.status, 206);
  assert.equal(shown.headers.get('content-type'), 'image/png');
  assert.equal(await shown.text(), 'PNG');
  const downloaded = await fetch(`${webBase}/files/game/${second.id}`);
  assert.equal(downloaded.headers.get('content-type'), 'application/octet-stream');
  assert.match(downloaded.headers.get('content-disposition'), /^attachment/);
});

test('通知: urgent は即時、normal は30分ごとにまとめる', async (t) => {
  const received = [];
  const ntfy = http.createServer((req, res) => {
    received.push(req.headers);
    res.end('ok');
  });
  await new Promise((r) => ntfy.listen(0, '127.0.0.1', r));
  t.after(() => ntfy.close());
  const { call, app } = await setup(t, { ntfyUrl: `http://127.0.0.1:${ntfy.address().port}/topic`, webUrl: 'https://mac.example:8445' });
  await call('update_project', { project: 'game' });
  await call('create_card', card({ urgency: 'normal' }));
  await call('create_card', card({ urgency: 'low' }));
  const { card_id } = await call('create_card', card({ urgency: 'urgent' }));
  for (let i = 0; i < 50 && !received.length; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.equal(received.length, 1);
  assert.equal(received[0].click, `https://mac.example:8445/#card=${card_id}`);
  assert.equal(app.store.dueNotifications().length, 0);

  const at = (h, m) => new Date(2026, 0, 1, h, m);
  const time = (value) => new Date(value).toTimeString().slice(0, 5);
  assert.equal(time(nextDigestTime(30, at(14, 0))), '14:30');
  assert.equal(time(nextDigestTime(30, at(14, 29))), '14:30');
  assert.equal(time(nextDigestTime(30, at(14, 30))), '15:00');
  assert.equal(new Date(nextDigestTime(30, at(23, 45))).getDate(), 2);
});

test('型の確認と、重要カードの設定は起動オプションが必要', async (t) => {
  const { call, webBase } = await setup(t);
  await call('update_project', { project: 'game' });
  assert.match((await call('update_project', { project: 'game', allow_swipe_high_risk: 'false' })).error, /true か false/);
  assert.match((await call('update_project', { project: 'game', allow_swipe_high_risk: true })).error, /allow-high-risk-swipe/);
  assert.match((await call('create_card', card({ blocking: 'false' }))).error, /blocking/);
  const url = `${webBase}/api/cards/c_00/answer`;
  const headers = { 'x-cards-client': 'web' };
  assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, origin: 'null' }, body: '{}' })).status, 403);
  assert.equal((await fetch(url, { method: 'POST', headers, body: 'null' })).status, 400);
});

test('起動オプションで許可すると、重要カードをスワイプで承認できる', async (t) => {
  const { call, post } = await setup(t, { allowHighRiskSwipe: true });
  await call('update_project', { project: 'game', allow_swipe_high_risk: true });
  const { card_id } = await call('create_card', card({ risk: 'high' }));
  const url = `/api/cards/${card_id}/answer`;
  assert.equal((await post(url, { rev: 1, decision: 'approve', method: 'swipe' })).status, 200);
  assert.equal((await call('get_card', { card_id })).verdict.revised, false);
  await post(url, { rev: 1, decision: 'reject' });
  assert.equal((await call('get_card', { card_id })).verdict.revised, true);
});

test('通知の失敗は再送し、5回で諦める', async (t) => {
  let clock = Date.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-retry-'));
  const store = createStore({ dataDir: dir, now: () => clock });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  store.updateProject({ project: 'game' });
  const { id } = store.createCard(card({ urgency: 'urgent' }));
  let calls = 0;
  const notifier = createNotifier({
    store, ntfyUrl: 'http://ntfy.invalid/t', log: () => {},
    fetchImpl: async () => {
      calls += 1;
      return { ok: false, status: 500 };
    },
  });
  notifier.schedule(store.getCard(id));
  for (let i = 0; i < 10; i += 1) {
    await new Promise((r) => setImmediate(r));
    await notifier.flush();
    clock += 3600_000;
  }
  assert.equal(calls, 5);
});

test('時刻指定だった 0.1.0 のデータを引き継ぐ', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-migrate-'));
  const old = new DatabaseSync(path.join(dir, 'system.sqlite'));
  old.exec(`CREATE TABLE projects(slug TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, emoji TEXT NOT NULL,
    guidelines TEXT NOT NULL, guidelines_rev INTEGER NOT NULL, reasons TEXT NOT NULL,
    digest_hours TEXT NOT NULL, allow_swipe_high_risk INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO projects VALUES('game','旧','#6d4ad9','🎲','方針',3,'{"approve":[],"reject":[],"other":[]}','[9,13,18]',0,'2026-01-01','2026-01-01')`);
  old.close();
  const store = createStore({ dataDir: dir });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(store.getProject('game').digest_minutes, 30);
  assert.equal(store.updateProject({ project: 'game', digest_minutes: 60 }).digest_minutes, 60);
  assert.equal(store.getProject('game').guidelines_rev, 3);
  assert.equal(store.updateProject({ project: 'site' }).digest_minutes, 30);
});
