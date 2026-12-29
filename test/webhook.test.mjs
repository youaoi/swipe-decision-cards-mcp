import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startApp } from '../src/app.mjs';
import { callTool, connect } from '../src/client.mjs';
import { createStore } from '../src/store.mjs';
import { checkWebhook, createAnswerWebhook, signWebhook } from '../src/webhook.mjs';

const KEY = Buffer.alloc(32, 7);
const SECRET = `whsec_${KEY.toString('base64')}`;

function setup(t, status = () => 200) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-webhook-'));
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const store = createStore({ dataDir: dir, lang: 'en', now: () => clock });
  const sent = [];
  const logs = [];
  const webhook = createAnswerWebhook({
    store, url: 'https://hook.example/secret-path', key: KEY, now: () => clock, log: (line) => logs.push(line),
    fetchImpl: async (url, init) => {
      sent.push({ url, ...init });
      const code = status();
      return new Response('ignored', { status: code });
    },
  });
  t.after(async () => {
    await webhook.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  store.updateProject({ project: 'game' });
  const create = () => store.createCard({
    project: 'game', guidelines_rev: 1, asker: 'a', title: 't', question: 'q', yes_label: 'Yes', no_label: 'No', yes_reason: 'r',
  });
  const later = async (ms) => {
    clock += ms;
    await webhook.flush();
  };
  return { store, webhook, sent, logs, create, later };
}

test('署名は Standard Webhooks の形', () => {
  const expected = crypto.createHmac('sha256', KEY).update('msg_1.100.{}').digest('base64');
  assert.equal(signWebhook(KEY, 'msg_1', 100, '{}'), `v1,${expected}`);
});

test('確定してから送り、本文は ID と状態だけ', async (t) => {
  const { store, sent, create, later } = setup(t);
  const card = create();
  store.answer(card.id, { rev: 1, decision: 'approve', note: 'private condition' });
  await later(4000);
  assert.equal(sent.length, 0);
  await later(2000);
  assert.equal(sent.length, 1);
  const { headers, body, redirect } = sent[0];
  assert.equal(redirect, 'error');
  assert.equal(headers['webhook-signature'], signWebhook(KEY, headers['webhook-id'], headers['webhook-timestamp'], body));
  const parsed = JSON.parse(body);
  assert.equal(parsed.type, 'card.answered');
  assert.deepEqual(Object.keys(parsed.data), ['card_id', 'project', 'rev', 'response_id', 'status']);
  assert.equal(parsed.data.status, 'answered');
  assert.doesNotMatch(body, /private|approve/);
  await later(60_000);
  assert.equal(sent.length, 1);
});

test('取り消し、内容の更新、確定前のクローズは送らず、答え直しは最新だけ送る', async (t) => {
  const { store, sent, create, later } = setup(t);
  const undone = create();
  store.undo(undone.id, store.answer(undone.id, { rev: 1, decision: 'approve' }).response_id);
  const updated = create();
  store.answer(updated.id, { rev: 1, decision: 'approve' });
  store.updateCard({ card_id: updated.id, patch: { title: 'x' } });
  const closed = create();
  store.answer(closed.id, { rev: 1, decision: 'approve' });
  store.updateCard({ card_id: closed.id, close_reason: 'gone' });
  await later(10_000);
  assert.equal(sent.length, 0);

  const redone = create();
  store.answer(redone.id, { rev: 1, decision: 'approve' });
  await later(3000);
  const second = store.answer(redone.id, { rev: 1, decision: 'reject' }).response_id;
  await later(3000); // 1回目は確定したが、答え直し中なので待つ
  assert.equal(sent.length, 0);
  await later(10_000);
  assert.deepEqual(sent.map((s) => JSON.parse(s.body).data.response_id), [second]);

  // 答え直しを取り消したら、前の回答を送る
  const back = create();
  const first = store.answer(back.id, { rev: 1, decision: 'approve' }).response_id;
  await later(3000);
  const again = store.answer(back.id, { rev: 1, decision: 'reject' }).response_id;
  await later(3000);
  store.undo(back.id, again);
  await later(10_000);
  assert.equal(JSON.parse(sent.at(-1).body).data.response_id, first);
  assert.equal(sent.length, 2);
});

test('早く確定した回答は、取り消しの時間を待たずに送る', async (t) => {
  const { store, sent, create, later } = setup(t);
  const card = create();
  const { response_id: responseId } = store.answer(card.id, { rev: 1, decision: 'approve' });
  await later(1000);
  store.settle(card.id, responseId);
  await later(100);
  assert.deepEqual(sent.map((s) => JSON.parse(s.body).data.response_id), [responseId]);
  await later(60_000);
  assert.equal(sent.length, 1);
});

test('取り消しの時間内に人が終わらせた保留は、1回だけ送る', async (t) => {
  const { store, sent, create, later } = setup(t);
  const card = create();
  const { response_id: response } = store.answer(card.id, { rev: 1, decision: 'other', reasons: ['On hold'] });
  store.finish(card.id, response);
  await later(0);
  assert.equal(sent.length, 1);
  store.reopen(card.id, response);
  await later(10_000);
  assert.equal(sent.length, 1);
});

test('失敗は同じ id で5回まで送り、URL をログに出さない', async (t) => {
  const { store, sent, logs, create, later } = setup(t, () => 500);
  const card = create();
  store.answer(card.id, { rev: 1, decision: 'reject' });
  for (let i = 0; i < 8; i += 1) await later(10 * 60_000);
  assert.equal(sent.length, 5);
  assert.equal(new Set(sent.map((s) => s.headers['webhook-id'])).size, 1);
  assert.equal(new Set(sent.map((s) => s.headers['webhook-signature'])).size, 5);
  assert.equal(logs.length, 5);
  assert.doesNotMatch(logs.join(), /hook\.example|secret-path/);
});

test('不正な設定では起動せず、値を出さない', () => {
  assert.equal(checkWebhook({}), null);
  assert.equal(checkWebhook({ url: 'http://127.0.0.1:9/x', secret: SECRET }).key.length, 32);
  const bad = [
    { url: 'https://hook.example/secret-path' },
    { secret: SECRET },
    { url: 'http://hook.example/secret-path', secret: SECRET },
    { url: 'https://user:pw@hook.example/secret-path', secret: SECRET },
    { url: 'secret-path', secret: SECRET },
    { url: 'https://hook.example/secret-path', secret: KEY.toString('base64') },
    { url: 'https://hook.example/secret-path', secret: `whsec_${Buffer.alloc(8).toString('base64')}` },
    { url: 'https://hook.example/secret-path', secret: `whsec_${Buffer.alloc(65).toString('base64')}` },
  ];
  for (const input of bad) {
    assert.throws(() => checkWebhook(input), (error) => !/secret-path|whsec_[A-Za-z0-9]{10}|pw@/.test(error.message), JSON.stringify(input));
  }
});

test('サーバーから送り、リダイレクトは追わない。設定は有効かどうかだけを返す', async (t) => {
  const hits = [];
  const receiver = http.createServer((req, res) => {
    hits.push(req.url);
    req.resume();
    res.writeHead(302, { location: '/other' }).end();
  });
  await new Promise((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-webhook-app-'));
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const logs = [];
  t.mock.method(console, 'error', (line) => logs.push(line));
  const app = await startApp({
    dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, undoSeconds: 0, lang: 'en', auth: 'off',
    answerWebhook: { url: `http://127.0.0.1:${receiver.address().port}/hook`, secret: SECRET },
  });
  t.after(async () => {
    await app.close();
    receiver.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const conn = connect({ url: `http://127.0.0.1:${app.mcpPort}`, apiKeyFile });
  await callTool(conn, 'update_project', { project: 'game' });
  const settings = JSON.stringify(await callTool(conn, 'get_settings'));
  assert.match(settings, /"answer_webhook_configured":true/);
  assert.doesNotMatch(settings, /whsec_|\/hook/);
  const card = await callTool(conn, 'create_card', {
    project: 'game', guidelines_rev: 1, asker: 'a', title: 't', question: 'q', yes_label: 'Yes', no_label: 'No', yes_reason: 'r',
  });
  app.store.answer(card.card_id, { rev: 1, decision: 'approve' });
  for (let i = 0; i < 100 && !logs.length; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(hits, ['/hook']);
  assert.match(logs.join(), /answer webhook failed: TypeError/);
});

test('閉じる前に確定した回答は、閉じた後も送る', async (t) => {
  const { store, sent, create, later } = setup(t, (() => { let n = 0; return () => (n++ ? 200 : 500); })());
  const card = create();
  store.answer(card.id, { rev: 1, decision: 'other', reasons: ['On hold'] });
  await later(10_000); // 1回目は失敗して、再送を待つ
  store.updateCard({ card_id: card.id, close_reason: 'done' });
  await later(120_000);
  assert.equal(sent.length, 2);
  assert.equal(JSON.parse(sent[1].body).data.status, 'hold');
});
