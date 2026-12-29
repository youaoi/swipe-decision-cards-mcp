// --auth slack（Web のログインと役割）のテスト。Slack と Push サービスは模擬する（外には何も送らない）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startApp } from '../src/app.mjs';
import { createNotifier } from '../src/notify.mjs';
import { createSlackAuth } from '../src/slack-auth.mjs';
import { createStore } from '../src/store.mjs';
import { translator } from '../src/web/i18n.js';
import { cli } from './ops-helper.mjs';

const TOKENS = { botToken: 'xoxb-test', appToken: 'xapp-test' };
const SSO = { clientId: 'client-id', clientSecret: 'client-secret' };
const WEB_URL = 'https://cards.example.test';
const COOKIE = '__Host-cards_slack_state';
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const DIFF = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n';
// game: 通常はグループ、重要は名指しとグループ。secretproj: UHIGH は通常承認者。orphan: 設定なし（管理者だけ）
const CONFIG = {
  admins: ['UADMIN'],
  projects: {
    game: { channel: 'C0001', approvers: { usergroups: ['SNORMAL'] }, high_risk_approvers: { users: ['UHIGH'], usergroups: ['SHIGH'] } },
    secretproj: { channel: 'C0002', approvers: { users: ['UHIDDEN', 'UHIGH'] } },
  },
};

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-sso-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const writeFiles = (dir) => {
  const apiKeyFile = path.join(dir, 'keys');
  const configPath = path.join(dir, 'slack.json');
  fs.writeFileSync(apiKeyFile, 'test-key\n', { mode: 0o600 });
  fs.writeFileSync(configPath, JSON.stringify(CONFIG));
  return { apiKeyFile, configPath };
};

const card = (extra = {}) => ({
  project: 'game', guidelines_rev: 1, asker: 'agent-a', title: '件名', question: 'この形で実装します。よいですか？',
  yes_label: '実装する', no_label: '見送る', yes_reason: '前回の指摘を反映したため', ...extra,
});

const sub = (name) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, keys: { p256dh: 'p256', auth: 'auth' } });
const stored = (name, credentialId, normalMode = 'each') => ({
  endpoint: sub(name).endpoint, p256dh: 'p256', auth: 'auth', credentialId, name, normalMode,
});

function fakeSlack() {
  const calls = [];
  const groups = { SNORMAL: ['UNORMAL'], SHIGH: ['UGHIGH'] };
  const failures = {};
  const identity = { user: 'UNORMAL', team: 'T1', nonce: '', aud: SSO.clientId };
  class Socket {
    constructor() { this.listeners = {}; }
    addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
    send() {}
    close() { for (const listener of this.listeners.close ?? []) listener({}); }
  }
  let ts = 0;
  const fetchImpl = async (url, { body, headers }) => {
    const method = url.split('/').at(-1);
    const params = Object.fromEntries(body);
    calls.push({ method, params, authorization: headers.authorization });
    const failure = failures[method];
    if (failure) return { status: 200, ok: true, headers: new Headers(), json: async () => ({ ok: false, error: failure }) };
    const jwt = () => `h.${Buffer.from(JSON.stringify({ nonce: identity.nonce, aud: identity.aud })).toString('base64url')}.s`;
    const reply = {
      'auth.test': () => ({ team_id: 'T1' }),
      'apps.connections.open': () => ({ url: 'wss://example.invalid/link' }),
      'chat.postMessage': () => ({ channel: params.channel, ts: `100.${ts += 1}` }),
      'usergroups.users.list': () => ({ users: groups[params.usergroup] ?? [] }),
      'openid.connect.token': () => ({ access_token: 'xoxp-user', id_token: jwt() }),
      'openid.connect.userInfo': () => ({
        'https://slack.com/user_id': identity.user, 'https://slack.com/team_id': identity.team, name: identity.user.toLowerCase(),
      }),
    }[method]?.() ?? {};
    return { status: 200, ok: true, headers: new Headers(), json: async () => ({ ok: true, ...reply }) };
  };
  const clock = { now: Date.now() };
  const io = { fetchImpl, WebSocketImpl: Socket, pace: 0, drain: 0, log: () => {}, now: () => clock.now };
  return { calls, groups, failures, identity, clock, io };
}

async function until(condition, what) {
  for (let i = 0; i < 300; i += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`timed out: ${what}`);
}
const pause = () => new Promise((resolve) => setTimeout(resolve, 100));

