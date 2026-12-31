import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startApp, startLanguage } from '../src/app.mjs';
import { baseUrlFrom } from '../src/mcp.mjs';
import { createNotifier, nextDigestTime, notifyRequest, quietUntil } from '../src/notify.mjs';
import { qrPage, registerUrl } from '../src/setup-qr.mjs';
import { createStore, normalizeNewlines } from '../src/store.mjs';
import { LANGUAGES, LOCALES, matchLanguage } from '../src/web/i18n.js';

async function setup(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-test-'));
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const app = await startApp({ dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, undoSeconds: 0, lang: 'ja', auth: 'off', ...options });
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

test('通知: 送り先に合わせて形式を変え、メンションを無効にする', () => {
  const sent = { title: '<!channel> & 確認', message: '@everyone [開く](https://evil.example)', url: 'https://mac.example:8445/#card=c_01' };
  const body = (target, value = sent) => JSON.parse(notifyRequest(target, value).body);

  assert.deepEqual(body('https://hooks.slack.com/services/T/B/x'), {
    text: `*&lt;!channel&gt; &amp; 確認*\n@everyone [開く](https://evil.example)\n${sent.url}`,
  });
  for (const target of ['https://discord.com/api/webhooks/1/x', 'https://ptb.discordapp.com/api/webhooks/1/x']) {
    const discord = body(target);
    assert.deepEqual(discord.allowed_mentions, { parse: [] });
    assert.ok(!discord.content.includes('](') && discord.content.endsWith(`\n${sent.url}`));
  }
  const long = body('https://discord.com/api/webhooks/1/x', { ...sent, message: '🎲'.repeat(2000) });
  assert.ok(long.content.length <= 2000 && long.content.endsWith(`…\n${sent.url}`));
  assert.equal(long.content, long.content.toWellFormed());

  // 本文にリンクがある通知（登録コードのお知らせなど）には、重ねて付けない
  const linked = body('https://hooks.slack.com/services/T/B/x', { title: 't', message: `開く\n${sent.url}`, url: sent.url });
  assert.equal(linked.text.split(sent.url).length, 2);

  const generic = body('https://example.com/hook?format=json');
  assert.deepEqual([generic.title, generic.message, generic.url], [sent.title, sent.message, sent.url]);
  assert.equal(generic.text, `${sent.title}\n${sent.message}\n${sent.url}`);

  // それ以外は ntfy の形式（自前の ntfy サーバーや、似た名前のホストを含む）
  for (const target of ['https://ntfy.sh/t', 'https://notdiscord.com/t', 'https://ntfy.example/t']) {
    const request = notifyRequest(target, sent);
    assert.equal(request.body, sent.message);
    assert.equal(request.headers.Click, sent.url);
  }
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
  const { paused, notify_normal, notify_urgent, digest_offset } = store.getProject('game');
  assert.deepEqual([paused, notify_normal, notify_urgent, digest_offset], [false, true, true, 0], '0.4.0 の列は初期値で足される');
  assert.deepEqual(store.listProjects().map((p) => p.slug), ['game', 'site']);
});

test('画面からの設定変更は、許可した項目と同じオリジンだけ', async (t) => {
  const { app, call, post, webBase } = await setup(t);
  await call('update_project', { project: 'game' });
  await call('update_project', { project: 'site' });
  const url = '/api/projects/game';

  assert.equal((await post(url, { paused: true }, {})).status, 403, '独自ヘッダーなし');
  assert.equal((await post(url, { paused: true }, { 'x-cards-client': 'web', origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(url, { slug: 'x' })).status, 400, '知らない項目');
  assert.equal((await post('/api/projects/none', { paused: true })).status, 404, '画面からは作れない');
  assert.equal((await post(url, { color: ['#aabbcc'] })).status, 400);
  assert.equal((await post(url, { allow_swipe_high_risk: true })).status, 403, '起動オプションなし');

  const changed = await post(url, { paused: true, notify_urgent: false, digest_offset: 15, position: 2 });
  assert.equal(changed.status, 200);
  assert.deepEqual([changed.body.project.paused, changed.body.project.notify_urgent, changed.body.project.digest_offset], [true, false, 15]);
  const state = await (await fetch(`${webBase}/api/state`)).json();
  assert.deepEqual(state.projects.map((p) => p.slug), ['site', 'game']);
  assert.deepEqual(state.server, { notify_configured: false, high_risk_swipe_available: false, default_language: 'ja', answer_image_edge: 1024, auth: 'off', push_public_key: app.push.publicKey });
  assert.equal(state.projects[1].guidelines_rev, 1, '表示や通知の変更では版を上げない');
  assert.match((await call('create_card', card())).notice, /一時停止/);

  assert.equal((await post('/api/settings', { quiet_start: '23:00' })).status, 400, '片方だけは不可');
  assert.equal((await post('/api/settings', { quiet_start: '25:00', quiet_end: '07:00' })).status, 400);
  assert.equal((await post('/api/settings', { quiet_start: '23:00', quiet_end: '07:00' })).status, 200);
  assert.equal((await call('get_settings')).settings.quiet_end, '07:00');
  assert.equal((await call('update_settings', { quiet_start: '', quiet_end: '' })).settings.quiet_start, '');
  // game は個別の設定（毎時15分）、site は全体に合わせている
  assert.equal((await post('/api/settings', { digest_minutes: 3 })).status, 400);
  assert.equal((await post('/api/settings', { digest_minutes: 60 })).body.settings.digest_minutes, 60);
  assert.equal((await call('update_settings', { digest_offset: 5 })).settings.digest_offset, 5);
  assert.deepEqual((await call('get_settings')).projects.map((p) => [p.digest_minutes, p.digest_offset]), [[60, 5], [30, 15]]);
  assert.equal((await post(url, { digest_minutes: 0 })).body.project.digest_minutes, 60, '0 で全体に合わせる');
  assert.equal((await post('/api/notifications/test', {})).status, 400, '通知先がない');

  assert.equal((await (await fetch(`${webBase}/api/state`)).json()).settings.project_order, 'recent', '既定は最近カードが追加された順');
  assert.equal((await post('/api/settings', { project_order: 'oldest' })).status, 400);
  assert.equal((await post('/api/settings', { project_order: 'manual' })).status, 200);
  assert.equal((await call('get_settings')).settings.project_order, 'manual');
});

test('アイコンとホーム画面用の設定を配る', async (t) => {
  const { webBase } = await setup(t);
  const html = await (await fetch(`${webBase}/`)).text();
  assert.match(html, /rel="icon"[^>]+href="\/icon\.svg"/);
  assert.match(html, /rel="apple-touch-icon"[^>]+href="\/apple-touch-icon\.png"/);
  const manifest = await (await fetch(`${webBase}/manifest.webmanifest`)).json();
  assert.ok(manifest.icons.length >= 3);
  for (const { src, type } of manifest.icons) {
    const res = await fetch(`${webBase}${src}`);
    assert.equal(res.status, 200, src);
    assert.equal(res.headers.get('content-type'), type);
    assert.equal((await res.arrayBuffer()).byteLength > 100, true);
  }
  assert.equal((await fetch(`${webBase}/icon.svg`)).headers.get('content-type'), 'image/svg+xml');
});

test('まとめ通知の分と、通知しない時間帯', () => {
  const at = (h, m, day = 1) => new Date(2026, 0, day, h, m);
  const time = (value) => new Date(value).toTimeString().slice(0, 5);
  assert.equal(time(nextDigestTime(30, at(14, 0), 10)), '14:10');
  assert.equal(time(nextDigestTime(30, at(14, 10), 10)), '14:40');
  assert.equal(time(nextDigestTime(60, at(14, 50), 15)), '15:15');
  assert.equal(time(nextDigestTime(15, at(14, 0), 40)), '14:10', '間隔より大きい分は、余りにそろえる');
  assert.equal(new Date(nextDigestTime(60, at(23, 30), 15)).getDate(), 2);
  assert.equal(time(nextDigestTime(60, at(23, 30), 15)), '00:15');

  const night = { quiet_start: '23:00', quiet_end: '07:00' };
  assert.equal(quietUntil(night, at(22, 59)), null);
  assert.equal(quietUntil(night, at(23, 0)), at(7, 0, 2).getTime());
  assert.equal(quietUntil(night, at(6, 59)), at(7, 0).getTime());
  assert.equal(quietUntil(night, at(7, 0)), null);
  assert.equal(quietUntil({ quiet_start: '12:00', quiet_end: '13:00' }, at(12, 30)), at(13, 0).getTime());
  assert.equal(quietUntil({ quiet_start: '', quiet_end: '' }, at(0, 0)), null);
});

test('通知: 一時停止と通知オフは送らず、時間帯の間は normal だけ待つ', async (t) => {
  let clock = new Date(2026, 0, 1, 23, 30).getTime();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-quiet-'));
  const store = createStore({ dataDir: dir, now: () => clock });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const titles = [];
  const notifier = createNotifier({
    store, ntfyUrl: 'http://ntfy.invalid/t', now: () => clock, log: () => {},
    fetchImpl: async (_url, { body }) => {
      titles.push(body);
      return { ok: true };
    },
  });
  const add = (project, extra) => {
    const created = store.createCard(card({ project, ...extra }));
    notifier.schedule(created);
    return created;
  };
  const tick = async (ms) => {
    clock += ms;
    await notifier.flush();
    await new Promise((r) => setImmediate(r));
  };
  store.updateProject({ project: 'game' });
  store.updateProject({ project: 'stop', paused: true });
  store.updateProject({ project: 'calm', notify_normal: false });
  store.updateSettings({ quiet_start: '23:00', quiet_end: '07:00' });

  add('stop', { urgency: 'urgent', question: '停止中' });
  add('calm', { urgency: 'normal', question: '通常オフ' });
  add('game', { urgency: 'normal', question: '通常' });
  add('calm', { urgency: 'urgent', question: '急ぎ' });
  await tick(3600_000);
  assert.deepEqual(titles, ['急ぎ'], '停止中と通常オフは送らず、通常は時間帯の後');
  store.updateProject({ project: 'stop', paused: false });
  await tick(7 * 3600_000);
  assert.deepEqual(titles, ['急ぎ', '通常'], '停止中に作られた分は、再開しても送らない');

  assert.deepEqual(await notifier.test(), { sent: true });
  await assert.rejects(notifier.test(), { key: 'error.testCooldown' });
});

test('送信待ちの時刻は、遅らせる理由がない限り動かさない', (t) => {
  let clock = new Date(2026, 0, 1, 10, 10).getTime();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-resched-'));
  const store = createStore({ dataDir: dir, now: () => clock });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const notifier = createNotifier({ store, ntfyUrl: 'http://ntfy.invalid/t', now: () => clock });
  const at = (h, m, day = 1) => new Date(2026, 0, day, h, m).getTime();
  const due = () => store.pendingNotifications()[0].due_at;
  store.updateProject({ project: 'game' });
  notifier.schedule(store.createCard(card()));
  assert.equal(due(), at(10, 30));

  clock = at(10, 31);
  notifier.reschedule();
  notifier.reschedule('game');
  assert.equal(due(), at(10, 30), '送る時刻を過ぎた分は後ろにずらさない');

  clock = at(10, 10);
  store.postpone(store.pendingNotifications()[0].id, at(11, 0));
  notifier.reschedule();
  assert.equal(due(), at(10, 30), '時間帯を外したら早める');

  store.updateProject({ project: 'game', digest_minutes: 1440 });
  notifier.reschedule();
  assert.equal(due(), at(10, 30), '全体の設定の変更では遅くしない');
  notifier.reschedule('game');
  assert.equal(due(), at(0, 0, 2), '間隔を変えたら新しい区切りにする');
});

test('起動オプションなしで設定を変えても、保存済みの重要カードの設定は消えない', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-risk-'));
  let store = createStore({ dataDir: dir, allowHighRiskSwipe: true });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  store.updateProject({ project: 'game', allow_swipe_high_risk: true });
  store.close();
  store = createStore({ dataDir: dir });
  assert.equal(store.updateProject({ project: 'game', name: '改名' }).allow_swipe_high_risk, false);
  store.close();
  store = createStore({ dataDir: dir, allowHighRiskSwipe: true });
  assert.equal(store.getProject('game').allow_swipe_high_risk, true);
});

test('アイコンは、好きな1文字にできる', async (t) => {
  const { app: { store } } = await setup(t);
  for (const emoji of ['👨‍👩‍👧‍👦', '🇯🇵', '1️⃣', '山', 'A', ' 🚀 ']) {
    assert.equal(store.updateProject({ project: 'game', emoji }).emoji, emoji.trim());
  }
  for (const emoji of ['AB', '🎲🎲', '', '   ', '\u202e', '\u0007', `a${'\u0301'.repeat(20)}`, 1]) {
    assert.throws(() => store.updateProject({ project: 'game', emoji }), undefined, JSON.stringify(emoji));
  }
  assert.equal(store.getProject('game').emoji, '🚀');
});

test('端末の登録用の QR は、https の回答画面があるときだけ作る', () => {
  assert.equal(registerUrl('https://cards.example.test:8445/', '012345'), 'https://cards.example.test:8445/#register=012345');
  for (const webUrl of [undefined, '', 'http://localhost:8793', 'not a url']) assert.equal(registerUrl(webUrl, '012345'), null);
  assert.match(qrPage('https://cards.example.test/#register=012345', '<注意>'), /<svg style=[\s\S]*&lt;注意&gt;/);
});

test('4言語の文言表は、同じキーと形を持つ', () => {
  const shape = (table) => Object.fromEntries(Object.entries(table).map(([key, value]) => [
    key, Array.isArray(value) ? value.length : typeof value === 'function' ? 'function' : typeof value,
  ]).sort());
  for (const code of Object.keys(LANGUAGES)) {
    assert.deepEqual(shape(LOCALES[code]), shape(LOCALES.ja), code);
    assert.equal(LOCALES[code]['rules.fixed']({ label: 10 }).length, LOCALES.ja['rules.fixed']({ label: 10 }).length, code);
    assert.ok(LOCALES[code]['defaults.reasons'].other.includes(LOCALES[code]['defaults.hold']), code);
  }
});

test('言語は、Web の設定、起動オプション、LANG、英語の順で決まる', async (t) => {
  assert.equal(matchLanguage('zh_TW.UTF-8'), 'zh-CN');
  assert.equal(startLanguage(undefined, { LANG: 'ko_KR.UTF-8' }), 'ko');
  assert.equal(startLanguage(undefined, { LANG: 'C' }), 'en');
  assert.equal(startLanguage('ja', { LANG: 'ko_KR.UTF-8' }), 'ja');
  assert.throws(() => startLanguage('fr', {}), /Unsupported/);

  const { call, post, webBase, client } = await setup(t, { lang: 'en' });
  const state = async () => (await fetch(`${webBase}/api/state`)).json();
  const manifest = async () => (await fetch(`${webBase}/manifest.webmanifest`)).json();
  await call('update_project', { project: 'game' });
  assert.equal((await state()).language, 'en');
  assert.equal((await state()).projects[0].reasons.other.at(-1), 'On hold');
  assert.equal((await call('get_project', { project: 'game' })).language.code, 'en');
  assert.match((await call('create_card', card({ title: 'x'.repeat(61) }))).error, /60 characters/);
  assert.equal((await call('create_card', card({ title: 'x'.repeat(60) }))).rev, 1);

  assert.equal((await post('/api/settings', { language: 'fr' })).status, 400);
  assert.equal((await post('/api/settings', { language: 'ko' })).status, 200);
  assert.equal((await state()).language, 'ko');
  assert.equal((await manifest()).name, '판단 카드');
  assert.equal((await state()).projects[0].reasons.other.at(-1), '보류', '初期値は切り替えに追随する');
  assert.equal((await post('/api/settings', { language: '' })).status, 200);
  assert.equal((await state()).language, 'en');
  const { tools } = await client.listTools();
  assert.match(tools.find((x) => x.name === 'create_card').description, /in English/);
});

test('編集した方針は切り替えても変わらず、どの言語の保留も保留になる', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-lang-'));
  const store = createStore({ dataDir: dir, lang: 'en', undoSeconds: 0 });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  store.updateProject({ project: 'game', card_guidelines: '自分で書いた方針' });
  const { id } = store.createCard(card({ guidelines_rev: 1 }));
  store.answer(id, { rev: 1, decision: 'other', reasons: ['On hold'] });
  store.updateSettings({ language: 'ja' });
  assert.equal(store.getProject('game').card_guidelines, '自分で書いた方針');
  assert.equal(store.getProject('game').reasons.other.at(-1), '保留');
  assert.equal(store.getCard(id).status, 'hold');
});

test('通知の文面は、選んだ言語になる', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-ntfy-'));
  const store = createStore({ dataDir: dir, lang: 'ko' });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const sent = [];
  const notifier = createNotifier({
    store, ntfyUrl: 'http://ntfy.invalid/t',
    fetchImpl: async (_url, { body }) => {
      sent.push(body);
      return { ok: true };
    },
  });
  await notifier.test();
  assert.deepEqual(sent, ['판단 카드의 알림 테스트입니다']);
});

