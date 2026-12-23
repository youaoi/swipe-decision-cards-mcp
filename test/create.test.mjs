import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startApp } from '../src/app.mjs';
import { callTool, connect, createCards } from '../src/client.mjs';

const CLI = fileURLToPath(new URL('../bin/cli.mjs', import.meta.url));
const card = (title, extra = {}) => ({ title, question: 'Build it?', yes_label: 'Build', no_label: 'Skip', yes_reason: 'ok', ...extra });

async function setup(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-create-'));
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const app = await startApp({
    dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, undoSeconds: 0, lang: 'en', auth: 'off',
    ntfyUrl: 'http://127.0.0.1:1/topic', ...options,
  });
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${app.mcpPort}`;
  const conn = connect({ url, apiKeyFile });
  await callTool(conn, 'update_project', { project: 'game', name: 'Game' });
  const upload = async () => {
    const made = await callTool(conn, 'create_upload', { project: 'game', filename: 'a.png' });
    await fetch(made.upload_url, { method: 'PUT', body: 'png' });
    return made.upload_id;
  };
  return { app, conn, url, dir, apiKeyFile, upload };
}

test('create_cards はまとめて作り、通知を全カード分入れ、回答は作らない', async (t) => {
  const { app, conn } = await setup(t, { waitCommand: true });
  const result = await createCards(conn, { project: 'game', asker: 'a', tag: 'x', cards: [card('1'), card('2', { asker: 'b' })] });
  const ids = result.cards.map((c) => c.card_id);
  assert.equal(ids.length, 2);
  assert.deepEqual(ids.map((id) => app.store.getCard(id).asker), ['a', 'b']);
  assert.deepEqual(ids.map((id) => app.store.getCard(id).tag), ['x', 'x']);
  assert.match(result.wait_command, new RegExp(`--card '${ids[0]}' --card '${ids[1]}'`));
  assert.deepEqual(app.store.pendingNotifications().map((n) => n.card_id), ids);
  assert.equal(app.store.db.prepare('SELECT COUNT(*) AS n FROM card_index').get().n, 2);
  assert.deepEqual(ids.map((id) => app.store.getCard(id, 'human').history.length), [0, 0]);
});

test('1枚でも不正なら、カードも添付も変わらない', async (t) => {
  const { app, conn, upload } = await setup(t);
  const id = await upload();
  const create = (cards) => createCards(conn, { project: 'game', asker: 'a', cards });
  await assert.rejects(create([card('1', { attachments: [{ upload_id: id }] }), card('')]), /^Error: Card 2: title is required/);
  await assert.rejects(create([card('1', { attachments: [{ upload_id: id }] }), card('2', { attachments: [{ upload_id: id }] })]), /Card 2: .*upload_id/);
  await assert.rejects(create([]), /1 to 20/);
  await assert.rejects(create(Array.from({ length: 21 }, () => card('n'))), /1 to 20/);
  await assert.rejects(createCards(conn, { project: 'game', guidelines_rev: 9, asker: 'a', cards: [card('1')] }), /^Error: guidelines_rev/);
  // 1枚だけの create_card の文面は変えない
  await assert.rejects(callTool(conn, 'create_card', { project: 'game', guidelines_rev: 1, asker: 'a', ...card('') }), /^Error: title is required/);
  assert.deepEqual(app.store.listCards(), []);
  assert.deepEqual(app.store.pendingNotifications(), []);

  // 失敗した後も、同じ添付を使える
  const made = await create([card('1', { attachments: [{ upload_id: id }] })]);
  assert.equal(app.store.getCard(made.cards[0].card_id).attachments.length, 1);
});

test('create --wait は、別プロセスで作って回答を待つ', async (t) => {
  const { app, url, dir, apiKeyFile } = await setup(t);
  const file = path.join(dir, 'cards.json');
  fs.writeFileSync(file, JSON.stringify({ project: 'game', asker: 'a', cards: [card('1'), card('2')] }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CARDS_')));
  const run = (args, input) => {
    const child = spawn(process.execPath, [CLI, 'create', '--url', url, '--api-key-file', apiKeyFile, ...args], { env });
    const out = { stdout: '', stderr: '' };
    child.stdout.on('data', (d) => { out.stdout += d; });
    child.stderr.on('data', (d) => { out.stderr += d; });
    child.stdin.end(input);
    const guard = setTimeout(() => child.kill(), 20_000);
    out.exited = new Promise((resolve) => child.on('close', (code) => { clearTimeout(guard); resolve(code); }));
    return out;
  };

  const waiting = run(['--file', file, '--wait']);
  while (app.store.listCards().length < 2) await new Promise((r) => setTimeout(r, 100));
  for (const { id } of app.store.listCards()) app.store.answer(id, { rev: 1, decision: 'approve' });
  assert.equal(await waiting.exited, 0, waiting.stderr);
  const ids = JSON.parse(waiting.stderr).cards.map((c) => c.card_id);
  const result = JSON.parse(waiting.stdout);
  assert.deepEqual([result.done, result.cards.map((c) => c.card_id)], [true, ids]);

  // 標準入力から読み、--wait なしは作成結果だけ
  const plain = run([], fs.readFileSync(file));
  assert.equal(await plain.exited, 0, plain.stderr);
  assert.equal(JSON.parse(plain.stdout).cards.length, 2);
  // 指定の誤りは、作る前に断る
  const bad = run(['--file', file, '--wait', '--mode', 'x']);
  assert.equal(await bad.exited, 1);
  assert.equal(app.store.listCards().length, 4);
});

test('書き込みの途中で失敗したら全部戻し、添付は使い直せる', async (t) => {
  const { app, conn, dir, upload } = await setup(t);
  const id = await upload();
  const input = { project: 'game', asker: 'a', cards: [card('1', { attachments: [{ upload_id: id }] }), card('2')] };
  // uploads の削除（添付を移した後）で失敗させる
  app.store.db.exec("CREATE TRIGGER fail_delete BEFORE DELETE ON uploads BEGIN SELECT RAISE(ABORT, 'x'); END");
  t.mock.method(console, 'error', () => {});
  await assert.rejects(createCards(conn, input));
  assert.deepEqual(app.store.listCards(), []);
  assert.equal(app.store.db.prepare('SELECT COUNT(*) AS n FROM card_index').get().n, 0);
  assert.ok(fs.existsSync(path.join(dir, 'data', 'incoming', id)));
  app.store.db.exec('DROP TRIGGER fail_delete');
  const made = await createCards(conn, input);
  assert.equal(app.store.getCard(made.cards[0].card_id).attachments.length, 1);
});

test('索引がないカードは、起動時に索引を補う', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-repair-'));
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const options = { dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, lang: 'en', auth: 'off' };
  let app = await startApp(options);
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  app.store.updateProject({ project: 'game' });
  const { id } = app.store.createCard({ project: 'game', guidelines_rev: 1, asker: 'a', ...card('1') });
  app.store.db.exec('DELETE FROM card_index');
  await app.close();
  app = await startApp(options);
  assert.equal(app.store.getCard(id).title, '1');
});

test('callTool は、呼んだ後にセッションを終了する', async (t) => {
  const { conn } = await setup(t);
  const real = globalThis.fetch;
  const deleted = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const res = await real(input, init);
    if (init?.method === 'DELETE') deleted.push(res.status);
    return res;
  });
  await callTool(conn, 'get_settings');
  assert.deepEqual(deleted, [200]);
});
