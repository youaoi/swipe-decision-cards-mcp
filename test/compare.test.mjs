import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startApp } from '../src/app.mjs';
import { createAuth } from '../src/auth.mjs';
import { canAct } from '../src/push.mjs';

const sha256 = (value) => crypto.createHash('sha256').update(value).digest();
const b64 = (value) => Buffer.from(value).toString('base64url');

function cbor(value) {
  const head = (major, n) => (n < 24 ? Buffer.from([(major << 5) | n])
    : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255]));
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
}

function authenticator(rpId = 'localhost') {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const id = crypto.randomBytes(16);
  const clientData = (type, challenge, origin) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  const envelope = (response) => ({ id: b64(id), rawId: b64(id), type: 'public-key', clientExtensionResults: {}, response });
  return {
    create(options, origin) {
      const cose = new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(x, 'base64url')], [-3, Buffer.from(y, 'base64url')]]);
      const len = Buffer.alloc(2);
      len.writeUInt16BE(id.length);
      const authData = Buffer.concat([sha256(rpId), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), len, id, cbor(cose)]);
      return envelope({
        clientDataJSON: b64(clientData('webauthn.create', options.challenge, origin)),
        attestationObject: b64(cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]))),
        transports: ['internal'],
      });
    },
    get(challenge, origin) {
      const authData = Buffer.concat([sha256(rpId), Buffer.from([0x05]), Buffer.alloc(4)]);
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-compare-'));
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const app = await startApp({ dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, undoSeconds: 0, lang: 'en', auth: 'off', ...options });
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
  const upload = async (project, filename, data = Buffer.from('fake-png-bytes')) => {
    const up = await call('create_upload', { project, filename });
    assert.ok(up.upload_id, JSON.stringify(up));
    const res = await fetch(up.upload_url, { method: 'PUT', body: data });
    assert.equal(res.status, 201);
    return up.upload_id;
  };
  const post = async (url, body, headers = {}) => {
    const res = await fetch(`${webBase}${url}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-cards-client': 'web', ...headers },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return { app, call, upload, post, webBase, origin: `http://localhost:${app.webPort}` };
}

test('画像比較カードのアップロード・作成・focus_box・回答ガード', async (t) => {
  const { call, upload, post } = await setup(t);
  await call('update_project', { project: 'dice-game', name: 'Dice game' });
  const refId = await upload('dice-game', 'current.png');
  const aId = await upload('dice-game', 'a.png');
  const bId = await upload('dice-game', 'b.png');

  const created = await call('create_card', {
    project: 'dice-game',
    guidelines_rev: 1,
    asker: 'game-agent',
    tag: 'Visual',
    kind: 'compare',
    title: 'Revolution mat style',
    question: 'Choose the best mat color.',
    references: [{ label: 'Current', upload_id: refId }],
    options: [
      { value: 'a', label: 'Wine Red', desc: 'Warm', upload_id: aId },
      { value: 'b', label: 'Deep Velvet', desc: 'Crisp', upload_id: bId, badge: 'B' },
    ],
    predicted: ['b'],
    focus_box: { x: 0.45, y: 0.55, w: 0.45, h: 0.4, label: 'Corner trim' },
  });
  assert.ok(created.card_id, JSON.stringify(created));

  let got = await call('get_card', { card_id: created.card_id });
  assert.equal(got.kind, 'compare');
  assert.equal(got.attachments.length, 3, 'reference と option の upload_id が自動で添付される');
  assert.equal(got.options[0].badge, 'A');
  assert.equal(got.options[1].badge, 'B');
  assert.equal(got.options[0].attachment_id, aId);
  assert.equal(got.references[0].attachment_id, refId);
  assert.deepEqual(got.focus_box, { x: 0.45, y: 0.55, w: 0.45, h: 0.4, label: 'Corner trim' });
  assert.equal(canAct(got), false, 'compare カードは通知ボタンで回答できない');

  // 重複指定しても attach で二重登録されない
  const dupRef = await upload('dice-game', 'dup.png');
  const dupCard = await call('create_card', {
    project: 'dice-game',
    guidelines_rev: 1,
    asker: 'game-agent',
    kind: 'compare',
    title: 'Dedup test',
    question: 'Check dedupe.',
    attachments: [{ upload_id: dupRef, caption: 'explicit' }],
    options: [
      { value: 'x', label: 'X', upload_id: dupRef },
      { value: 'y', label: 'Y' },
    ],
  });
  assert.equal((await call('get_card', { card_id: dupCard.card_id })).attachments.length, 1);

  // 回答ガード
  const swipe = await post(`/api/cards/${created.card_id}/answer`, { rev: 1, decision: 'approve', method: 'swipe', selected: ['b'] });
  assert.equal(swipe.status, 403);
  const btn = await post(`/api/cards/${created.card_id}/answer`, { rev: 1, decision: 'approve', method: 'button', selected: ['b'] });
  assert.equal(btn.status, 403);
  const emptySel = await post(`/api/cards/${created.card_id}/answer`, { rev: 1, decision: 'approve', method: 'sheet', selected: [] });
  assert.equal(emptySel.status, 400);
  const missingSel = await post(`/api/cards/${created.card_id}/answer`, { rev: 1, decision: 'approve', method: 'sheet' });
  assert.equal(missingSel.status, 400);
  const multiSel = await post(`/api/cards/${created.card_id}/answer`, { rev: 1, decision: 'approve', method: 'sheet', selected: ['a', 'b'] });
  assert.equal(multiSel.status, 400);

  const ok = await post(`/api/cards/${created.card_id}/answer`, { rev: 1, decision: 'approve', method: 'sheet', selected: ['b'] });
  assert.equal(ok.status, 200);
  got = await call('get_card', { card_id: created.card_id });
  assert.deepEqual(got.verdict.selected, ['b']);
  assert.deepEqual(got.verdict.selected_labels, ['Deep Velvet']);
  assert.equal(got.verdict.selected_meta, undefined);
});

test('ブラインド文章比較・metrics・selected_meta・改行正規化・multi', async (t) => {
  const { call, post } = await setup(t);
  await call('update_project', { project: 'infra', name: 'Infra' });

  const created = await call('create_card', {
    project: 'infra',
    guidelines_rev: 1,
    asker: 'arch-agent',
    kind: 'compare',
    blind: true,
    multi: true,
    title: 'Queue storage',
    question: 'Select the best approach.',
    criteria: ['Effort', 'Safety'],
    references: [{ label: 'Current', text: 'line1\\nline2' }],
    options: [
      { value: 'a', label: 'Extend outbox', meta: 'Gemini', detail: 'line1\\nline2-a', metrics: { Effort: 'Small', Safety: 'High' } },
      { value: 'b', label: 'Split table', meta: 'Claude', detail: 'line1\\nline2-b', metrics: { Effort: 'Medium', Safety: 'High' } },
    ],
  });
  assert.ok(created.card_id, JSON.stringify(created));

  const gotBefore = await call('get_card', { card_id: created.card_id });
  assert.equal(gotBefore.blind, true);
  assert.equal(gotBefore.match_loudness, true);
  const wrong = await call('create_card', {
    project: 'infra', guidelines_rev: 1, asker: 'arch-agent', title: 'Not compare', question: 'q?', match_loudness: false,
    yes_label: 'y', no_label: 'n', yes_reason: 'r',
  });
  assert.equal(wrong.card_id, undefined);
  const raw = await call('create_card', {
    project: 'infra', guidelines_rev: 1, asker: 'arch-agent', kind: 'compare', match_loudness: false,
    title: 'Volume', question: 'Which is louder enough?',
    options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }],
  });
  assert.equal((await call('get_card', { card_id: raw.card_id })).match_loudness, false);
  assert.equal(gotBefore.references[0].text, 'line1\nline2');
  assert.equal(gotBefore.options[0].detail, 'line1\nline2-a');

  const ok = await post(`/api/cards/${created.card_id}/answer`, { rev: 1, decision: 'approve', method: 'sheet', selected: ['a', 'b'] });
  assert.equal(ok.status, 200);
  const gotAfter = await call('get_card', { card_id: created.card_id });
  assert.deepEqual(gotAfter.verdict.selected, ['a', 'b']);
  assert.deepEqual(gotAfter.verdict.selected_labels, ['Extend outbox', 'Split table']);
  assert.deepEqual(gotAfter.verdict.selected_meta, ['Gemini', 'Claude']);

  // reject / other は selected 不要で受け付ける
  const otherCard = await call('create_card', {
    project: 'infra',
    guidelines_rev: 1,
    asker: 'arch-agent',
    kind: 'compare',
    title: 'Another compare',
    question: 'Pick one.',
    options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }],
  });
  const rej = await post(`/api/cards/${otherCard.card_id}/answer`, { rev: 1, decision: 'reject', method: 'sheet' });
  assert.equal(rej.status, 200);
  assert.equal((await call('get_card', { card_id: otherCard.card_id })).verdict.approved, false);
});