test('言語を切り替えると方針を読み直させ、切り替え前のカードと理由も扱える', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-switch-'));
  const store = createStore({ dataDir: dir, lang: 'en', undoSeconds: 0 });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  store.updateProject({ project: 'game' });
  const { id } = store.createCard(card({ title: 'x'.repeat(45), yes_label: 'x'.repeat(15) }));
  assert.throws(() => store.updateSettings({ language: ['ja'] }), { key: 'error.language' });
  store.updateSettings({ language: 'ja' });
  assert.equal(store.getProject('game').guidelines_rev, 2);
  store.updateSettings({ language: 'ja' });
  assert.equal(store.getProject('game').guidelines_rev, 2, '同じ言語なら版を上げない');
  assert.equal(store.updateCard({ card_id: id, patch: { due_at: '2026-12-31T00:00:00Z' } }).rev, 2);
  assert.throws(() => store.updateCard({ card_id: id, patch: { title: 'x'.repeat(31) } }), { key: 'error.tooLong' });
  assert.equal(store.answer(id, { rev: 2, decision: 'other', reasons: ['On hold'] }).card.status, 'hold');
});

test('起動時に、通知先の URL とキーファイルを確かめる', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-start-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const apiKeyFile = path.join(dir, 'keys');
  const base = { dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, lang: 'ja' };
  fs.writeFileSync(apiKeyFile, '# コメントだけ\n\n');
  await assert.rejects(startApp(base), /API key file/);
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  for (const ntfyUrl of ['ntfy.sh/secret-topic', 'file:///secret-topic', 'https://user:pw@ntfy.sh/secret-topic']) {
    await assert.rejects(startApp({ ...base, ntfyUrl }), (error) => /ntfy URL/.test(error.message) && !error.message.includes('secret-topic'));
  }
});