async function ssoApp(t, options = {}) {
  const dir = tmp(t);
  const { apiKeyFile, configPath } = writeFiles(dir);
  const dataDir = path.join(dir, 'data');
  const slackApi = fakeSlack();
  const app = await startApp({
    dataDir, apiKeyFile, mcpPort: 0, webPort: 0, lang: 'ja', auth: 'slack', webUrl: WEB_URL,
    slack: { ...TOKENS, configPath }, slackLogin: SSO, slackIo: slackApi.io, ...options,
  });
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${app.mcpPort}/mcp`), {
    requestInit: { headers: { authorization: 'Bearer test-key' } },
  }));
  t.after(async () => {
    await client.close();
    await app.close();
  });
  // Push は送らずに記録する
  const sent = [];
  app.push.send = async (subscription, payload) => { sent.push({ to: subscription.endpoint.split('/').at(-1), ...payload }); };
  for (const project of ['game', 'secretproj', 'orphan']) app.store.updateProject({ project });

  const base = `http://127.0.0.1:${app.webPort}`;
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const begin = async (cardId) => {
    const res = await fetch(`${base}/auth/slack/start${cardId ? `?card=${cardId}` : ''}`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    const location = new URL(res.headers.get('location'));
    const set = res.headers.get('set-cookie');
    slackApi.identity.nonce = location.searchParams.get('nonce');
    return { location, set, cookie: set.split(';')[0], state: location.searchParams.get('state') };
  };
  const back = async (query, cookie) => {
    const res = await fetch(`${base}/auth/slack/callback?${query}`, { redirect: 'manual', headers: cookie ? { cookie } : {} });
    return res.headers.get('location');
  };
  const post = async (url, body = {}, { token, cookie, headers = {} } = {}) => {
    const raw = Buffer.isBuffer(body);
    const res = await fetch(base + url, {
      method: 'POST',
      headers: {
        'content-type': raw ? 'image/png' : 'application/json',
        'x-cards-client': 'web',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(cookie ? { cookie } : {}),
        ...headers,
      },
      body: raw ? body : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json(), headers: res.headers };
  };
  const state = async (token) => {
    const res = await fetch(`${base}/api/state`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: res.status, body: await res.json() };
  };
  const ticketFor = async (user) => {
    slackApi.identity.user = user;
    const started = await begin();
    const location = await back(`code=abc&state=${started.state}`, started.cookie);
    const ticket = /#slack=([\w-]+)/.exec(location)?.[1];
    assert.ok(ticket, location);
    return { ...started, ticket };
  };
  const login = async (user) => {
    const { ticket, cookie } = await ticketFor(user);
    const res = await post('/api/auth/slack/session', { ticket }, { cookie });
    assert.equal(res.status, 200, res.body.error);
    return res.body.token;
  };
  const make = (extra) => app.store.createCard(card(extra));
  const answer = (token, target, extra = {}) =>
    post(`/api/cards/${target.id}/answer`, { rev: target.rev, decision: 'approve', expected: null, ...extra }, { token });
  const status = (target) => app.store.getCard(target.id, 'human').status;
  return { app, dir, dataDir, slackApi, sent, call, begin, back, post, state, ticketFor, login, make, answer, status, base };
}

const ja = translator('ja');

// ---- (1) ルートと役割 ----

const ROLES = ['UADMIN', 'UHIGH', 'UNORMAL', 'UNOBODY', null];
const PASSKEY_ROUTES = [
  '/api/auth/login/options', '/api/auth/login', '/api/auth/register/options', '/api/auth/register',
  '/api/auth/nonce', '/api/auth/code', '/api/auth/code/cancel', '/api/auth/devices/abc/remove', '/api/auth/seen',
];
const KNOWN_ROUTES = [
  '/api/cards/c_0a/answer', '/api/cards/c_0a/undo', '/api/cards/c_0a/uploads',
  '/api/cards/c_0a/finish', '/api/cards/c_0a/reopen', '/api/projects/game', '/api/settings',
  '/api/notifications/test', '/api/requests/r_0a', '/api/push/subscribe', '/api/push/settings', '/api/push/unsubscribe',
  '/api/push/test', '/api/push/act', '/api/notify-unread', '/api/auth/slack/session', '/api/auth/logout', ...PASSKEY_ROUTES,
];

test('web.mjs の POST ルートは、すべてこのテストの対象に入っている', () => {
  const source = fs.readFileSync(fileURLToPath(new URL('../src/web.mjs', import.meta.url)), 'utf8');
  const literals = [...source.matchAll(/pathname === '(\/api\/[^']+)'/g)].map((m) => m[1]).filter((p) => p !== '/api/state');
  for (const route of literals) assert.ok(KNOWN_ROUTES.includes(route), `テストにないルート: ${route}`);
  const patterns = [...source.matchAll(/pathname\.match\(\/(\^.*?\$)\/\)/g)].map((m) => new RegExp(m[1]))
    .filter((re) => !re.source.includes('files'));
  assert.ok(patterns.length >= 6);
  for (const re of patterns) assert.ok(KNOWN_ROUTES.some((route) => re.test(route)), `テストにないルート: ${re}`);
});

test('全 POST ルート × 役割：許可された役割だけが通る', async (t) => {
  const { app, call, post, login, make, state } = await ssoApp(t);
  const tokens = {};
  for (const role of ROLES) tokens[role] = role ? await login(role) : undefined;
  const as = (role, url, body) => post(url, body, { token: tokens[role] });
  const check = async (label, expected, run) => {
    for (const [i, role] of ROLES.entries()) {
      const res = await run(role);
      assert.ok([expected[i]].flat().includes(res.status), `${label} ${role ?? '未ログイン'}: ${res.status} ${res.body.error ?? ''}`);
    }
  };

  await check('否認', [200, 200, 200, 404, 401], (role) =>
    as(role, `/api/cards/${make().id}/answer`, { rev: 1, decision: 'reject', expected: null }));
  await check('差し戻し', [200, 200, 200, 404, 401], (role) =>
    as(role, `/api/cards/${make().id}/answer`, { rev: 1, decision: 'other', note: 'メモ', expected: null }));
  await check('通常カードの承認', [200, 200, 200, 404, 401], (role) =>
    as(role, `/api/cards/${make().id}/answer`, { rev: 1, decision: 'approve', expected: null }));
  await check('画像の添付', [200, 200, 200, 404, 401], (role) => as(role, `/api/cards/${make().id}/uploads`, PNG));
  await check('管理者の回答の取り消し', [200, 403, 403, 404, 401], async (role) => {
    const target = make();
    const answered = await as('UADMIN', `/api/cards/${target.id}/answer`, { rev: 1, decision: 'approve', expected: null });
    return as(role, `/api/cards/${target.id}/undo`, { response_id: answered.body.response_id });
  });
  // 保留のカードを終わらせる・戻す。管理者が回答し、settled なら取り消せる時間は過ぎている
  const held = async (settled, extra) => {
    const target = make(extra);
    const { body } = await as('UADMIN', `/api/cards/${target.id}/answer`, { rev: 1, decision: 'other', reasons: ['保留'], expected: null });
    if (settled) app.store.settle(target.id, body.response_id);
    return [target.id, { response_id: body.response_id }];
  };
  const closing = (action, settled, extra) => async (role) => {
    const [id, body] = await held(settled, extra);
    if (action === 'reopen') app.store.finish(id, body.response_id);
    return as(role, `/api/cards/${id}/${action}`, body);
  };
  await check('保留を終わらせる', [200, 200, 200, 404, 401], closing('finish', true));
  await check('終わらせた保留を戻す', [200, 200, 200, 404, 401], closing('reopen', true));
  await check('重要カードの保留を終わらせる', [200, 200, 403, 404, 401], closing('finish', true, { risk: 'high' }));
  await check('重要カードの保留を戻す', [200, 200, 403, 404, 401], closing('reopen', true, { risk: 'high' }));
  await check('ほかの人が取り消せる間の保留を終わらせる', [200, 403, 403, 404, 401], closing('finish', false));

  await check('プロジェクトの設定', [200, 403, 403, 403, 401], (role) => as(role, '/api/projects/game', { name: 'ゲーム' }));
  await check('全体の設定', [200, 403, 403, 403, 401], (role) => as(role, '/api/settings', { language: 'ja' }));
  // ntfy は未設定なので、管理者も 400（権限の拒否ではない）
  await check('テスト通知（ntfy）', [400, 403, 403, 403, 401], (role) => as(role, '/api/notifications/test', {}));
  const { pending_approval: [{ card_id: requestId }] } = await call('update_project', { project: 'game', paused: true });
  // 管理者を最後にする（先に決めると、ほかの役割の確認にならない）
  for (const role of [...ROLES].reverse()) {
    const res = await as(role, `/api/requests/${requestId}`, { decision: 'reject' });
    assert.equal(res.status, role === 'UADMIN' ? 200 : role ? 403 : 401, `変更リクエスト ${role}`);
  }

  const ids = {};
  await check('購読', [200, 200, 200, 403, 401], async (role) => {
    const res = await as(role, '/api/push/subscribe', { subscription: sub(String(role)), normal_mode: 'each' });
    ids[role] = res.body.id;
    return res;
  });
  await check('受け方の変更', [200, 200, 200, 404, 401], (role) =>
    as(role, '/api/push/settings', { id: ids[role] ?? ids.UADMIN, normal_mode: 'off' }));
  // テスト送信は全体で30秒に1回なので、2人目からは 429
  await check('テスト送信', [200, 429, 429, 404, 401], (role) => as(role, '/api/push/test', { id: ids[role] ?? ids.UADMIN }));
  await check('購読の解除', [200, 200, 200, 200, 401], (role) => as(role, '/api/push/unsubscribe', { id: ids[role] ?? 'x' }));
  assert.equal(app.store.listPushSubscriptions().length, 0);

  for (const url of PASSKEY_ROUTES) {
    await check(url, [404, 404, 404, 404, 401], (role) => as(role, url, {}));
  }
  // t3 コマンドを指定していないので、役割があっても使えない
  await check('未読の連絡（無効）', [404, 404, 404, 404, 401], (role) => as(role, '/api/notify-unread', { card_ids: ['c_0a'] }));
  await check('知らないルート', [404, 404, 404, 404, 401], (role) => as(role, '/api/cards/c_0a/delete', {}));
  await check('通知のボタン（偽のトークン）', [403, 403, 403, 403, 403], (role) =>
    as(role, '/api/push/act', { token: 'a.1.2.b.c', decision: 'approve' }));
  await check('引換（偽の引換券）', [403, 403, 403, 403, 403], (role) => as(role, '/api/auth/slack/session', { ticket: 'x' }));

  await check('ログアウト', [200, 200, 200, 200, 401], (role) => as(role, '/api/auth/logout', {}));
  for (const role of ROLES.filter(Boolean)) assert.equal((await state(tokens[role])).status, 401, `${role} はログアウト後`);
});

test('役割のない人には、カードがあるかどうかも版の違いも返さない', async (t) => {
  const { post, login, make } = await ssoApp(t);
  const hidden = make({ project: 'secretproj' });
  const token = await login('UNORMAL');
  for (const [action, body] of [['answer', { rev: 99, decision: 'approve' }], ['undo', { response_id: 1 }], ['uploads', PNG],
    ['finish', { response_id: 1 }], ['reopen', { response_id: 1 }]]) {
    const real = await post(`/api/cards/${hidden.id}/${action}`, body, { token });
    const missing = await post(`/api/cards/c_00ff/${action}`, body, { token });
    assert.deepEqual([real.status, missing.status], [404, 404], action);
    assert.equal(real.body.error.replace(hidden.id, '#'), missing.body.error.replace('c_00ff', '#'), action);
  }
});

test('未読の連絡：役割のないプロジェクトのカードが混ざると、1件も送らない', async (t) => {
  const calls = [];
  const run = async (command, args) => {
    calls.push(args);
    return args[1] === 'show' ? JSON.stringify({ thread: { archived: false, pendingRequestCount: 0 } }) : '';
  };
  const { app, post, login, make } = await ssoApp(t, { t3Cli: 't3', nudgeIo: { run }, undoSeconds: 0 });
  const answered = (extra) => {
    const target = make({ t3_thread: 'one', ...extra });
    app.store.answer(target.id, { rev: 1, decision: 'approve', method: 'button' }, 'web');
    return target.id;
  };
  const mine = answered();
  const hidden = answered({ project: 'secretproj' });
  const token = await login('UNORMAL');
  assert.equal((await post('/api/notify-unread', { card_ids: [mine, hidden] }, { token })).status, 404);
  assert.equal(calls.length, 0);
  assert.deepEqual((await post('/api/notify-unread', { card_ids: [mine] }, { token })).body.sent, [mine]);
});

test('未読の連絡：取り消せる回答を確定できるのは、回答した本人と管理者だけ', async (t) => {
  const run = async (command, args) => (args[1] === 'show' ? JSON.stringify({ thread: { archived: false, pendingRequestCount: 0 } }) : '');
  const { app, post, login, make } = await ssoApp(t, { t3Cli: 't3', nudgeIo: { run }, undoSeconds: 30 });
  const answered = (by) => {
    const target = make({ t3_thread: 'one' });
    app.store.answer(target.id, { rev: 1, decision: 'approve', method: 'button' }, 'web', { actor: { id: by, name: by } });
    return target.id;
  };
  const mine = answered('UNORMAL');
  const theirs = answered('UADMIN');
  const token = await login('UNORMAL');
  assert.deepEqual((await post('/api/notify-unread', { card_ids: [mine, theirs], settle: true }, { token })).body.sent, [mine]);
  assert.ok(app.store.getCard(theirs, 'human').receipt.ready_at, 'the answer of someone else keeps its undo time');
  const admin = await login('UADMIN');
  assert.deepEqual((await post('/api/notify-unread', { card_ids: [theirs], settle: true }, { token: admin })).body.sent, [theirs]);
});

test('POST は、独自ヘッダーと同一オリジンがなければ通らない（ログイン中でも）', async (t) => {
  const { post, login, ticketFor } = await ssoApp(t);
  const token = await login('UADMIN');
  assert.equal((await post('/api/settings', {}, { token, headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await post('/api/settings', {}, { token, headers: { 'x-cards-client': 'x' } })).status, 403);
  const { ticket, cookie } = await ticketFor('UNORMAL');
  assert.equal((await post('/api/auth/slack/session', { ticket }, { cookie, headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await post('/api/auth/slack/session', { ticket }, { cookie })).status, 200);
});

// ---- (2) ログイン ----

test('ログイン開始：state・nonce・Cookie の属性と、Slack への指定', async (t) => {
  const { slackApi, begin, back, state, make, post } = await ssoApp(t);
  const anonymous = await state();
  assert.equal(anonymous.status, 401);
  assert.deepEqual(anonymous.body.login, { method: 'slack', language: 'ja' });

  const target = make();
  const first = await begin(target.id);
  const second = await begin();
  assert.equal(first.location.origin + first.location.pathname, 'https://slack.com/openid/connect/authorize');
  const q = first.location.searchParams;
  assert.deepEqual([q.get('response_type'), q.get('scope'), q.get('client_id'), q.get('team')], ['code', 'openid profile', SSO.clientId, 'T1']);
  assert.equal(q.get('redirect_uri'), `${WEB_URL}/auth/slack/callback`);
  assert.equal(first.location.href.includes(SSO.clientSecret), false);
  assert.notEqual(first.state, second.state);
  assert.notEqual(q.get('nonce'), second.location.searchParams.get('nonce'));
  assert.equal(first.cookie, `${COOKIE}=${first.state}`);
  for (const attribute of ['Path=/', 'Max-Age=600', 'HttpOnly', 'Secure', 'SameSite=Lax']) assert.ok(first.set.includes(attribute), attribute);
  assert.ok(!/domain=/i.test(first.set));

  // 別のブラウザ（Cookie なし・違う Cookie）からの戻りは受け付けず、本人の state は使い切らない
  slackApi.identity.nonce = q.get('nonce');
  assert.equal(await back(`code=abc&state=${first.state}`), '/#slack-error=expired');
  assert.equal(await back(`code=abc&state=${first.state}`, second.cookie), '/#slack-error=expired');
  assert.equal(await back(`code=abc&state=${first.state}`, `${COOKIE}=${first.state}x`), '/#slack-error=expired');
  assert.equal(slackApi.calls.filter((c) => c.method === 'openid.connect.token').length, 0);
  assert.equal(await back('code=abc&state=unknown', `${COOKIE}=unknown`), '/#slack-error=expired');

  const location = await back(`code=abc&state=${first.state}`, first.cookie);
  assert.match(location, new RegExp(`^/#slack=[\\w-]+&card=${target.id}$`));
  assert.equal(await back(`code=abc&state=${first.state}`, first.cookie), '/#slack-error=expired', 'state は1回だけ');
  const exchange = slackApi.calls.find((c) => c.method === 'openid.connect.token');
  assert.equal(exchange.authorization, undefined, 'クライアントの秘密を送る呼び出しに、ボットのトークンを付けない');
  assert.equal(slackApi.calls.find((c) => c.method === 'openid.connect.userInfo').authorization, 'Bearer xoxp-user');

  const ticket = /#slack=([\w-]+)/.exec(location)[1];
  const done = await post('/api/auth/slack/session', { ticket }, { cookie: first.cookie });
  assert.equal(done.status, 200);
  assert.match(done.headers.get('set-cookie'), new RegExp(`^${COOKIE}=; .*Max-Age=0`), '使い終えた Cookie は消す');
  assert.ok(!location.includes(done.body.token), 'セッションは URL に載せない');
});

test('引換券は、始めたブラウザだけが1回だけ使える', async (t) => {
  const { post, state, ticketFor } = await ssoApp(t);
  const exchange = (ticket, cookie) => post('/api/auth/slack/session', { ticket }, { cookie });

  // 攻撃者が自分の引換券の URL を被害者に開かせる形（被害者には Cookie がないか、自分のものがある）
  const attacker = await ticketFor('UADMIN');
  assert.equal((await exchange(attacker.ticket)).status, 403);
  const other = await ticketFor('UHIGH');
  assert.equal((await exchange(other.ticket, attacker.cookie)).status, 403);

  const mine = await ticketFor('UNORMAL');
  const first = await exchange(mine.ticket, `theme=dark; ${mine.cookie}`);
  assert.equal(first.status, 200);
  assert.equal((await state(first.body.token)).body.me.name, 'unormal');
  const again = await exchange(mine.ticket, mine.cookie);
  assert.equal(again.status, 403);
  assert.equal(again.body.error, ja('auth.slack.error.expired'));
  for (const bad of [undefined, '', 'x', 1]) assert.equal((await exchange(bad, mine.cookie)).status, 403);
});

test('別のワークスペース・拒否・nonce や aud の違い・Slack の失敗では、ログインできない', async (t) => {
  const { app, slackApi, begin, back, make } = await ssoApp(t);
  const target = make();
  const attempt = async (change, query = 'code=abc') => {
    const started = await begin(target.id);
    change();
    const location = await back(`${query}&state=${started.state}`, started.cookie);
    Object.assign(slackApi.identity, { team: 'T1', aud: SSO.clientId });
    delete slackApi.failures['openid.connect.token'];
    delete slackApi.failures['openid.connect.userInfo'];
    return location;
  };
  assert.equal(await attempt(() => { slackApi.identity.team = 'T999'; }), `/#slack-error=team&card=${target.id}`);
  assert.equal(await attempt(() => {}, 'error=access_denied'), `/#slack-error=denied&card=${target.id}`);
  assert.equal(await attempt(() => { slackApi.identity.nonce = 'other'; }), `/#slack-error=failed&card=${target.id}`);
  assert.equal(await attempt(() => { slackApi.identity.aud = 'other-app'; }), `/#slack-error=failed&card=${target.id}`);
  assert.equal(await attempt(() => { slackApi.failures['openid.connect.token'] = 'invalid_code'; }), `/#slack-error=failed&card=${target.id}`);
  assert.equal(await attempt(() => { slackApi.failures['openid.connect.userInfo'] = 'token_revoked'; }), `/#slack-error=failed&card=${target.id}`);
  assert.equal(app.store.db.prepare('SELECT COUNT(*) AS n FROM slack_sessions').get().n, 0);

  // card は決まった形だけを戻り先に付ける
  const evil = await begin('%2F%2Fevil.example');
  assert.match(await back(`code=abc&state=${evil.state}`, evil.cookie), /^\/#slack=[\w-]+$/);
});

test('ログインは24時間。state は10分、引換券は1分で失効する', async (t) => {
  const store = createStore({ dataDir: tmp(t), lang: 'ja' });
  t.after(() => store.close());
  const clock = { now: Date.now() };
  let nonce = '';
  const slack = {
    team: async () => 'T1',
    isAdmin: () => false,
    api: async (method) => (method === 'openid.connect.token'
      ? { access_token: 'xoxp-user', id_token: `h.${Buffer.from(JSON.stringify({ nonce, aud: SSO.clientId })).toString('base64url')}.s` }
      : { 'https://slack.com/user_id': 'UNORMAL', 'https://slack.com/team_id': 'T1' }),
  };
  const sso = createSlackAuth({ store, slack, ...SSO, webUrl: WEB_URL, now: () => clock.now });
  const login = async (wait) => {
    const { location, cookie } = await sso.start();
    nonce = new URL(location).searchParams.get('nonce');
    const value = new URL(location).searchParams.get('state');
    clock.now += wait;
    const back = await sso.callback(new URLSearchParams({ code: 'abc', state: value }), cookie.split(';')[0]);
    return { back, cookie: cookie.split(';')[0], ticket: /#slack=([\w-]+)/.exec(back)?.[1] };
  };
  assert.equal((await login(10 * 60_000 + 1)).back, '/#slack-error=expired');
  assert.ok((await login(10 * 60_000)).ticket);

  const late = await login(0);
  clock.now += 60_001;
  assert.throws(() => sso.exchange(late.ticket, late.cookie), (error) => error.status === 403);

  const fresh = await login(0);
  clock.now += 60_000;
  const { token } = sso.exchange(fresh.ticket, fresh.cookie);
  const bearer = `Bearer ${token}`;
  clock.now += 24 * 3600_000;
  assert.equal(sso.session(bearer)?.userId, 'UNORMAL');
  clock.now += 1;
  assert.equal(sso.session(bearer), null);
  assert.equal(sso.session(token), null);
});

test('期限の切れたセッションは、すべての操作で 401。トークンはそのまま保存しない', async (t) => {
  const { app, state, post, login } = await ssoApp(t);
  const before = Date.now();
  const token = await login('UADMIN');
  const [row] = app.store.db.prepare('SELECT * FROM slack_sessions').all();
  assert.ok(row.expires_at >= before + 24 * 3600_000 && row.expires_at <= Date.now() + 24 * 3600_000);
  assert.notEqual(row.hash, token);
  app.store.db.prepare('UPDATE slack_sessions SET expires_at = ?').run(Date.now() - 1);
  assert.equal((await state(token)).status, 401);
  assert.equal((await post('/api/settings', {}, { token })).status, 401);
});

// ---- (3) /api/state ----

test('/api/state には、役割のないプロジェクトの情報と他人の購読が出ない', async (t) => {
  const { app, call, state, post, login, make } = await ssoApp(t);
  app.store.updateProject({ project: 'orphan', name: 'ORPHAN-NAME' });
  make({ project: 'secretproj', title: 'SECRET-TITLE' });
  make({ project: 'orphan', title: 'ORPHAN-TITLE' });
  const mine = make();
  // 作成方針はカードを作った後に変える（版が上がるため）
  app.store.updateProject({ project: 'secretproj', name: 'SECRET-NAME', card_guidelines: 'SECRET-GUIDE', reasons: { approve: ['SECRET-REASON'] } });
  app.store.updateProject({ project: 'game', card_guidelines: 'GAME-GUIDE' });
  const { pending_approval: requests } = await call('update_project', { project: 'secretproj', paused: true });
  assert.equal(requests.length, 1);

  const admin = await login('UADMIN');
  const normal = await login('UNORMAL');
  const nobody = await login('UNOBODY');
  await post('/api/push/subscribe', { subscription: sub('admin-device'), normal_mode: 'off' }, { token: admin });
  const own = (await post('/api/push/subscribe', { subscription: sub('normal-device'), normal_mode: 'off' }, { token: normal })).body;
  app.store.savePushSubscription(stored('passkey-device', 'cred', 'off'));

  const seen = (await state(normal)).body;
  assert.deepEqual(seen.projects.map((p) => p.slug), ['game']);
  assert.deepEqual(seen.cards.map((c) => c.id), [mine.id]);
  assert.deepEqual(seen.me, { id: 'UNORMAL', name: 'unormal', admin: false, roles: { game: 'normal' } });
  assert.deepEqual([seen.requests, seen.devices, seen.notices], [[], [], []]);
  assert.deepEqual(seen.push.map((p) => p.id), [own.id]);
  assert.equal(seen.server.auth, 'slack');
  const text = JSON.stringify(seen);
  for (const secret of ['SECRET', 'ORPHAN', 'secretproj', 'orphan', 'GAME-GUIDE', 'card_guidelines', requests[0].card_id, 'admin-device', 'passkey-device', SSO.clientSecret, TOKENS.botToken]) {
    assert.equal(text.includes(secret), false, `漏れている: ${secret}`);
  }

  const none = (await state(nobody)).body;
  assert.deepEqual([none.projects, none.cards, none.requests, none.push], [[], [], [], []]);
  assert.deepEqual(none.me.roles, {});
  assert.equal(/SECRET|ORPHAN|GAME-GUIDE|secretproj|orphan/.test(JSON.stringify(none)), false);

  // 重要承認者は、役割のある2つだけ。作成方針は出さない
  const senior = (await state(await login('UHIGH'))).body;
  assert.deepEqual(senior.me.roles, { game: 'high', secretproj: 'normal' });
  assert.equal(senior.projects.some((p) => 'card_guidelines' in p), false);
  assert.deepEqual(senior.requests, []);

  const all = (await state(admin)).body;
  assert.equal(all.cards.length, 3);
  assert.equal(all.requests.length, 1);
  assert.deepEqual(all.me.roles, { game: 'admin', secretproj: 'admin', orphan: 'admin' });
});

test('添付の URL は署名がないと開けない', async (t) => {
  const { app, post, state, login, make, base } = await ssoApp(t);
  const target = make();
  const token = await login('UNORMAL');
  const image = (await post(`/api/cards/${target.id}/uploads`, PNG, { token })).body;
  await post(`/api/cards/${target.id}/answer`, { rev: 1, decision: 'approve', attachments: [image.id], expected: null }, { token });
  const [{ verdict }] = (await state(token)).body.cards;
  const { url } = verdict.attachments[0];
  assert.equal((await fetch(base + url)).status, 200);
  assert.equal((await fetch(base + url.split('?')[0])).status, 403);
  assert.equal(app.store.getCard(target.id, 'human').verdict.by.id, 'UNORMAL');

  // ほかの人が送って、まだ回答に使っていない画像は、自分の回答に添えられない
  const next = make();
  const theirs = (await post(`/api/cards/${next.id}/uploads`, PNG, { token })).body;
  const admin = await login('UADMIN');
  const body = { rev: 1, decision: 'approve', attachments: [theirs.id], expected: null };
  assert.notEqual((await post(`/api/cards/${next.id}/answer`, body, { token: admin })).status, 200);
  assert.equal((await post(`/api/cards/${next.id}/answer`, body, { token })).status, 200);
});

// ---- (4) 承認条件と役割 ----

test('重要カードは、通常承認者が差し戻しも画像の追加もできない', async (t) => {
  const { login, make, answer, status, post } = await ssoApp(t);
  const [high, normal] = [await login('UHIGH'), await login('UNORMAL')];
  const made = make({ risk: 'high' });
  assert.equal((await answer(normal, made, { decision: 'other', note: 'x' })).status, 403);
  assert.equal(status(made), 'open');
  assert.equal((await post(`/api/cards/${made.id}/uploads`, PNG, { token: normal })).status, 403);
  assert.equal((await post(`/api/cards/${made.id}/uploads`, PNG, { token: high })).status, 200);
});

test('重要カード・危険なコマンドの承認は重要承認者と管理者だけ。通常の diff は通常承認者もできる', async (t) => {
  const { login, make, answer, status } = await ssoApp(t);
  const [admin, high, normal] = [await login('UADMIN'), await login('UHIGH'), await login('UNORMAL')];
  const sheet = (kind) => ({ method: 'sheet', shown: kind });
  const cases = [
    ['重要な yesno', { risk: 'high' }, {}],
    ['危険なコマンド', { kind: 'command', command: 'rm -rf build' }, { shown: 'command' }],
    ['重要で安全なコマンド', { kind: 'command', command: 'ls', risk: 'high' }, { shown: 'command' }],
    ['重要な diff', { kind: 'diff', diff: DIFF, risk: 'high' }, { shown: 'diff' }],
  ];
  for (const [label, extra, body] of cases) {
    const first = make(extra);
    for (const method of ['swipe', 'button', 'sheet']) {
      const res = await answer(normal, first, { ...body, method });
      assert.equal(res.status, 403, `${label} 通常承認者 ${method}`);
      assert.equal(res.body.error, ja('slack.notAllowedHigh'), label);
    }
    // 種類ごとの条件（詳細シート）は、役割があっても変わらない
    assert.equal((await answer(high, first, { ...body, method: 'swipe' })).status, 403, `${label} シート以外`);
    assert.equal(status(first), 'open', label);
    assert.equal((await answer(high, first, { ...body, method: 'sheet' })).status, 200, `${label} 重要承認者`);
    assert.equal((await answer(admin, make(extra), { ...body, method: 'sheet' })).status, 200, `${label} 管理者`);
    // 重要カードは止める回答もできない。重要でない危険なコマンドの否認はできる
    assert.equal((await answer(normal, make(extra), { decision: 'reject' })).status, extra.risk === 'high' ? 403 : 200, `${label} 否認`);
  }
  assert.equal((await answer(normal, make({ kind: 'diff', diff: DIFF }), sheet('diff'))).status, 200);
  assert.equal((await answer(normal, make({ kind: 'diff', diff: DIFF }), { shown: 'diff' })).status, 403, 'diff はシートだけ');
  assert.equal((await answer(normal, make({ kind: 'command', command: 'ls' }), { shown: 'command' })).status, 200);

  // あるプロジェクトの重要承認者は、別のプロジェクトでは通常承認者
  const other = make({ project: 'secretproj', risk: 'high' });
  assert.equal((await answer(high, other, { method: 'sheet' })).status, 403);
  assert.equal(status(other), 'open');
  assert.equal((await answer(admin, other, { method: 'sheet' })).status, 200);
});

test('グループから外すと、重要な承認はすぐ拒否し、そのほかは30秒で反映する', async (t) => {
  const { slackApi, state, login, make, answer, status } = await ssoApp(t);
  const token = await login('UGHIGH');
  assert.deepEqual((await state(token)).body.me.roles, { game: 'high' });
  assert.equal((await answer(token, make({ risk: 'high' }), { method: 'sheet' })).status, 200);
  slackApi.groups.SHIGH = [];
  const high = make({ risk: 'high' });
  const res = await answer(token, high, { method: 'sheet' });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, ja('slack.notAllowedHigh'));
  assert.equal(status(high), 'open');

  slackApi.clock.now += 31_000;
  assert.deepEqual((await state(token)).body.cards, []);
  assert.equal((await answer(token, make())).status, 404);
});

test('Slack の障害中：重要な承認はできず、通常の操作は前の所属を5分まで使う', async (t) => {
  const { slackApi, state, login, make, answer, status } = await ssoApp(t);
  const [grouped, named, admin] = [await login('UGHIGH'), await login('UHIGH'), await login('UADMIN')];
  const normal = await login('UNORMAL');
  await state(grouped);
  await state(normal);
  slackApi.failures['usergroups.users.list'] = 'internal_error';

  const high = make({ risk: 'high' });
  const res = await answer(grouped, high, { method: 'sheet' });
  assert.equal(res.status, 502);
  assert.equal(res.body.error, ja('slack.checkFailed'));
  assert.equal(status(high), 'open');

  slackApi.clock.now += 31_000;
  assert.equal((await answer(normal, make())).status, 200, '前の所属で通常の承認');
  assert.equal((await state(normal)).body.cards.length > 0, true);

  slackApi.clock.now += 5 * 60_000;
  const late = make();
  // 前の所属を使える時間を過ぎたら、何も見せず「確かめられない」と返す（役割なしとは扱わない）
  const expired = await state(normal);
  assert.equal(expired.status, 502);
  assert.equal(expired.body.error, ja('slack.checkFailed'));
  assert.equal(expired.body.cards, undefined);
  assert.equal((await answer(normal, late)).status, 502);
  assert.equal((await answer(normal, late, { decision: 'reject' })).status, 502);
  assert.equal(status(late), 'open');
  // 名前で指定した人と管理者は、問い合わせに頼らない
  assert.equal((await answer(named, high, { method: 'sheet' })).status, 200);
  assert.equal((await answer(admin, late)).status, 200);

  // 直れば、そのまま使える
  delete slackApi.failures['usergroups.users.list'];
  slackApi.clock.now += 31_000;
  assert.equal((await state(normal)).status, 200);
});

test('Slack の障害中でも、問い合わせの要らないプロジェクトは表示する', async (t) => {
  const { slackApi, state, login, make } = await ssoApp(t);
  // secretproj は名前だけで決まり、game はユーザーグループに問い合わせる
  const named = await login('UHIDDEN');
  make({ project: 'game' });
  make({ project: 'secretproj' });
  slackApi.failures['usergroups.users.list'] = 'internal_error';
  const res = await state(named);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.cards.map((c) => c.project), ['secretproj']);
});

test('Slack の障害中：重要な承認の連打では、問い合わせを繰り返さない', async (t) => {
  const { slackApi, login, make, answer } = await ssoApp(t);
  const normal = await login('UNORMAL');
  const high = make({ risk: 'high' });
  slackApi.failures['usergroups.users.list'] = 'ratelimited';
  const asked = () => slackApi.calls.filter((c) => c.method === 'usergroups.users.list').length;
  assert.equal((await answer(normal, high, { method: 'sheet' })).status, 502);
  const first = asked();
  for (let n = 0; n < 5; n += 1) assert.equal((await answer(normal, high, { method: 'sheet' })).status, 502);
  assert.equal(asked(), first);
});

test('Slack に接続できない間のログイン開始は、エラー画面にせずログイン画面に戻す', async (t) => {
  const store = createStore({ dataDir: tmp(t), lang: 'ja' });
  t.after(() => store.close());
  const slack = { team: async () => { throw new Error('auth.test: HTTP 503'); } };
  const sso = createSlackAuth({ store, slack, ...SSO, webUrl: WEB_URL, log: () => {} });
  assert.equal((await sso.start('c_0a')).location, '/#slack-error=failed&card=c_0a');
  assert.equal((await sso.start('x')).location, '/#slack-error=failed');
});

// ---- (5) 取り消しと同時回答 ----

test('取り消せるのは、回答した本人と管理者だけ', async (t) => {
  const { post, login, make, answer, status } = await ssoApp(t);
  const [admin, high, normal] = [await login('UADMIN'), await login('UHIGH'), await login('UNORMAL')];
  const undo = (token, target, id) => post(`/api/cards/${target.id}/undo`, { response_id: id }, { token });

  const first = make();
  const byNormal = (await answer(normal, first)).body.response_id;
  const refused = await undo(high, first, byNormal);
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error, ja('error.adminOnly'));
  assert.equal(status(first), 'answered');
  assert.equal((await undo(normal, first, byNormal)).status, 200);
  assert.equal(status(first), 'open');

  const second = make();
  const byHigh = (await answer(high, second)).body.response_id;
  assert.equal((await undo(normal, second, byHigh)).status, 403);
  // 自分の回答の id を、他人が回答したカードに指定しても取り消せない
  const third = make();
  const mine = (await answer(normal, third)).body.response_id;
  assert.notEqual((await undo(normal, second, mine)).status, 200);
  assert.equal((await undo(admin, second, byHigh)).status, 200);
});

test('expected が違えば、他人の回答を上書きしない', async (t) => {
  const { app, login, make, answer } = await ssoApp(t);
  const [high, normal] = [await login('UHIGH'), await login('UNORMAL')];
  const target = make();
  const first = (await answer(high, target)).body.response_id;
  for (const expected of [null, first + 1, undefined]) {
    const res = await answer(normal, target, { decision: 'reject', expected });
    assert.equal(res.status, 409, String(expected));
    assert.equal(res.body.error, ja('error.answeredByOther'));
  }
  assert.equal(app.store.getCard(target.id, 'human').verdict.by.id, 'UHIGH');
  // 今の回答を見たうえでなら、変えられる
  assert.equal((await answer(normal, target, { decision: 'reject', expected: first })).status, 200);
  assert.equal(app.store.getCard(target.id, 'human').verdict.by.id, 'UNORMAL');

  // 同時に送っても、通るのは1つ
  const contested = make();
  const results = await Promise.all([answer(high, contested), answer(normal, contested, { decision: 'reject' })]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(app.store.getCard(contested.id, 'human').history.length, 1);
});

// ---- (6) プッシュ通知 ----

test('プッシュ：役割のないプロジェクトの件名も枚数も届かない', async (t) => {
  const { app, slackApi, sent, call, post, login, make } = await ssoApp(t);
  make({ project: 'secretproj', title: 'SECRET-OLD' });
  make({ project: 'orphan', title: 'ORPHAN-OLD' });
  const tokens = {};
  for (const user of ['UADMIN', 'UNORMAL', 'UHIDDEN', 'UGHIGH']) {
    tokens[user] = await login(user);
    const res = await post('/api/push/subscribe', { subscription: sub(user), normal_mode: 'each' }, { token: tokens[user] });
    assert.equal(res.status, 200);
  }
  // パスキー時代の購読は、このモードでは使わない
  app.store.savePushSubscription(stored('passkey', 'cred'));
  app.store.savePushSubscription(stored('anonymous', ''));

  await call('create_card', card({ project: 'secretproj', title: 'SECRET-NEW', urgency: 'urgent' }));
  await until(() => sent.length >= 2, 'secretproj の通知');
  await pause();
  assert.deepEqual(sent.map((s) => s.to).sort(), ['UADMIN', 'UHIDDEN']);
  assert.equal(sent.find((s) => s.to === 'UHIDDEN').badge, 2);
  assert.equal(sent.find((s) => s.to === 'UADMIN').badge, 3);

  sent.length = 0;
  await call('create_card', card({ title: 'GAME-NEW', urgency: 'urgent' }));
  await until(() => sent.length >= 3, 'game の通知');
  await pause();
  assert.deepEqual(sent.map((s) => s.to).sort(), ['UADMIN', 'UGHIGH', 'UNORMAL']);
  for (const item of sent.filter((s) => s.to !== 'UADMIN')) {
    assert.equal(item.badge, 1, `${item.to} の枚数`);
    assert.equal(/SECRET|ORPHAN|secretproj|orphan/.test(JSON.stringify(item)), false);
  }
  assert.equal(app.store.pendingNotifications().length, 0, '見せない分は、残さず済みにする');

  // グループから外した人には、次から届かない
  slackApi.groups.SNORMAL = [];
  slackApi.clock.now += 31_000;
  sent.length = 0;
  await call('create_card', card({ title: 'GAME-AFTER', urgency: 'urgent' }));
  await until(() => sent.length >= 2, '外した後の通知');
  await pause();
  assert.deepEqual(sent.map((s) => s.to).sort(), ['UADMIN', 'UGHIGH']);
});

test('プッシュ：まとめ通知の件名・件数・バッジも、見られる分だけ。役割を確かめられなければ送らない', async (t) => {
  let clock = new Date(2026, 0, 1, 10, 10).getTime();
  const store = createStore({ dataDir: tmp(t), lang: 'ja', undoSeconds: 0, now: () => clock });
  t.after(() => store.close());
  const sent = [];
  let broken = false;
  const push = { send: async (subscription, payload) => sent.push({ to: subscription.name, ...payload }), actionToken: () => 'x' };
  const allowed = { 'slack:UA': ['game'], 'slack:UB': ['secretproj'], 'slack:UC': [] };
  const audience = {
    owns: (s) => s.credential_id.startsWith('slack:'),
    canSee: async (s, slug) => {
      if (broken) throw new Error('down');
      return allowed[s.credential_id].includes(slug);
    },
  };
  const notifier = createNotifier({ store, push, audience, now: () => clock, log: () => {} });
  for (const project of ['game', 'secretproj']) store.updateProject({ project });
  for (const user of ['UA', 'UB', 'UC']) store.savePushSubscription(stored(user, `slack:${user}`, 'digest'));
  const add = (extra) => notifier.schedule(store.createCard(card(extra)));
  add({ title: 'G1' });
  add({ title: 'G2' });
  add({ title: 'S1', project: 'secretproj' });
  clock += 31 * 60_000;
  await notifier.flush();
  const of = (name) => sent.filter((s) => s.to === name);
  assert.equal(of('UA').length, 1);
  assert.equal(of('UA')[0].badge, 2);
  assert.match(of('UA')[0].title, /2/);
  assert.equal(/S1|secretproj/.test(JSON.stringify(of('UA'))), false);
  assert.equal(of('UB').length, 1);
  assert.equal(of('UB')[0].badge, 1);
  assert.equal(of('UB')[0].body, 'S1');
  assert.equal(of('UC').length, 0);
  assert.equal(store.pendingNotifications().length, 0);

  sent.length = 0;
  broken = true;
  add({ title: 'G3', urgency: 'urgent' });
  await new Promise((resolve) => setImmediate(resolve));
  await notifier.flush();
  await pause();
  assert.equal(sent.length, 0);
  assert.equal(store.pendingNotifications().length > 0, true, '確かめられない分は、捨てずに残す');

  // 障害が15分より長引いても、再送の回数切れで捨てない
  for (let n = 0; n < 30; n += 1) {
    clock += 2 * 60_000;
    await notifier.flush();
  }
  assert.equal(sent.length, 0);

  // 直った後のやり直しで届く
  broken = false;
  clock += 2 * 60_000;
  await notifier.flush();
  assert.deepEqual(of('UA').map((s) => s.body), ['G3']);
  assert.equal(of('UB').length + of('UC').length, 0);
});

test('プッシュ：他人の購読は、変更・解除・テストができない', async (t) => {
  const { app, sent, post, login } = await ssoApp(t);
  const [admin, high, normal] = [await login('UADMIN'), await login('UHIGH'), await login('UNORMAL')];
  const theirs = (await post('/api/push/subscribe', { subscription: sub('theirs'), normal_mode: 'each' }, { token: normal })).body;
  app.store.savePushSubscription(stored('passkey', 'cred'));
  const passkey = app.store.listPushSubscriptions().find((s) => s.credential_id === 'cred');
  // 管理者でも、他人の端末は操作できない
  for (const [token, id] of [[high, theirs.id], [admin, theirs.id], [admin, passkey.id]]) {
    assert.equal((await post('/api/push/settings', { id, normal_mode: 'off' }, { token })).status, 404);
    assert.equal((await post('/api/push/test', { id }, { token })).status, 404);
    assert.equal((await post('/api/push/unsubscribe', { id }, { token })).status, 200);
    assert.equal(app.store.getPushSubscription(id)?.normal_mode, 'each');
  }
  assert.equal(sent.length, 0);
  assert.equal((await post('/api/push/test', { id: theirs.id }, { token: normal })).status, 200);
  assert.deepEqual(sent.map((s) => s.to), ['theirs']);
  assert.equal(sent[0].badge, 0);
});

test('プッシュ：通知にボタンを付けず、通知からは回答できない', async (t) => {
  const { app, sent, call, post, login, status } = await ssoApp(t);
  const token = await login('UNORMAL');
  const mine = (await post('/api/push/subscribe', { subscription: sub('mine'), normal_mode: 'each' }, { token })).body;
  const { card_id: id } = await call('create_card', card());
  await until(() => sent.length >= 1, '通知');
  assert.equal(sent[0].token, undefined);
  assert.equal(sent[0].actions, undefined);
  // 署名が正しいトークンでも、ログインしていても受け付けない
  const res = await post('/api/push/act', { token: app.push.actionToken(id, 1, mine.id), decision: 'approve' }, { token });
  assert.equal(res.status, 403);
  assert.equal(status({ id }), 'open');
});

test('プッシュ：購読は1人5件まで。パスキーの購読は数えない', async (t) => {
  const { app, post, login } = await ssoApp(t);
  for (let i = 0; i < 20; i += 1) app.store.savePushSubscription(stored(`passkey${i}`, 'cred'));
  const token = await login('UNORMAL');
  const subscribe = (name, as = token) => post('/api/push/subscribe', { subscription: sub(name), normal_mode: 'each' }, { token: as });
  for (let i = 0; i < 5; i += 1) assert.equal((await subscribe(`n${i}`)).status, 200);
  assert.equal((await subscribe('n5')).status, 409);
  assert.equal((await subscribe('n0')).status, 200, '同じ端末の登録し直し');
  assert.equal((await subscribe('a0', await login('UADMIN'))).status, 200);
});

// ---- (7) auth reset と restore ----

const sessions = (dataDir) => {
  const db = new DatabaseSync(path.join(dataDir, 'system.sqlite'), { readOnly: true });
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM slack_sessions').get();
  db.close();
  return n;
};

test('auth reset は Slack のログインと購読を消す', async (t) => {
  const { app, dataDir, state, post, login, call } = await ssoApp(t);
  const tokens = [await login('UADMIN'), await login('UNORMAL')];
  await post('/api/push/subscribe', { subscription: sub('a'), normal_mode: 'each' }, { token: tokens[0] });
  await call('create_card', card());
  const result = await cli(['auth', 'reset', '--data-dir', dataDir]);
  assert.equal(result.status, 0, result.out);
  assert.equal(sessions(dataDir), 0);
  for (const token of tokens) assert.equal((await state(token)).status, 401);
  assert.equal(app.store.listPushSubscriptions().length, 0);
});

test('restore は控えの中の Slack のログインを消す（--keep-sessions なら残す）', async (t) => {
  const { dir, dataDir, login } = await ssoApp(t);
  await login('UNORMAL');
  const out = path.join(dir, 'backup');
  const made = await cli(['backup', '--data-dir', dataDir, '--out', out]);
  assert.equal(made.status, 0, made.out);
  for (const [name, args, expected] of [['cleared', [], 0], ['kept', ['--keep-sessions'], 1]]) {
    const fresh = path.join(dir, name);
    const result = await cli(['restore', out, '--data-dir', fresh, '--yes', ...args]);
    assert.equal(result.status, 0, result.out);
    assert.equal(sessions(fresh), expected, name);
  }
});

// ---- (8) 起動条件とほかのモード ----

test('--auth slack は、https の web-url と Slack の設定がそろわなければ起動しない', async (t) => {
  const dir = tmp(t);
  const { apiKeyFile, configPath } = writeFiles(dir);
  const slack = { ...TOKENS, configPath };
  const base = { dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, auth: 'slack', webUrl: WEB_URL, slack, slackLogin: SSO };
  for (const webUrl of [undefined, 'http://cards.example.test', 'http://localhost:8793', 'cards.example.test']) {
    await assert.rejects(startApp({ ...base, webUrl }), /https --web-url/, String(webUrl));
  }
  for (const missing of [{ slack: undefined }, { slackLogin: undefined }, { slackLogin: { clientId: 'a' } }, { slackLogin: { clientSecret: 'b' } }]) {
    await assert.rejects(startApp({ ...base, ...missing }), /CARDS_SLACK_CLIENT_ID and CARDS_SLACK_CLIENT_SECRET/);
  }
  for (const partial of [{ ...TOKENS }, { botToken: TOKENS.botToken, configPath }, { appToken: TOKENS.appToken, configPath }]) {
    await assert.rejects(startApp({ ...base, slack: partial }), /together/);
  }
});

test('CLI：--auth slack は環境変数の Client ID と Secret を使う', async (t) => {
  const dir = tmp(t);
  const { apiKeyFile, configPath } = writeFiles(dir);
  // 使用中のポートを指定して、起動の確認を通った後、Slack につなぐ前に止める
  const busy = net.createServer();
  await new Promise((resolve) => busy.listen(0, '127.0.0.1', resolve));
  t.after(() => busy.close());
  const args = ['--api-key-file', apiKeyFile, '--data-dir', path.join(dir, 'data'), '--auth', 'slack', '--web-url', WEB_URL,
    '--mcp-port', String(busy.address().port)];
  const env = { CARDS_SLACK_CONFIG: configPath, CARDS_SLACK_BOT_TOKEN: TOKENS.botToken, CARDS_SLACK_APP_TOKEN: TOKENS.appToken };

  const missing = await cli(args, { ...env, CARDS_SLACK_CLIENT_ID: 'id' });
  assert.notEqual(missing.status, 0);
  assert.match(missing.out, /CARDS_SLACK_CLIENT_SECRET/);
  const complete = await cli(args, { ...env, CARDS_SLACK_CLIENT_ID: 'id', CARDS_SLACK_CLIENT_SECRET: 'the-secret' });
  assert.notEqual(complete.status, 0);
  assert.match(complete.out, /EADDRINUSE/);
  assert.equal(complete.out.includes('the-secret'), false);

  const en = translator('en');
  const doctor = ['doctor', '--data-dir', path.join(dir, 'data'), '--api-key-file', apiKeyFile, '--auth', 'slack', '--web-url', WEB_URL];
  const bad = await cli(doctor, env);
  assert.ok(bad.out.includes(en('cli.doctor.slackLoginBad')), bad.out);
  const good = await cli(doctor, { ...env, CARDS_SLACK_CLIENT_ID: 'id', CARDS_SLACK_CLIENT_SECRET: 'the-secret' });
  assert.equal(good.out.includes(en('cli.doctor.slackLoginBad')), false, good.out);
  assert.equal(good.out.includes('the-secret'), false);
});

test('--auth slack は、Slack ボタンの重要承認を自動で有効にしない', async (t) => {
  for (const [option, available] of [[{}, false], [{ allowHighRiskSlack: true }, true]]) {
    const { app, state, login } = await ssoApp(t, option);
    const { server } = (await state(await login('UADMIN'))).body;
    assert.equal(server.high_risk_slack_available, available);
    const high = app.store.createCard(card({ risk: 'high' }));
    const run = () => app.store.answer(high.id, { rev: 1, decision: 'approve', method: 'button' }, 'slack');
    if (available) run();
    else assert.throws(run, /error.highRiskSlack/);
  }
});

test('on / off では Slack ログインの入口がなく、Slack の購読は使わない', async (t) => {
  for (const mode of ['on', 'strict', 'off']) {
    const dir = tmp(t);
    const { apiKeyFile } = writeFiles(dir);
    const app = await startApp({ dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, lang: 'ja', auth: mode });
    t.after(() => app.close());
    const sent = [];
    app.push.send = async (subscription) => { sent.push(subscription.name); };
    const base = `http://127.0.0.1:${app.webPort}`;
    const post = async (url, body) => (await fetch(base + url, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-cards-client': 'web' }, body: JSON.stringify(body),
    })).status;
    assert.equal((await fetch(`${base}/auth/slack/start`, { redirect: 'manual' })).status, 404, mode);
    assert.equal((await fetch(`${base}/auth/slack/callback?state=x`, { redirect: 'manual' })).status, 404, mode);
    assert.equal(await post('/api/auth/slack/session', { ticket: 'x' }), mode === 'off' ? 404 : 401, mode);

    app.store.updateProject({ project: 'game' });
    app.store.savePushSubscription(stored('slack-sub', 'slack:UNORMAL'));
    const [slackSub] = app.store.listPushSubscriptions();
    const target = app.store.createCard(card());
    assert.equal(await post('/api/push/act', { token: app.push.actionToken(target.id, 1, slackSub.id), decision: 'approve' }), 403, mode);
    assert.equal(app.store.getCard(target.id, 'human').status, 'open');
    if (mode === 'off') {
      assert.equal(await post('/api/push/test', { id: slackSub.id }), 404);
      const state = await (await fetch(`${base}/api/state`)).json();
      assert.deepEqual(state.push, []);
      assert.equal(state.me, undefined);
    }
    assert.deepEqual(sent, []);
  }
});
