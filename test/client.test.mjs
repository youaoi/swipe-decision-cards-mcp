import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startApp } from '../src/app.mjs';
import { callTool, connect } from '../src/client.mjs';

test('CLI からの接続は、https かこのコンピューター宛てだけを受け、ツールを呼べる', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-client-'));
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const app = await startApp({ dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, lang: 'en', auth: 'off' });
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  for (const url of ['http://cards.example', 'https://user:pass@cards.example', 'https://cards.example/?x=1']) {
    assert.throws(() => connect({ url, apiKeyFile }), /--url/);
  }
  assert.throws(() => connect({ apiKeyFile: undefined }), /api-key-file/);

  const conn = connect({ url: `http://127.0.0.1:${app.mcpPort}/mcp`, apiKeyFile });
  assert.equal((await callTool(conn, 'update_project', { project: 'game', name: 'Game' })).project.slug, 'game');
  await assert.rejects(callTool(conn, 'get_card', { card_id: 'c_none' }));
});

test('期限の直前の1回の失敗は、エラーではなく時間切れにする', async (t) => {
  const { waitRemote: wait } = await import('../src/client.mjs');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    return calls === 1
      ? new Response(JSON.stringify({ done: false, cards: [] }))
      : new Response('{}', { status: 502 });
  });
  const result = await wait({ base: 'http://127.0.0.1:1', key: 'k' }, { cardIds: ['c_x'] }, { timeoutMs: 1100, retryMs: 100 });
  assert.equal(result.done, false);
  assert.ok(calls >= 2);
});