test('キーファイルを書き換えると、再起動なしで反映する', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-keys-'));
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'old-key\n');
  const app = await startApp({ dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, lang: 'ja', auth: 'off' });
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const status = async (key) => (await fetch(`http://127.0.0.1:${app.mcpPort}/mcp`, { method: 'DELETE', headers: { authorization: `Bearer ${key}` } })).status;
  assert.notEqual(await status('old-key'), 401);
  fs.writeFileSync(apiKeyFile, 'new-longer-key\n');
  assert.equal(await status('old-key'), 401);
  assert.notEqual(await status('new-longer-key'), 401);
});

test('アップロード URL の Host と、応答ヘッダー', async (t) => {
  assert.equal(baseUrlFrom({ host: '127.0.0.1:8792' }), 'http://127.0.0.1:8792');
  assert.equal(baseUrlFrom({ host: 'cards.example.com' }), 'https://cards.example.com');
  assert.equal(baseUrlFrom({ host: "a.example'; touch /tmp/x; '" }), null);
  assert.equal(baseUrlFrom({}), null);
  assert.equal(baseUrlFrom({ host: "bad'host" }, 'https://public.example'), 'https://public.example');
  const { webBase } = await setup(t);
  assert.equal((await fetch(`${webBase}/`)).headers.get('cross-origin-resource-policy'), 'same-origin');
});

