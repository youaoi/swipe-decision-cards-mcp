import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startApp } from '../src/app.mjs';
import { createAuth } from '../src/auth.mjs';
import { createNotifier } from '../src/notify.mjs';
import { createStore } from '../src/store.mjs';
import { actionChallenge } from '../src/web/passkey.js';

const cli = fileURLToPath(new URL('../bin/cli.mjs', import.meta.url));
const sha256 = (value) => crypto.createHash('sha256').update(value).digest();
const b64 = (value) => Buffer.from(value).toString('base64url');

// テスト用の認証器に必要な分だけの CBOR
function cbor(value) {
  const head = (major, n) => (n < 24 ? Buffer.from([(major << 5) | n])
    : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255]));
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
}

function authenticator({ rpId = 'localhost', uv = true } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const id = crypto.randomBytes(16);
  const flags = uv ? 0x05 : 0x01;
  const clientData = (type, challenge, origin) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  const envelope = (response) => ({ id: b64(id), rawId: b64(id), type: 'public-key', clientExtensionResults: {}, response });
  return {
    create(options, origin) {
      const cose = new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(x, 'base64url')], [-3, Buffer.from(y, 'base64url')]]);
      const length = Buffer.alloc(2);
      length.writeUInt16BE(id.length);
      const authData = Buffer.concat([sha256(rpId), Buffer.from([flags | 0x40]), Buffer.alloc(4), Buffer.alloc(16), length, id, cbor(cose)]);
      return envelope({
        clientDataJSON: b64(clientData('webauthn.create', options.challenge, origin)),
        attestationObject: b64(cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]))),
        transports: ['internal'],
      });
    },
    get(challenge, origin) {
      const authData = Buffer.concat([sha256(rpId), Buffer.from([flags]), Buffer.alloc(4)]);
      const data = clientData('webauthn.get', challenge, origin);
      return envelope({
        clientDataJSON: b64(data),
        authenticatorData: b64(authData),
        signature: b64(crypto.sign('sha256', Buffer.concat([authData, sha256(data)]), privateKey)),
      });
    },
  };
}