test('比較カードの入力検証エラー', async (t) => {
  const { call } = await setup(t);
  await call('update_project', { project: 'val', name: 'Validation' });
  const base = { project: 'val', guidelines_rev: 1, asker: 'a', kind: 'compare', title: 'T', question: 'Q' };

  assert.ok((await call('create_card', { ...base, options: [{ value: 'a', label: 'A' }] })).error);
  assert.ok((await call('create_card', { ...base, options: [{ value: 'a', label: 'A' }, { value: 'a', label: 'B' }] })).error);
  assert.ok((await call('create_card', {
    ...base,
    options: [{ value: 'a', label: 'A', upload_id: 'up_missing0000' }, { value: 'b', label: 'B' }],
  })).error);
  assert.ok((await call('create_card', {
    ...base,
    options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }],
    focus_box: { x: 0.6, y: 0.2, w: 0.5, h: 0.2 },
  })).error);
  assert.ok((await call('create_card', {
    ...base,
    options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }],
    focus_box: { x: -0.1, y: 0.2, w: 0.5, h: 0.2 },
  })).error);
  assert.ok((await call('create_card', {
    ...base,
    options: [{ value: 'a', label: 'A', metrics: { Unknown: 'x' } }, { value: 'b', label: 'B' }],
    criteria: ['Effort'],
  })).error);
  assert.ok((await call('create_card', {
    ...base,
    options: [{ value: 'a', label: 'A', metrics: { Effort: 'x' } }, { value: 'b', label: 'B' }],
  })).error);
  assert.ok((await call('create_card', {
    ...base,
    options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }],
    references: [{ label: 'r1' }, { label: 'r2' }, { label: 'r3' }],
  })).error);
  assert.ok((await call('create_card', {
    ...base,
    options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }],
    focus_box: { x: 0.1, y: 0.1, w: 0.01, h: 0.2 },
  })).error);
  const protoCard = await call('create_card', {
    ...base,
    criteria: ['__proto__'],
    options: [{ value: 'a', label: 'A', metrics: JSON.parse('{"__proto__":"safe"}') }, { value: 'b', label: 'B' }],
  });
  assert.ok(protoCard.card_id, JSON.stringify(protoCard));
  assert.equal(({}).polluted, undefined);
  assert.equal((await call('get_card', { card_id: protoCard.card_id })).options[0].metrics.__proto__, 'safe');
});

