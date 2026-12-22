#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { renderANSI } from 'uqr';
import { defaults, startApp, startLanguage } from '../src/app.mjs';
import { createAuth } from '../src/auth.mjs';
import { runBackup, runRestore } from '../src/backup.mjs';
import { runDoctor } from '../src/doctor.mjs';
import { runUpgrade } from '../src/upgrade.mjs';
import { UserError } from '../src/errors.mjs';
import { openQr, registerUrl } from '../src/setup-qr.mjs';
import { createStore } from '../src/store.mjs';
import { translator } from '../src/web/i18n.js';
import { waitForCard } from '../src/wait.mjs';

const HELP = `Usage: swipe-decision-cards-mcp --api-key-file <path> [options]
       swipe-decision-cards-mcp auth code [--data-dir <path>] [--open]
           Show a code and a QR code to register the first device. --open also shows the QR code in the browser
       swipe-decision-cards-mcp auth reset [--data-dir <path>]   Remove every registered device and login
       swipe-decision-cards-mcp wait --card <id> [--timeout <minutes>] [--data-dir <path>]
           Wait until the card is answered, then print the result as JSON. Exit 0 resolved (answered, on hold, returned or closed), 2 time limit, 1 error
       swipe-decision-cards-mcp backup [--data-dir <path>] [--out <dir>]
           Copy the cards, attachments and settings to a new folder. The server can keep running
       swipe-decision-cards-mcp restore <backup-dir> [--data-dir <path>] [--yes] [--keep-sessions] [--force-damaged]
           Restore a backup. Stop the server first. The current data is moved aside, not deleted. Exit 2 without --yes
       swipe-decision-cards-mcp doctor [options of the server] [--send-test] [--check-latest]
           Check the settings and the running server without changing anything. Exit 0 ok or warnings only, 2 problems
       swipe-decision-cards-mcp upgrade --restart-cmd <cmd> [--update-cmd <cmd>] --api-key-file <path>
                                        [--out <dir>] [--expect-version <v>] [--health-timeout <seconds>]
           Back up, run the commands, then check that the server answers with the new version
           (CARDS_RESTART_CMD, CARDS_UPDATE_CMD). Exit 1 nothing changed, 2 update failed, 3 restart or check failed

  --api-key-file <path>    File with one API key per line (CARDS_API_KEY_FILE)
  --mcp-port <port>        MCP port, default ${defaults.mcpPort} (CARDS_MCP_PORT)
  --web-port <port>        Web UI port, default ${defaults.webPort} (CARDS_WEB_PORT)
  --data-dir <path>        Data directory (CARDS_DATA_DIR)
  --web-url <url>          URL of the web UI, for notification links (CARDS_WEB_URL)
  --public-mcp-url <url>   Public URL of the MCP endpoint (CARDS_PUBLIC_MCP_URL)
  --ntfy-url <url>         ntfy topic or Slack/Discord webhook URL; prefer the variable (CARDS_NTFY_URL)
  --lang <code>            en, ja, zh-CN or ko (CARDS_LANG)
  --auth <mode>            Passkey login for the web UI, default on (CARDS_AUTH)
                             on      log in once per device
                             strict  also ask for high-risk approvals and safety settings
                             off     Risky: anyone who can reach the web port can answer
  --allow-high-risk-swipe  Risky: allow approving high-risk cards by swiping (CARDS_ALLOW_HIGH_RISK_SWIPE=1)
  --slack-config <path>    Post cards to Slack and let listed users answer (CARDS_SLACK_CONFIG). Also needs
                           CARDS_SLACK_BOT_TOKEN and CARDS_SLACK_APP_TOKEN. See docs/slack.md
  --allow-high-risk-slack  Risky: allow approving high-risk cards from Slack, without a passkey
                           (CARDS_ALLOW_HIGH_RISK_SLACK=1)
  --wait-command           Return wait_command from create_card, a command the agent runs in the background to be
                           woken when the card is answered (CARDS_WAIT_COMMAND=1)
  -h, --help               Show this help

Both listeners bind to 127.0.0.1.`;

function exitWithUsage(message) {
  console.error(`${message}\n\n${HELP}`);
  process.exit(1);
}

