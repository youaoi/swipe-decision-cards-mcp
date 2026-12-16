#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { defaults, startApp } from '../src/app.mjs';

const HELP = `Usage: swipe-decision-cards-mcp --api-key-file <path> [options]

  --api-key-file <path>    File with one API key per line (CARDS_API_KEY_FILE)
  --mcp-port <port>        MCP port, default ${defaults.mcpPort} (CARDS_MCP_PORT)
  --web-port <port>        Web UI port, default ${defaults.webPort} (CARDS_WEB_PORT)
  --data-dir <path>        Data directory (CARDS_DATA_DIR)
  --web-url <url>          URL of the web UI, for notification links (CARDS_WEB_URL)
  --public-mcp-url <url>   Public URL of the MCP endpoint (CARDS_PUBLIC_MCP_URL)
  --ntfy-url <url>         ntfy topic URL; prefer the variable (CARDS_NTFY_URL)
  --lang <code>            en, ja, zh-CN or ko (CARDS_LANG)
  --allow-high-risk-swipe  Risky: allow approving high-risk cards by swiping (CARDS_ALLOW_HIGH_RISK_SWIPE=1)
  -h, --help               Show this help

Both listeners bind to 127.0.0.1.`;

function exitWithUsage(message) {
  console.error(`${message}\n\n${HELP}`);
  process.exit(1);
}

let values;
try {
  ({ values } = parseArgs({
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
      help: { type: 'boolean', short: 'h' },
    },
  }));
} catch (error) {
  exitWithUsage(error.message);
}

if (values.help) {
  console.log(HELP);
  process.exit(0);
}

const env = process.env;

function port(name, value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 65535) exitWithUsage(`${name} must be a port number from 1 to 65535`);
  return number;
}

const app = await startApp({
  mcpPort: port('--mcp-port / CARDS_MCP_PORT', values['mcp-port'] ?? env.CARDS_MCP_PORT ?? defaults.mcpPort),
  webPort: port('--web-port / CARDS_WEB_PORT', values['web-port'] ?? env.CARDS_WEB_PORT ?? defaults.webPort),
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