async function setup(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-auth-'));
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const dataDir = path.join(dir, 'data');
  const app = await startApp({ dataDir, apiKeyFile, mcpPort: 0, webPort: 0, undoSeconds: 0, lang: 'ja', ...options });
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${app.mcpPort}/mcp`), {
    requestInit: { headers: { authorization: 'Bearer test-key' } },
  }));
  t.after(async () => {
    await client.close();
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const webBase = `http://127.0.0.1:${app.webPort}`;
  const origin = `http://localhost:${app.webPort}`;
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const body = result.content[0].text;
    return result.isError ? { error: body } : JSON.parse(body);
  };
  let token = '';
  const headers = () => (token ? { authorization: `Bearer ${token}` } : {});
  const post = async (url, body = {}) => {
    const res = await fetch(`${webBase}${url}`, {
      method: 'POST', headers: { ...headers(), 'content-type': 'application/json', 'x-cards-client': 'web' }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const state = async () => {
    const res = await fetch(`${webBase}/api/state`, { headers: headers() });
    return { status: res.status, ...await res.json() };
  };
  const auth = createAuth({ store: app.store });
  // コードを出して端末を登録し、ログインしたままにする
  const register = async (device = authenticator(), code = auth.issueCode().code) => {
    const { body } = await post('/api/auth/register/options', { code });
    const done = await post('/api/auth/register', { ticket: body.ticket, response: device.create(body.options, origin) });
    assert.equal(done.status, 200, done.body.error);
    token = done.body.token;
    return device;
  };
  // strict の確認を付けて送る
  const confirmed = async (device, url, body, sign = body) => {
    const { nonce } = (await post('/api/auth/nonce')).body;
    const response = device.get(await actionChallenge(nonce, url, sign), origin);
    return post(url, { ...body, assertion: { nonce, response } });
  };
  return { app, auth, call, post, state, register, confirmed, origin, webBase, dataDir, setToken: (value) => { token = value; }, token: () => token };
}

const card = (extra = {}) => ({
  project: 'game', guidelines_rev: 1, asker: 'agent-a', title: '件名', question: 'この形で実装します。よいですか？',
  yes_label: '実装する', no_label: '見送る', yes_reason: '前回の指摘を反映したため', ...extra,
});

test('ログインしないと、回答画面の API と添付は使えない', async (t) => {
  const { call, post, state, register, webBase, app } = await setup(t);
  await call('update_project', { project: 'game' });
  const upload = await call('create_upload', { project: 'game', filename: 'a.txt' });
  await fetch(upload.upload_url, { method: 'PUT', body: 'abc' });
  const { card_id } = await call('create_card', card({ attachments: [{ upload_id: upload.upload_id }] }));

  const denied = await state();
  assert.equal(denied.status, 401);
  assert.equal(denied.login.registered, false);
  assert.equal((await post(`/api/cards/${card_id}/answer`, { rev: 1, decision: 'approve' })).status, 401);
  assert.equal((await post('/api/settings', { quiet_start: '23:00', quiet_end: '07:00' })).status, 401);
  assert.equal((await post('/api/auth/code')).status, 401);
  assert.equal((await post('/api/requests/r_00', { decision: 'approve' })).status, 401);
  assert.equal((await fetch(`${webBase}/files/game/${upload.upload_id}`)).status, 403);
  assert.equal((await fetch(`${webBase}/passkey.js`)).status, 200);

  await register();
  const { cards, devices } = await state();
  assert.equal(devices.length, 1);
  const { url } = cards[0].attachments[0];
  assert.equal(await (await fetch(`${webBase}${url}`)).text(), 'abc');
  assert.equal((await fetch(`${webBase}${url}x`)).status, 403);
  assert.equal((await post(`/api/cards/${card_id}/answer`, { rev: 1, decision: 'approve' })).status, 200);
  assert.equal(app.store.getCard(card_id).status, 'answered');

  const redirected = await new Promise((resolve) => { http.get(`${webBase}/`, resolve); });
  assert.equal(redirected.statusCode, 302);
  assert.match(redirected.headers.location, /^http:\/\/localhost:/);
});

test('登録コードは1回限りで、5回間違えると使えない。Mac のコマンドは端末があると出さない', async (t) => {
  const { app, auth, post, register, dataDir } = await setup(t);
  const run = (command) => spawnSync(process.execPath, [cli, 'auth', command, '--data-dir', dataDir, '--lang', 'en'], { encoding: 'utf8' });
  const { code } = auth.issueCode();
  const wrong = code === '000000' ? '000001' : '000000';
  for (let i = 0; i < 5; i += 1) assert.equal((await post('/api/auth/register/options', { code: wrong })).status, 403);
  assert.equal((await post('/api/auth/register/options', { code })).status, 403);
  assert.equal(app.store.authNotices(0)[0].kind, 'auth.codeFailed');
  // 未ログインの呼び出しを繰り返しても、ログイン中の確認は押し出されない
  const { nonce } = auth.nonce({ hash: 'x' });
  for (let i = 0; i < 250; i += 1) await auth.loginOptions({ rpID: 'localhost' });
  await assert.rejects(auth.confirm({ hash: 'x' }, '/u', { assertion: { nonce, response: {} } }, {}), /passkeyUnknown/);

  const issued = run('code');
  assert.equal(issued.status, 0, issued.stderr);
  const fromCli = issued.stdout.match(/\d{6}/)[0];
  await register(authenticator(), fromCli);
  assert.equal((await post('/api/auth/register/options', { code: fromCli })).status, 403, '使ったコード');
  const refused = run('code');
  assert.equal(refused.status, 1);
  assert.doesNotMatch(refused.stdout, /\d{6}/);
  assert.equal(spawnSync(process.execPath, [cli, 'auth', 'code', '--data-dir', path.join(dataDir, 'none')], { encoding: 'utf8' }).status, 1);
});

test('端末が未登録でもカードとプロジェクトは登録でき、AI には登録の案内を返す', async (t) => {
  const { call, register, dataDir } = await setup(t);
  const results = [
    await call('update_project', { project: 'game' }),
    await call('get_project', { project: 'game' }),
    await call('get_project'),
    await call('create_card', card()),
  ];
  for (const result of results) assert.match(result.setup_notice, /auth code/);
  assert.equal(results[3].status, 'open');

  // https の回答画面があるときは、コマンドがコードと QR を表示する
  const run = (...args) => spawnSync(process.execPath, [cli, 'auth', 'code', '--data-dir', dataDir, '--lang', 'en', ...args], { encoding: 'utf8' });
  assert.match(run('--web-url', 'http://localhost:8793').stdout, /shown when --web-url/);
  const shown = run('--web-url', 'https://cards.example.test:8445');
  assert.match(shown.stdout, /\d{6}[\s\S]*\x1b\[[\s\S]*Scan it/);
  assert.equal(spawnSync(process.execPath, [cli, 'auth', 'reset', '--open', '--data-dir', dataDir]).status, 1);

  await register();
  for (const result of [await call('get_project', { project: 'game' }), await call('create_card', card())]) {
    assert.equal(result.setup_notice, undefined);
  }
});

test('別のオリジン、本人確認なし、値の使い回し、登録していない鍵は拒否する', async (t) => {
  const { post, register, origin, auth } = await setup(t);
  const tryRegister = async (device, at) => {
    const { body } = await post('/api/auth/register/options', { code: auth.issueCode().code });
    return post('/api/auth/register', { ticket: body.ticket, response: device.create(body.options, at) });
  };
  assert.equal((await tryRegister(authenticator(), 'http://localhost:1')).status, 403);
  assert.equal((await tryRegister(authenticator({ uv: false }), origin)).status, 403);
  assert.equal((await tryRegister(authenticator({ rpId: 'evil.example' }), origin)).status, 403);

  const device = await register();
  const login = async (response) => post('/api/auth/login', { response });
  const challenge = async () => (await post('/api/auth/login/options')).body.options.challenge;
  const once = device.get(await challenge(), origin);
  assert.equal((await login(once)).status, 200);
  assert.equal((await login(once)).status, 403, '同じ値は1回だけ');
  assert.equal((await login(device.get(await challenge(), 'http://localhost:1'))).status, 403);
  assert.equal((await login(authenticator().get(await challenge(), origin))).status, 403);
  assert.equal((await login(device.get('AAAA', origin))).status, 403);
});

test('重要カードの重要度は下げられない（認証なしでも）', async (t) => {
  const { call } = await setup(t, { auth: 'off' });
  await call('update_project', { project: 'game' });
  const { card_id } = await call('create_card', card({ risk: 'high' }));
  assert.match((await call('update_card', { card_id, patch: { risk: 'normal' } })).error, /下げられません/);
  assert.match((await call('update_card', { card_id, patch: { risk: null } })).error, /下げられません/);
  assert.equal((await call('update_card', { card_id, patch: { title: '直した件名' } })).rev, 2);
});

test('安全に関わる変更は、承認するまで反映しない', async (t) => {
  const { call, post, state, register, app } = await setup(t);
  const created = await call('update_project', { project: 'game', paused: true });
  assert.equal(created.project.paused, true, '作るときの初期値はそのまま');
  assert.equal(created.pending_approval, undefined);

  const asked = await call('update_project', { project: 'game', paused: false, name: '新しい名前', card_guidelines: '短く書く' });
  assert.equal(asked.project.paused, true);
  assert.equal(asked.project.name, '新しい名前', '安全に関わらない項目はすぐ反映');
  assert.equal(asked.project.guidelines_rev, 1);
  assert.deepEqual(asked.pending_approval.map((r) => [r.field, r.status]), [['paused', 'pending'], ['card_guidelines', 'pending']]);
  const [paused, guidelines] = asked.pending_approval.map((r) => r.card_id);
  assert.equal((await call('get_card', { card_id: paused })).status, 'pending');
  assert.match((await call('update_card', { card_id: paused, patch: { title: 'x' } })).error, /ありません/, 'AI は書き換えられない');

  // 同じ項目の新しいリクエストは、古いものを置き換える
  const again = await call('update_project', { project: 'game', card_guidelines: 'もっと短く書く' });
  assert.equal((await call('get_card', { card_id: guidelines })).status, 'replaced');

  await register();
  assert.equal((await state()).requests.length, 2);
  assert.equal((await post(`/api/requests/${paused}`, { decision: 'approve' })).status, 200);
  assert.equal(app.store.getProject('game').paused, false);
  assert.equal((await post(`/api/requests/${paused}`, { decision: 'approve' })).status, 409);

  // 承認の前に値が変わったら、無効になる
  assert.equal((await post('/api/projects/game', { card_guidelines: '画面で直した' })).status, 200);
  const stale = again.pending_approval[0].card_id;
  assert.equal((await call('get_card', { card_id: stale })).status, 'stale');
  assert.equal((await post(`/api/requests/${stale}`, { decision: 'approve' })).status, 409);
  assert.equal(app.store.getProject('game').card_guidelines, '画面で直した');

  const quiet = await call('update_settings', { quiet_start: '23:00', quiet_end: '07:00', language: 'ja' });
  assert.equal(quiet.settings.quiet_start, '');
  assert.equal((await post(`/api/requests/${quiet.pending_approval[0].card_id}`, { decision: 'reject' })).status, 200);
  assert.equal(app.store.getSettings().quiet_start, '');
  const approved = await call('update_settings', { quiet_start: '22:00', quiet_end: '06:00' });
  assert.equal((await post(`/api/requests/${approved.pending_approval[0].card_id}`, { decision: 'approve' })).status, 200);
  assert.deepEqual([app.store.getSettings().quiet_start, app.store.getSettings().quiet_end], ['22:00', '06:00']);
});

test('重要カードのスワイプ承認を有効にする変更は、新しいプロジェクトでも承認を待つ', async (t) => {
  const { call } = await setup(t, { allowHighRiskSwipe: true });
  const created = await call('update_project', { project: 'game', allow_swipe_high_risk: true });
  assert.equal(created.project.allow_swipe_high_risk, false);
  assert.deepEqual(created.pending_approval.map((r) => r.field), ['allow_swipe_high_risk']);
});

test('strict では、重要な操作のたびに内容に結びついたパスキーの確認が要る', async (t) => {
  const { call, post, register, confirmed, app } = await setup(t, { auth: 'strict', allowHighRiskSwipe: true });
  await call('update_project', { project: 'game' });
  assert.match((await call('update_project', { project: 'game', allow_swipe_high_risk: true })).error, /strict/);
  const { card_id } = await call('create_card', card({ risk: 'high' }));
  const normal = (await call('create_card', card())).card_id;
  const device = await register();
  const url = `/api/cards/${card_id}/answer`;
  const approve = { rev: 1, decision: 'approve', method: 'sheet' };

  assert.equal((await post(url, approve)).status, 403);
  assert.equal((await confirmed(device, url, approve, { ...approve, note: '別の内容' })).status, 403);
  assert.equal((await confirmed(authenticator(), url, approve)).status, 403);
  const { nonce } = (await post('/api/auth/nonce')).body;
  const response = device.get(await actionChallenge(nonce, url, approve), `http://localhost:${app.webPort}`);
  const sent = { ...approve, assertion: { nonce, response } };
  assert.equal((await post(url, sent)).status, 200);
  assert.equal((await post(url, sent)).status, 403, '使い回せない');
  assert.equal((await post(`/api/cards/${normal}/answer`, { rev: 1, decision: 'approve' })).status, 200);
  assert.equal((await post(url, { rev: 1, decision: 'reject', method: 'sheet' })).status, 200, '否認は確認なし');

  const settings = { quiet_start: '23:00', quiet_end: '07:00' };
  assert.equal((await post('/api/settings', settings)).status, 403);
  assert.equal((await confirmed(device, '/api/settings', settings)).status, 200);
  assert.equal((await post('/api/settings', { ...settings, language: 'ja' })).status, 200, '値が変わらなければ確認なし');
  assert.equal((await post('/api/projects/game', { paused: true })).status, 403);
  assert.equal((await post('/api/projects/game', { name: '名前' })).status, 200);
  assert.equal((await confirmed(device, '/api/projects/game', { paused: true })).status, 200);
  assert.equal((await post('/api/auth/code')).status, 403);
  assert.equal((await confirmed(device, '/api/auth/code', {})).status, 200);

  const { pending_approval: [request] } = await call('update_project', { project: 'game', notify_urgent: false });
  assert.equal((await post(`/api/requests/${request.card_id}`, { decision: 'approve' })).status, 403);
  assert.equal((await confirmed(device, `/api/requests/${request.card_id}`, { decision: 'approve' })).status, 200);
});

test('端末の追加と削除、ログアウト、リセット。カードと設定は残る', async (t) => {
  const { auth, call, post, state, register, origin, setToken, token, dataDir } = await setup(t);
  await call('update_project', { project: 'game' });
  await call('create_card', card());
  await register();
  const first = token();
  const only = (await state()).devices[0].id;
  assert.equal((await post(`/api/auth/devices/${only}/remove`)).status, 409, '最後の端末は消せない');
  const { code } = (await post('/api/auth/code')).body;
  const second = authenticator();
  await register(second, code);
  setToken(first);
  let now = await state();
  assert.equal(now.devices.length, 2);
  assert.deepEqual([...new Set(now.notices.map((n) => n.kind))].sort(), ['auth.code', 'auth.registered']);
  assert.equal((await post('/api/auth/seen', { id: now.notices[0].id })).status, 200);
  assert.equal((await state()).notices.length, 0);

  const added = now.devices.find((d) => !d.current).id;
  assert.equal((await post(`/api/auth/devices/${added}/remove`)).status, 200);
  const challenge = (await post('/api/auth/login/options')).body.options.challenge;
  assert.equal((await post('/api/auth/login', { response: second.get(challenge, origin) })).status, 403);
  assert.equal((await post('/api/auth/logout')).status, 200);
  assert.equal((await state()).status, 401);

  await register(authenticator(), auth.issueCode().code);
  const files = auth.signFile('/files/game/up_00');
  const reset = spawnSync(process.execPath, [cli, 'auth', 'reset', '--data-dir', dataDir, '--lang', 'ja'], { encoding: 'utf8' });
  assert.equal(reset.status, 0, reset.stderr);
  assert.equal((await state()).status, 401, 'リセットは全部のログインを切る');
  const [pathname, query] = files.split('?');
  assert.equal(auth.checkFile(pathname, new URLSearchParams(query)), false, '署名の鍵も作り直す');
  await register();
  now = await state();
  assert.equal(now.cards.length, 1);
  assert.ok(now.notices.some((n) => n.kind === 'auth.reset'), '最初の端末にはリセットも見せる');
});

test('端末の削除はその端末の Push 購読だけを消し、リセットは全部の購読と鍵を作り直す', async (t) => {
  const { app, auth, call, post, state, register, setToken, token, dataDir } = await setup(t);
  const sub = (name) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, keys: { p256dh: 'p256', auth: 'auth' } });

  await register();
  const firstToken = token();
  const sub1 = (await post('/api/push/subscribe', { subscription: sub('first'), normal_mode: 'each' })).body;

  const { code } = (await post('/api/auth/code')).body;
  await register(authenticator(), code);
  const sub2 = (await post('/api/push/subscribe', { subscription: sub('second'), normal_mode: 'each' })).body;

  setToken(firstToken);
  const secondDevice = (await state()).devices.find((d) => !d.current).id;
  assert.equal((await post(`/api/auth/devices/${secondDevice}/remove`)).status, 200);
  assert.deepEqual((await state()).push.map((p) => p.id), [sub1.id], '消した端末の購読だけ外れる');
  assert.equal(app.store.getPushSubscription(sub2.id), undefined);

  const oldPublicKey = app.push.publicKey;
  const oldActionToken = app.push.actionToken('c_abc123', 1, sub1.id);
  assert.ok(app.push.verifyAction(oldActionToken));

  const reset = spawnSync(process.execPath, [cli, 'auth', 'reset', '--data-dir', dataDir, '--lang', 'ja'], { encoding: 'utf8' });
  assert.equal(reset.status, 0, reset.stderr);
  assert.equal(app.store.listPushSubscriptions().length, 0, 'リセットで全部の購読を消す');
  assert.equal(app.push.verifyAction(oldActionToken), null, '操作トークンの鍵も作り直す');
  assert.notEqual(app.push.publicKey, oldPublicKey, 'VAPID の鍵も作り直す');
  assert.equal((await call('get_settings')).server.push_public_key, app.push.publicKey, 'MCP の応答も新しい鍵を返す');

  await register(authenticator(), auth.issueCode().code);
  assert.equal((await state()).server.push_public_key, app.push.publicKey, 'Web の応答も新しい鍵を返す');
});

test('認証のお知らせと変更リクエストは、通知の停止中でも送る', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-notice-'));
  const store = createStore({ dataDir: dir, lang: 'ja' });
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  store.updateProject({ project: 'game', paused: true, notify_urgent: false });
  store.updateSettings({ quiet_start: '00:00', quiet_end: '23:59' });
  const sent = [];
  const notifier = createNotifier({
    store, ntfyUrl: 'http://ntfy.invalid/x', webUrl: 'https://cards.example',
    fetchImpl: async (_url, init) => { sent.push(init); return { ok: true }; },
  });
  const auth = createAuth({ store });
  const { code } = auth.issueCode();
  store.addNotice('change', { project: 'game', field: 'paused' });
  await notifier.flush();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].headers.Click, 'https://cards.example/#requests');
  assert.match(sent[1].body, /一時停止/);
  assert.match(sent[0].body, /\nhttps:\/\/cards\.example\/$/, '発行のお知らせには、別の端末で開く URL を添える');
  assert.ok(sent.every((init) => !JSON.stringify(init).includes(code)), 'コードは通知に載せない');
  await notifier.flush();
  assert.equal(sent.length, 2);
});

