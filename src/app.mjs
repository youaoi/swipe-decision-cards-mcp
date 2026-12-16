// 2つの待受口と定期処理をまとめて起動する
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMcpHttpServer } from './mcp.mjs';
import { createNotifier } from './notify.mjs';
import { createStore } from './store.mjs';
import { matchLanguage } from './web/i18n.js';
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

// 起動時の言語: 指定 → 端末の LANG → 英語。Web の設定で上書きできる
export function startLanguage(option, env = process.env) {
  if (!option) return matchLanguage(env.LC_ALL || env.LANG) ?? 'en';
  const code = matchLanguage(option);
  if (!code) throw new Error(`Unsupported language: ${option} (use ja, en, zh-CN or ko)`);
  return code;
}

export async function startApp(options) {
  const config = { ...defaults, ...options };
  if (!config.apiKeyFile || !fs.existsSync(config.apiKeyFile) || !fs.readFileSync(config.apiKeyFile, 'utf8').trim()) {
    throw new Error(`Not starting: the API key file is missing or empty: ${config.apiKeyFile ?? '(not set)'}`);
  }
  const webUrl = config.webUrl?.replace(/\/+$/, '');
  const lang = startLanguage(config.lang);
  const store = createStore({
    dataDir: config.dataDir, undoSeconds: config.undoSeconds, allowHighRiskSwipe: config.allowHighRiskSwipe, lang,
  });
  const notifier = createNotifier({ store, ntfyUrl: config.ntfyUrl, webUrl });
  const serverInfo = {
    notify_configured: Boolean(config.ntfyUrl),
    high_risk_swipe_available: Boolean(config.allowHighRiskSwipe),
    default_language: lang,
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
      console.error(`[swipe-decision-cards] cleanup failed: ${error.message}`);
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
