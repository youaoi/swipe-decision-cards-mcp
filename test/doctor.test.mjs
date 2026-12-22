import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { cli, setup, snapshot } from './ops-helper.mjs';

test('doctor は、正常なら 0。秘密を出さず、何も書き換えない', async (t) => {
  const { dataDir, apiKeyFile, ports, seed } = await setup(t);
  await seed();
  const received = [];
  const hook = http.createServer((req, res) => { received.push(req.url); res.end('ok'); });
  await new Promise((r) => hook.listen(0, '127.0.0.1', r));
  t.after(() => hook.close());
  const env = { CARDS_NTFY_URL: `http://127.0.0.1:${hook.address().port}/private-topic` };
  const args = ['doctor', '--data-dir', dataDir, '--api-key-file', apiKeyFile, ...ports];
  const before = snapshot(dataDir);

  const result = await cli(args, env);
  assert.equal(result.status, 0, result.out);
  assert.doesNotMatch(result.out, /\[NG\]/);
  assert.match(result.out, /\[OK\] The server runs version/);
  assert.match(result.out, /No registered device/);
  assert.doesNotMatch(result.out, /private-topic|secret-test-key/);
  assert.equal(received.length, 0);
  assert.deepEqual(snapshot(dataDir), before);

  const sent = await cli([...args, '--send-test'], env);
  assert.match(sent.out, /\[OK\] Sent a test notification/);
  assert.deepEqual(received, ['/private-topic']);
});

test('doctor は、停止中・鍵なし・壊れたデータで 2', async (t) => {
  const { dir, dataDir, apiKeyFile, ports, stop, seed } = await setup(t);
  await seed();
  const noKey = await cli(['doctor', '--data-dir', dataDir, ...ports]);
  assert.equal(noKey.status, 2);
  assert.match(noKey.out, /\[NG\] The API key file/);

  const wrongKey = path.join(dir, 'wrong');
  fs.writeFileSync(wrongKey, 'another-key\n', { mode: 0o600 });
  const rejected = await cli(['doctor', '--data-dir', dataDir, '--api-key-file', wrongKey, ...ports]);
  assert.equal(rejected.status, 2);
  assert.match(rejected.out, /rejected the API key/);

  await stop();
  const stopped = await cli(['doctor', '--data-dir', dataDir, '--api-key-file', apiKeyFile, ...ports]);
  assert.equal(stopped.status, 2);
  assert.match(stopped.out, /\[NG\] MCP is not listening/);

  fs.writeFileSync(path.join(dataDir, 'projects', 'game.sqlite'), 'broken '.repeat(200));
  const broken = await cli(['doctor', '--data-dir', dataDir, '--api-key-file', apiKeyFile, ...ports]);
  assert.match(broken.out, /\[NG\] Damaged or unreadable database: projects\/game\.sqlite/);

  const missing = await cli(['doctor', '--data-dir', path.join(dir, 'nothing'), '--api-key-file', apiKeyFile, ...ports]);
  assert.equal(missing.status, 2);
  assert.ok(!fs.existsSync(path.join(dir, 'nothing')));
});

test('ほかのコマンドの指定は拒否する', async () => {
  const result = await cli(['doctor', '--yes']);
  assert.equal(result.status, 1);
  assert.match(result.out, /--yes is only for ask and restore/);
});

test('doctor は、回答の Webhook の設定と送信エラーを確かめ、URL と秘密を出さない', async (t) => {
  const { dataDir, apiKeyFile, ports, seed } = await setup(t);
  await seed();
  const db = new DatabaseSync(path.join(dataDir, 'system.sqlite'));
  db.exec(`INSERT INTO answer_events(id, card_id, rev, response_id, due_at, error, created_at) VALUES
    ('a','c',1,1,0,'HTTP 500',0), ('b','c',1,2,0,'skipped',0), ('d','c',1,3,0,NULL,0)`);
  db.close();
  const args = ['doctor', '--data-dir', dataDir, '--api-key-file', apiKeyFile, ...ports];
  const secret = `whsec_${Buffer.alloc(32, 1).toString('base64')}`;

  const good = await cli(args, { CARDS_ANSWER_WEBHOOK_URL: 'https://hook.example/private-path', CARDS_ANSWER_WEBHOOK_SECRET: secret });
  assert.match(good.out, /\[OK\] The answer webhook settings are valid/);
  assert.match(good.out, /\[WARN\] Answer webhook send errors: 1/);
  const bad = await cli(args, { CARDS_ANSWER_WEBHOOK_URL: 'https://hook.example/private-path' });
  assert.equal(bad.status, 2);
  assert.match(bad.out, /\[NG\] The answer webhook settings are not valid/);
  for (const result of [good, bad]) assert.ok(!result.out.includes('private-path') && !result.out.includes(secret));
});
