// backup / restore / doctor / upgrade のテストで使う一時サーバーと CLI
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startApp } from '../src/app.mjs';

const CLI = fileURLToPath(new URL('../bin/cli.mjs', import.meta.url));

// サーバーはテストのプロセスで動くので、CLI は非同期で起動する（spawnSync だと応答できない）
export function cli(args, env = {}) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CARDS_')));
  const child = spawn(process.execPath, [CLI, ...args, '--lang', 'en'], { env: { ...clean, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  return new Promise((resolve) => child.on('close', (status) => resolve({ status, out })));
}

export async function setup(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-ops-'));
  const dataDir = path.join(dir, 'data');
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'secret-test-key\n', { mode: 0o600 });
  const app = await startApp({ dataDir, apiKeyFile, mcpPort: 0, webPort: 0, undoSeconds: 0, lang: 'en', ...options });
  let running = true;
  const stop = async () => {
    if (!running) return;
    running = false;
    await app.close();
  };
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const ports = ['--mcp-port', String(app.mcpPort), '--web-port', String(app.webPort)];

  // カード1枚と添付1件を MCP から作る
  async function seed() {
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${app.mcpPort}/mcp`), {
      requestInit: { headers: { authorization: 'Bearer secret-test-key' } },
    }));
    const call = async (name, args) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
    app.store.updateProject({ project: 'game', name: 'Game' });
    const upload = await call('create_upload', { project: 'game', filename: 'a.txt' });
    await fetch(upload.upload_url, { method: 'PUT', body: 'attachment body' });
    const { card_id: id } = await call('create_card', {
      project: 'game', guidelines_rev: 1, asker: 'a', title: 'T', question: 'Build it?', yes_label: 'Build', no_label: 'Skip',
      yes_reason: 'ok', attachments: [{ upload_id: upload.upload_id }],
    });
    await client.close();
    return id;
  }
  return { app, dir, dataDir, apiKeyFile, ports, stop, seed };
}

export const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// data-dir の中身（パスと内容のハッシュ）。SQLite の補助ファイルは、読むだけでも作られるので除く
export function snapshot(dir) {
  return fs.readdirSync(dir, { recursive: true }).map(String).sort()
    .filter((rel) => !/-(wal|shm)$/.test(rel) && !rel.startsWith('.restore-lock') && fs.statSync(path.join(dir, rel)).isFile())
    .map((rel) => `${rel} ${sha256(path.join(dir, rel))}`);
}