let values;
let positionals;
try {
  ({ values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      auth: { type: 'string' },
      'mcp-port': { type: 'string' },
      'web-port': { type: 'string' },
      'data-dir': { type: 'string' },
      'api-key-file': { type: 'string' },
      'web-url': { type: 'string' },
      'public-mcp-url': { type: 'string' },
      'ntfy-url': { type: 'string' },
      // 安全性を下げる機能は、既定オフの起動オプションにする
      'allow-high-risk-swipe': { type: 'boolean' },
      'allow-high-risk-slack': { type: 'boolean' },
      'slack-config': { type: 'string' },
      'wait-command': { type: 'boolean' },
      card: { type: 'string' },
      out: { type: 'string' },
      yes: { type: 'boolean' },
      'keep-sessions': { type: 'boolean' },
      'force-damaged': { type: 'boolean' },
      'send-test': { type: 'boolean' },
      'check-latest': { type: 'boolean' },
      'restart-cmd': { type: 'string' },
      'update-cmd': { type: 'string' },
      'expect-version': { type: 'string' },
      'health-timeout': { type: 'string' },
      timeout: { type: 'string' },
      lang: { type: 'string' }, // ja / en / zh-CN / ko
      help: { type: 'boolean', short: 'h' },
      open: { type: 'boolean' },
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

// 端末の登録は、サーバーを動かしたまま、同じコンピューターから操作する
async function runAuth(command) {
  const dataDir = values['data-dir'] ?? env.CARDS_DATA_DIR ?? defaults.dataDir;
  // 場所を間違えて、空のデータを作らないようにする
  if (!fs.existsSync(path.join(dataDir, 'system.sqlite'))) exitWithUsage(`No data in ${dataDir}. Start the server first, or pass --data-dir`);
  const store = createStore({ dataDir, lang: startLanguage(values.lang ?? env.CARDS_LANG) });
  const auth = createAuth({ store });
  const t = translator(store.language());
  try {
    if (command === 'reset') {
      console.log(t('cli.reset', { count: auth.reset() }));
      return;
    }
    const { code } = auth.issueCode({ fromCli: true });
    console.log(t('cli.code', { code }));
    const url = registerUrl(values['web-url'] ?? env.CARDS_WEB_URL, code);
    if (!url) {
      console.log(t('cli.qrNeedsUrl'));
      return;
    }
    console.log(renderANSI(url, { border: 2 }));
    console.log(t('cli.qr'));
    if (values.open) console.log(t(await openQr(url, t('cli.qr')) ? 'cli.opened' : 'cli.openFailed'));
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    console.error(t(error.key, error.params));
    process.exitCode = 1;
  } finally {
    store.close();
  }
}

// カードの回答を待つ。サーバーは動かしたまま、同じコンピューターから、カードを変えずに読む（データの形が古ければ、開くときに更新される）
async function runWait() {
  const dataDir = values['data-dir'] ?? env.CARDS_DATA_DIR ?? defaults.dataDir;
  if (!values.card) exitWithUsage('wait needs --card <id>');
  const minutes = Number(values.timeout ?? 30);
  if (!Number.isFinite(minutes) || minutes <= 0) exitWithUsage('--timeout must be a number of minutes');
  if (!fs.existsSync(path.join(dataDir, 'system.sqlite'))) exitWithUsage(`No data in ${dataDir}. Pass --data-dir`);
  const store = createStore({ dataDir, lang: startLanguage(values.lang ?? env.CARDS_LANG) });
  try {
    const result = await waitForCard({ store, cardId: values.card, timeoutMs: minutes * 60_000 });
    console.log(JSON.stringify(result));
    process.exitCode = result.done ? 0 : 2;
  } catch (error) {
    console.error(error instanceof UserError ? translator(store.language())(error.key, error.params) : error.message);
    process.exitCode = 1;
  } finally {
    store.close();
  }
}

// コマンドごとの処理。args は名前の後ろに取る引数の数、options はそのコマンドだけで使える指定。
// ほかのコマンドの options は拒否する
const COMMANDS = {
  'auth code': { options: ['open'], run: () => runAuth('code') },
  'auth reset': { options: [], run: () => runAuth('reset') },
  wait: { options: ['card', 'timeout'], run: runWait },
  backup: { options: ['out'], run: () => runBackup(values) },
  restore: { options: ['yes', 'keep-sessions', 'force-damaged'], args: 1, run: ([dir]) => runRestore(values, dir) },
  doctor: { options: ['send-test', 'check-latest'], run: () => runDoctor(values) },
  upgrade: { options: ['out', 'restart-cmd', 'update-cmd', 'expect-version', 'health-timeout'], run: () => runUpgrade(values) },
};

const name = Object.keys(COMMANDS).find((key) => key.split(' ').every((word, i) => positionals[i] === word));
const command = COMMANDS[name];
const args = positionals.slice(name?.split(' ').length ?? 0);
if (name === 'restore' && !args.length) exitWithUsage('restore needs <backup-dir>');
if (positionals.length && (!command || args.length !== (command.args ?? 0))) exitWithUsage(`Unknown command: ${positionals.join(' ')}`);
for (const [owner, { options }] of Object.entries(COMMANDS)) {
  const wrong = options.find((option) => values[option] !== undefined && !command?.options.includes(option));
  if (wrong) exitWithUsage(`--${wrong} is only for ${Object.keys(COMMANDS).filter((key) => COMMANDS[key].options.includes(wrong)).join(' and ')}`);
}
if (command) {
  await command.run(args);
  process.exit();
}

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
  // 通知先の URL は秘密なので、引数より環境変数を推奨
  ntfyUrl: values['ntfy-url'] ?? env.CARDS_NTFY_URL,
  allowHighRiskSwipe: values['allow-high-risk-swipe'] ?? env.CARDS_ALLOW_HIGH_RISK_SWIPE === '1',
  // トークンは、プロセス一覧に出ないように、環境変数だけで受け取る
  slack: {
    botToken: env.CARDS_SLACK_BOT_TOKEN,
    appToken: env.CARDS_SLACK_APP_TOKEN,
    configPath: values['slack-config'] ?? env.CARDS_SLACK_CONFIG,
  },
  allowHighRiskSlack: values['allow-high-risk-slack'] ?? env.CARDS_ALLOW_HIGH_RISK_SLACK === '1',
  waitCommand: values['wait-command'] ?? env.CARDS_WAIT_COMMAND === '1',
  lang: values.lang ?? env.CARDS_LANG,
  auth: values.auth ?? env.CARDS_AUTH ?? defaults.auth,
});

const authMode = values.auth ?? env.CARDS_AUTH ?? defaults.auth;
const webAddress = (authMode !== 'off' && (values['web-url'] ?? env.CARDS_WEB_URL)) || `http://localhost:${app.webPort}/`;
console.error(`[swipe-decision-cards] MCP http://127.0.0.1:${app.mcpPort}/mcp  Web ${webAddress}  auth: ${authMode}`);

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    if (closing) return;
    closing = true;
    await app.close();
    process.exit(0);
  });
}
