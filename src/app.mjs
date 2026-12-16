// 2つの待受口と定期処理をまとめて起動する
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMcpHttpServer } from './mcp.mjs';
import { createNotifier } from './notify.mjs';
import { createStore } from './store.mjs';
import { createWebHttpServer } from './web.mjs';

const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const defaults = {
  mcpPort: 8792,
  webPort: 8793,
  dataDir: path.join(os.homedir(), '.local', 'share', 'swipe-decision-cards'),
  undoSeconds: 5,
};

const listen = (server, port) =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server.address().port));
  });

export async function startApp(options) {
  const config = { ...defaults, ...options };
  if (!config.apiKeyFile || !fs.existsSync(config.apiKeyFile) || !fs.readFileSync(config.apiKeyFile, 'utf8').trim()) {
    throw new Error(`API キーのファイルがないか空のため起動しません: ${config.apiKeyFile ?? '(未指定)'}`);
  }
  const webUrl = config.webUrl?.replace(/\/+$/, '');
  const store = createStore({
    dataDir: config.dataDir, undoSeconds: config.undoSeconds, allowHighRiskSwipe: config.allowHighRiskSwipe,
  });
  const notifier = createNotifier({ store, ntfyUrl: config.ntfyUrl, webUrl });
  const serverInfo = {
    notify_configured: Boolean(config.ntfyUrl),
    high_risk_swipe_available: Boolean(config.allowHighRiskSwipe),
  };
  const mcp = createMcpHttpServer({
    store, notifier, serverInfo, apiKeyFile: config.apiKeyFile, webUrl,
    publicMcpUrl: config.publicMcpUrl?.replace(/\/+$/, ''), version,
  });
  const web = createWebHttpServer({ store, notifier, webUrl, serverInfo });
  const mcpPort = await listen(mcp, config.mcpPort);
  const webPort = await listen(web, config.webPort);

  const timer = setInterval(() => {
    try {
      store.sweepUploads();
    } catch (error) {
      console.error(`[swipe-decision-cards] 後片付けに失敗: ${error.message}`);
    }
    void notifier.flush();
  }, 60_000);
  timer.unref();

  return {
    store,
    mcpPort,
    webPort,
    async close() {
      clearInterval(timer);
      for (const server of [mcp, web]) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
      store.close();
    },
  };
}