test('同じ添付は重ねられず、履歴には知っている項目だけ残る', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-attach-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createStore({ dataDir: dir, undoSeconds: 0, lang: 'ja' });
  t.after(() => store.close());
  store.updateProject({ project: 'game', name: 'ゲーム', extra: 'x'.repeat(1000) });
  const upload = store.createUpload({ project: 'game', filename: 'a.png' });
  const claimed = store.claimUpload(upload.token);
  fs.writeFileSync(claimed.filePath, 'png');
  store.finishUpload(claimed.id, 3);
  const item = { upload_id: upload.upload_id };
  assert.throws(() => store.createCard(card({ attachments: [item, item] })), { key: 'error.attachmentDuplicate' });
  assert.throws(() => store.createCard(card({ attachments: [item, { upload_id: [upload.upload_id] }] })), { key: 'error.attachmentDuplicate' });
  assert.equal(store.listCards().length, 0);
  assert.equal(store.createCard(card({ attachments: [item] })).attachments.length, 1);
  const db = new DatabaseSync(path.join(dir, 'system.sqlite'), { readOnly: true });
  t.after(() => db.close());
  assert.deepEqual(JSON.parse(db.prepare('SELECT changes FROM project_history').get().changes), { name: 'ゲーム' });
});

test('CLI は使い方を表示し、誤ったポートでは起動しない', () => {
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../bin/cli.mjs', import.meta.url)), ...args], { encoding: 'utf8', timeout: 10_000 });
  const help = run('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--api-key-file/);
  for (const args of [['--mcp-port', 'abc'], ['--web-port', '70000'], ['--unknown']]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage:/);
  }
});