test('auth: on でも options と references の添付に署名付き URL が付く', async (t) => {
  const { app, call, upload, post, webBase, origin } = await setup(t, { auth: 'on' });
  await call('update_project', { project: 'sec', name: 'Secure' });
  const refId = await upload('sec', 'ref.png', Buffer.from('ref-bytes'));
  const optId = await upload('sec', 'opt.png', Buffer.from('opt-bytes'));
  await call('create_card', {
    project: 'sec',
    guidelines_rev: 1,
    asker: 'sec-agent',
    kind: 'compare',
    title: 'Signed urls',
    question: 'Check signed urls.',
    references: [{ label: 'Ref', upload_id: refId }],
    options: [
      { value: 'a', label: 'A', upload_id: optId },
      { value: 'b', label: 'B' },
    ],
  });

  const auth = createAuth({ store: app.store });
  const code = auth.issueCode().code;
  const regOpt = await post('/api/auth/register/options', { code });
  const device = authenticator('localhost');
  const reg = await post('/api/auth/register', { ticket: regOpt.body.ticket, response: device.create(regOpt.body.options, origin) });
  assert.equal(reg.status, 200);

  const stateRes = await fetch(`${webBase}/api/state`, { headers: { authorization: `Bearer ${reg.body.token}` } });
  const state = await stateRes.json();
  const c = state.cards[0];
  assert.equal(c.attachments.length, 2);
  for (const att of c.attachments) {
    assert.ok(att.url && /[?&]s=/.test(att.url) && /[?&]e=/.test(att.url), `expected signed url for ${att.id}, got ${att.url}`);
    const fileRes = await fetch(`${webBase}${att.url}`);
    assert.equal(fileRes.status, 200);
  }
});

test('updateCard で compare カードを編集しても既存の添付を保持できる', async (t) => {
  const { call, upload } = await setup(t);
  await call('update_project', { project: 'upd', name: 'Update' });
  const aId = await upload('upd', 'a.png');
  const bId = await upload('upd', 'b.png');
  const created = await call('create_card', {
    project: 'upd',
    guidelines_rev: 1,
    asker: 'agent',
    kind: 'compare',
    title: 'Before update',
    question: 'Pick.',
    options: [
      { value: 'a', label: 'A', upload_id: aId },
      { value: 'b', label: 'B', upload_id: bId },
    ],
  });
  const updated = await call('update_card', { card_id: created.card_id, patch: { title: 'After update' } });
  assert.equal(updated.rev, 2);
  const got = await call('get_card', { card_id: created.card_id });
  assert.equal(got.title, 'After update');
  assert.equal(got.attachments.length, 2);
  assert.equal(got.options[0].attachment_id, aId);
});

test('compare カードは最大12件の添付を許可する', async (t) => {
  const { call, upload } = await setup(t);
  await call('update_project', { project: 'many', name: 'Many' });
  const opts = [];
  for (let i = 0; i < 6; i += 1) {
    opts.push({ value: `o${i}`, label: `Opt ${i}`, upload_id: await upload('many', `o${i}.png`) });
  }
  const refs = [
    { label: 'R1', upload_id: await upload('many', 'r1.png') },
    { label: 'R2', upload_id: await upload('many', 'r2.png') },
  ];
  const extras = [];
  for (let i = 0; i < 4; i += 1) {
    extras.push({ upload_id: await upload('many', `e${i}.png`), caption: `Extra ${i}` });
  }
  const created = await call('create_card', {
    project: 'many',
    guidelines_rev: 1,
    asker: 'agent',
    kind: 'compare',
    title: '12 attachments',
    question: 'All 12.',
    options: opts,
    references: refs,
    attachments: extras,
  });
  assert.ok(created.card_id, JSON.stringify(created));
  assert.equal((await call('get_card', { card_id: created.card_id })).attachments.length, 12);
});
