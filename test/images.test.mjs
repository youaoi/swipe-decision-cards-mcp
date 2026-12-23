// 回答に添える画像：受け付け、認証、条件、AI への受け渡し、控え
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { cli, setup } from './ops-helper.mjs';

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const web = (app, pathname, body, headers = {}) => fetch(`http://127.0.0.1:${app.webPort}${pathname}`, {
  method: 'POST', headers: { 'x-cards-client': 'web', ...headers }, body,
});
const json = (app, pathname, body) => web(app, pathname, JSON.stringify(body), { 'content-type': 'application/json' });

test('画像は画面から付けられ、条件つきになって AI に画像として届く', async (t) => {
  const { app, dir, dataDir, seed } = await setup(t, { auth: 'off' });
  const id = await seed();
  const send = () => web(app, `/api/cards/${id}/uploads`, PNG);
  assert.equal((await web(app, `/api/cards/${id}/uploads`, 'not an image')).status, 415);
  assert.equal((await web(app, `/api/cards/${id}/uploads`, Buffer.alloc(5 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await web(app, `/api/cards/${id}/uploads`, PNG, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(`http://127.0.0.1:${app.webPort}/api/cards/${id}/uploads`, { method: 'POST', body: PNG })).status, 403);

  const image = await (await send()).json();
  assert.match(image.id, /^up_/);
  // AI のカードには使えず、ほかのカードの回答にも使えない
  const card = { project: 'game', guidelines_rev: 1, asker: 'a', title: 'T', question: 'q?', yes_label: 'y', no_label: 'n', yes_reason: 'r' };
  assert.throws(() => app.store.createCard({ ...card, attachments: [{ upload_id: image.id }] }), { key: 'error.attachmentMissing' });
  const other = app.store.createCard(card);
  assert.equal((await json(app, `/api/cards/${other.id}/answer`, { rev: 1, decision: 'approve', attachments: [image.id] })).status, 400);

  const answer = await json(app, `/api/cards/${id}/answer`, { rev: 1, decision: 'approve', method: 'sheet', attachments: [image.id] });
  assert.equal(answer.status, 200);
  const human = (await answer.json()).card.verdict;
  assert.deepEqual([human.has_conditions, human.attachments.length], [true, 1]);
  const served = await fetch(`http://127.0.0.1:${app.webPort}/files/game/${image.id}`);
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), PNG);

  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${app.mcpPort}/mcp`), {
    requestInit: { headers: { authorization: 'Bearer secret-test-key' } },
  }));
  const read = async () => (await client.callTool({ name: 'get_card', arguments: { card_id: id } })).content;
  const content = await read();
  assert.deepEqual(content[1], { type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' });

  // 答え直しは、前の画像を使い回せる
  const again = await json(app, `/api/cards/${id}/answer`, { rev: 1, decision: 'other', method: 'sheet', attachments: [image.id] });
  assert.equal(again.status, 200);
  assert.equal((await read()).length, 2);
  await client.close();

  const out = path.join(dir, 'backup');
  const made = await cli(['backup', '--data-dir', dataDir, '--out', out]);
  assert.equal(made.status, 0, made.out);
  assert.ok(fs.existsSync(path.join(out, 'files', 'game', id, image.id)));
});

test('画像を縮める大きさは起動時に決められ、画面に伝わる', async (t) => {
  const state = async (app) => (await (await fetch(`http://127.0.0.1:${app.webPort}/api/state`)).json()).server.answer_image_edge;
  assert.equal(await state((await setup(t, { auth: 'off' })).app), 1024);
  assert.equal(await state((await setup(t, { auth: 'off', answerImageEdge: 1568 })).app), 1568);
  await assert.rejects(setup(t, { auth: 'off', answerImageEdge: 100 }), /256 to 4096/);
  const bad = await cli(['--answer-image-edge', '9999']);
  assert.notEqual(bad.status, 0);
  assert.match(bad.out, /256 to 4096/);
});

test('送りかけの画像が多いときは、古いものから消える', async (t) => {
  const { app, dataDir, seed } = await setup(t, { auth: 'off' });
  const id = await seed();
  const ids = [];
  for (let i = 0; i < 14; i += 1) {
    const res = await web(app, `/api/cards/${id}/uploads`, PNG);
    assert.equal(res.status, 200);
    ids.push((await res.json()).id);
  }
  const left = fs.readdirSync(path.join(dataDir, 'incoming')).filter((name) => ids.includes(name));
  assert.equal(left.length, 12);
  assert.ok(!left.includes(ids[0]) && left.includes(ids.at(-1)));
  const answer = (image) => json(app, `/api/cards/${id}/answer`, { rev: 1, decision: 'approve', method: 'sheet', attachments: [image] });
  assert.equal((await answer(ids[0])).status, 400);
  assert.equal((await answer(ids.at(-1))).status, 200);
});

test('取り消し中の画像は AI に渡さず、付けなければ条件にならない', async (t) => {
  const { app, seed } = await setup(t, { auth: 'off', undoSeconds: 30 });
  const id = await seed();
  const image = await (await web(app, `/api/cards/${id}/uploads`, PNG)).json();
  app.store.answer(id, { rev: 1, decision: 'approve', method: 'sheet', attachments: [image.id] }, 'web');
  assert.equal(app.store.getCard(id).verdict, null);
  const plain = app.store.createCard({ project: 'game', guidelines_rev: 1, asker: 'a', title: 'T', question: 'q?', yes_label: 'y', no_label: 'n', yes_reason: 'r' });
  app.store.answer(plain.id, { rev: 1, decision: 'approve' }, 'push');
  assert.equal(app.store.getCard(plain.id, 'human').verdict.has_conditions, false);
});

test('ログインが要るときは、未ログインで画像を送れない', async (t) => {
  const { app, seed } = await setup(t);
  const id = await seed();
  assert.equal((await web(app, `/api/cards/${id}/uploads`, PNG)).status, 401);
});