const ipv6 = await new Promise((resolve) => {
  const probe = net.createServer().once('error', () => resolve(false));
  probe.listen(0, '::1', () => probe.close(() => resolve(true)));
});
const listen6 = (server, port) => new Promise((resolve, reject) => server.once('error', reject).listen(port, '::1', resolve));

test('回答画面は ::1 でも受け、後から別のプログラムに取られない', { skip: !ipv6 }, async (t) => {
  const { app } = await setup(t);
  const status = await new Promise((resolve, reject) => {
    http.get({ host: '::1', port: app.webPort, path: '/healthz', headers: { host: `localhost:${app.webPort}` } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.equal(status, 200);
  await assert.rejects(listen6(net.createServer(), app.webPort), { code: 'EADDRINUSE' });
});

test('::1 を別のプログラムが使っていたら起動しない', { skip: !ipv6 }, async (t) => {
  const squatter = net.createServer();
  await listen6(squatter, 0);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-test-'));
  t.after(() => {
    squatter.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const options = { dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: squatter.address().port };
  await assert.rejects(startApp(options), /\[::1\]/);
});

test('Web Push：購読の登録・変更・解除と、通知のボタンからの回答', async (t) => {
  const { app, call, post, webBase } = await setup(t);
  const endpoint = 'https://fcm.googleapis.com/fcm/send/abc';
  const subscription = { endpoint, keys: { p256dh: 'p256dh_key', auth: 'auth_key' } };
  const state = async () => (await fetch(`${webBase}/api/state`)).json();

  assert.equal((await post('/api/push/subscribe', { subscription: { ...subscription, endpoint: 'http://fcm.googleapis.com/x' } })).status, 400, 'https だけ');
  assert.equal((await post('/api/push/subscribe', { subscription: { ...subscription, endpoint: 'https://internal.example/x' } })).status, 400, '知らない送り先は不可');
  for (const bad of [
    'https://storage.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://fcm.googleapis.com.evil.example/x',
    'https://127.0.0.1/x', 'https://user:pass@fcm.googleapis.com/x', 'https://push.apple.com.evil.example/x',
  ]) {
    assert.equal((await post('/api/push/subscribe', { subscription: { ...subscription, endpoint: bad } })).status, 400, bad);
  }
  for (const apple of ['https://web.push.apple.com/x', 'https://sg2p.push.apple.com/x']) {
    const res = await post('/api/push/subscribe', { subscription: { ...subscription, endpoint: apple }, normal_mode: 'digest' });
    assert.equal(res.status, 200, apple);
    assert.equal((await post('/api/push/unsubscribe', { id: res.body.id })).status, 200);
  }
  assert.equal((await post('/api/push/subscribe', { subscription: { ...subscription, keys: { p256dh: 'a b', auth: 'x' } } })).status, 400);
  assert.equal((await post('/api/push/subscribe', { subscription, normal_mode: 'sometimes' })).status, 400);
  const saved = await post('/api/push/subscribe', { subscription, normal_mode: 'each' });
  assert.equal(saved.status, 200);
  assert.deepEqual((await state()).push, [{ id: saved.body.id, name: 'Browser', normal_mode: 'each' }]);
  assert.equal((await post('/api/push/settings', { id: saved.body.id, normal_mode: 'off' })).status, 200);
  assert.equal((await state()).push[0].normal_mode, 'off');
  assert.equal((await post('/api/push/settings', { id: saved.body.id, normal_mode: 'x' })).status, 400);
  assert.equal((await post('/api/push/test', { id: 'unknown' })).status, 404);

  // ボタンからの回答は、ログインなしでもトークンがあれば通る。ほかの操作と同じく独自ヘッダーは要る
  await call('update_project', { project: 'game' });
  const created = await call('create_card', card());
  const second = await call('create_card', card({ title: '2枚目' }));
  const act = (token, decision, headers) => post('/api/push/act', { token, decision }, headers);
  assert.equal((await act('bad', 'approve')).status, 403);
  assert.equal((await act(app.push.actionToken(created.card_id, created.rev, saved.body.id), 'approve', {})).status, 403, '独自ヘッダーなし');
  assert.equal((await act(app.push.actionToken(created.card_id, created.rev + 1, saved.body.id), 'approve')).status, 409, '版が違う');
  assert.equal((await act(app.push.actionToken(created.card_id, created.rev, saved.body.id), 'other')).status, 400);
  const done = await act(app.push.actionToken(created.card_id, created.rev, saved.body.id), 'approve');
  assert.equal(done.status, 200);
  assert.equal(done.body.badge, 1, '回答待ちの残りの枚数を返す');
  assert.equal((await call('get_card', { card_id: created.card_id })).verdict.via, 'push');
  assert.equal((await act(app.push.actionToken(created.card_id, created.rev, saved.body.id), 'reject')).status, 409, '回答済みには使えない');
  assert.equal((await act(app.push.actionToken(second.card_id, second.rev, saved.body.id), 'reject')).body.badge, 0);

  const high = await call('create_card', card({ risk: 'high' }));
  assert.equal((await act(app.push.actionToken(high.card_id, high.rev, saved.body.id), 'approve')).status, 409, '重要カードは不可');

  const late = await call('create_card', card());
  const lateToken = app.push.actionToken(late.card_id, late.rev, saved.body.id);
  assert.equal((await post('/api/push/unsubscribe', { id: saved.body.id })).status, 200);
  assert.deepEqual((await state()).push, []);
  assert.equal((await act(lateToken, 'approve')).status, 403, '端末を外したら、届いていたトークンも使えない');
});

test('サービスワーカーと、通知に使う画面のファイルを配る', async (t) => {
  const { webBase } = await setup(t);
  const sw = await fetch(`${webBase}/sw.js`);
  assert.equal(sw.status, 200);
  assert.match(sw.headers.get('content-type'), /javascript/);
  const source = await sw.text();
  assert.match(source, /addEventListener\('push'/);
  assert.doesNotMatch(source, /__VERSION__|__ASSETS__/, '版と一覧は差し込み済み');
  assert.match(source, /"\/app\.js"/);
  assert.doesNotMatch(source, /"\/sw\.js"|manifest/, 'サービスワーカー自身と、言語で変わるマニフェストは保存しない');
});

test('二重エスケープされた \\n を改行として扱い、保存済みのカードでも反映する', async (t) => {
  assert.equal(normalizeNewlines('1行目\\n2行目\\r\\n3行目'), '1行目\n2行目\n3行目');
  assert.equal(normalizeNewlines('A\\\\nB'), 'A\nB');
  assert.equal(normalizeNewlines('すでに\n改行あり \\n そのまま'), 'すでに\n改行あり \\n そのまま');
  assert.equal(normalizeNewlines('パス C:\\notes\\file.txt'), 'パス C:\\notes\\file.txt');
  assert.equal(normalizeNewlines('改行は `\\n` で書く'), '改行は `\\n` で書く');
  const t0 = performance.now();
  assert.equal(normalizeNewlines('\\'.repeat(10000) + 'x'), '\\'.repeat(10000) + 'x');
  assert.ok(performance.now() - t0 < 100);

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-nl-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const { call } = await setup(t, { dataDir });
  await call('update_project', { project: 'game' });
  const created = await call('create_card', card({
    question: '・項目1\\n・項目2\\nよいですか？',
    supplement: '【見出し】\\n・補足A\\n・補足B',
  }));
  const loaded = await call('get_card', { card_id: created.card_id });
  assert.equal(loaded.question, '・項目1\n・項目2\nよいですか？');
  assert.equal(loaded.supplement, '【見出し】\n・補足A\n・補足B');

  await call('reply_card', { card_id: created.card_id, text: '返信1\\n返信2' });
  const replied = await call('get_card', { card_id: created.card_id });
  assert.equal(replied.messages[0].text, '返信1\n返信2');

  // 既存の保存データにリテラル \n が残っていても読み出し時に改行される
  const db = new DatabaseSync(path.join(dataDir, 'projects', 'game.sqlite'));
  const raw = JSON.parse(db.prepare('SELECT data FROM cards WHERE id = ?').get(created.card_id).data);
  raw.supplement = '古い見出し\\n・古い項目';
  db.prepare('UPDATE cards SET data = ? WHERE id = ?').run(JSON.stringify(raw), created.card_id);
  db.close();
  assert.equal((await call('get_card', { card_id: created.card_id })).supplement, '古い見出し\n・古い項目');
});