test('別の端末の追加：ログイン中の画面にだけ URL と QR を返し、やめるとコードは使えない', async (t) => {
  const { auth, post, setToken } = await setup(t, { webUrl: 'https://cards.example:8445' });
  const device = authenticator({ rpId: 'cards.example' });
  const first = (await post('/api/auth/register/options', { code: auth.issueCode().code })).body;
  const done = await post('/api/auth/register', { ticket: first.ticket, response: device.create(first.options, 'https://cards.example:8445') });
  assert.equal(done.status, 200, done.body.error);
  assert.equal((await post('/api/auth/code/cancel')).status, 401);
  setToken(done.body.token);

  const issued = (await post('/api/auth/code')).body;
  assert.equal(issued.url, `https://cards.example:8445/#register=${issued.code}`);
  assert.ok(issued.qr.length > 20 && issued.qr.every((row) => row.length === issued.qr.length));
  assert.equal((await post('/api/auth/code/cancel')).status, 200);
  assert.equal((await post('/api/auth/register/options', { code: issued.code })).status, 403);
});

test('https の URL がなければ、コードだけを返す', async (t) => {
  const { post, register } = await setup(t);
  await register();
  const { code, url, qr } = (await post('/api/auth/code')).body;
  assert.match(code, /^\d{6}$/);
  assert.deepEqual([url, qr], [null, null]);
});

