#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { defaults, startApp } from '../src/app.mjs';

const { values } = parseArgs({
  options: {
    'mcp-port': { type: 'string' },
    'web-port': { type: 'string' },
    'data-dir': { type: 'string' },
    'api-key-file': { type: 'string' },
    'web-url': { type: 'string' },
    'public-mcp-url': { type: 'string' },
    'ntfy-url': { type: 'string' },
    // 安全性を下げる機能は、既定オフの起動オプションにする
    'allow-high-risk-swipe': { type: 'boolean' },
    lang: { type: 'string' }, // ja / en / zh-CN / ko
  },
});

const env = process.env;
const app = await startApp({
  mcpPort: Number(values['mcp-port'] ?? env.CARDS_MCP_PORT ?? defaults.mcpPort),
  webPort: Number(values['web-port'] ?? env.CARDS_WEB_PORT ?? defaults.webPort),
  dataDir: values['data-dir'] ?? env.CARDS_DATA_DIR ?? defaults.dataDir,
  apiKeyFile: values['api-key-file'] ?? env.CARDS_API_KEY_FILE,
  webUrl: values['web-url'] ?? env.CARDS_WEB_URL,
  publicMcpUrl: values['public-mcp-url'] ?? env.CARDS_PUBLIC_MCP_URL,
  // ntfy のトピックは秘密なので、引数より環境変数を推奨
  ntfyUrl: values['ntfy-url'] ?? env.CARDS_NTFY_URL,
  allowHighRiskSwipe: values['allow-high-risk-swipe'] ?? env.CARDS_ALLOW_HIGH_RISK_SWIPE === '1',
  lang: values.lang ?? env.CARDS_LANG,
});

console.error(`[swipe-decision-cards] MCP http://127.0.0.1:${app.mcpPort}/mcp  Web http://127.0.0.1:${app.webPort}/`);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await app.close();
    process.exit(0);
  });
}