test('--web-url があれば、このコンピューターのアドレスはそちらへ移す', async (t) => {
  const { webBase } = await setup(t, { webUrl: 'https://cards.example:8445' });
  const res = await new Promise((resolve) => { http.get(`${webBase}/`, resolve); });
  assert.equal(res.headers.location, 'https://cards.example:8445/');
});

test('パスキーが使えない URL では起動しない', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-url-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'keys'), 'k\n');
  const base = { dataDir: path.join(dir, 'data'), apiKeyFile: path.join(dir, 'keys'), mcpPort: 0, webPort: 0 };
  for (const webUrl of ['http://cards.example', 'https://100.64.0.1:8445', 'https://[::1]:1']) {
    await assert.rejects(startApp({ ...base, webUrl }), /passkeys/);
  }
  await assert.rejects(startApp({ ...base, auth: 'none' }), /auth mode/);
  await (await startApp({ ...base, webUrl: 'http://cards.example', auth: 'off' })).close();
});

test('strict では、中身を開いて確かめるカードの承認にもパスキーが要る', async (t) => {
  const { call, post, register, confirmed } = await setup(t, { auth: 'strict' });
  await call('update_project', { project: 'game' });
  const device = await register();
  for (const extra of [
    { kind: 'command', command: 'rm -rf build' },
    { kind: 'diff', diff: 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n' },
  ]) {
    const url = `/api/cards/${(await call('create_card', card(extra))).card_id}/answer`;
    const approve = { rev: 1, decision: 'approve', method: 'sheet', shown: extra.kind };
    assert.equal((await post(url, approve)).status, 403, extra.kind);
    assert.equal((await confirmed(device, url, approve)).status, 200, extra.kind);
  }
  const safe = (await call('create_card', card({ kind: 'command', command: 'ls' }))).card_id;
  assert.equal((await post(`/api/cards/${safe}/answer`, { rev: 1, decision: 'approve', shown: 'command' })).status, 200);
});
