#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { renderANSI } from 'uqr';
import { defaults, startApp, startLanguage } from '../src/app.mjs';
import { GATE_EXIT, runAsk, runGate } from '../src/ask.mjs';
import { createAuth } from '../src/auth.mjs';
import { runBackup, runRestore, ownedByOther } from '../src/backup.mjs';
import { runDoctor } from '../src/doctor.mjs';
import { runUpgrade } from '../src/upgrade.mjs';
import { connect, createCards, waitRemote } from '../src/client.mjs';
import { UserError } from '../src/errors.mjs';
import { openQr, registerUrl } from '../src/setup-qr.mjs';
import { createStore, markIdleInData } from '../src/store.mjs';
import { translator } from '../src/web/i18n.js';
import { createCheck, singleResult, waitFor, waitForCard, waitQuery } from '../src/wait.mjs';

const HELP = `Usage: swipe-decision-cards-mcp --api-key-file <path> [options]
       swipe-decision-cards-mcp auth code [--data-dir <path>] [--open]
           Show a code and a QR code to register the first device. --open also shows the QR code in the browser
       swipe-decision-cards-mcp auth reset [--data-dir <path>]   Remove every registered device and login
       swipe-decision-cards-mcp wait --card <id> [--card <id> ...] [--mode all|any] [--timeout <minutes>] [--idle]
           Wait until the cards (up to 20) are answered, then print the result as JSON. --mode all (default) waits
           for every card, any for the first one. Exit 0 resolved (answered, on hold, returned or closed;
           this is not an approval, read the verdict), 2 time limit (default 30 minutes), 1 error
           --idle says that you have nothing else to do: if "notify when the AI is idle" is on in the settings,
           the pending notifications of these cards are sent within about a minute
       swipe-decision-cards-mcp wait --project <name> [--since <cursor>] [--timeout <minutes>]
           Wait for the next answer in the project (closing an unanswered card does not count). Only answers after
           the start are returned (with --url, after the first successful connection; failing that is an error); pass the cursor of the previous result to --since to get the ones in between.
           To wait for cards you made, use --card
       swipe-decision-cards-mcp create [--file <cards.json>] [--wait [--mode all|any] [--timeout <minutes>]]
           Create cards through the running server, from a file or standard input. The JSON is the input of the
           create_cards tool (guidelines_rev may be omitted). With --wait, the created cards are printed to
           standard error and the result of the wait to standard output
    wait and create connect with:
      --url <url>             Server (CARDS_URL), https or http on this computer. create defaults to
                              http://127.0.0.1:${defaults.mcpPort}. wait reads the data directory unless --url or CARDS_URL is set
      --api-key-file <path>   API key file (CARDS_API_KEY_FILE)
      --data-dir <path>       wait only: read this data directory (CARDS_DATA_DIR)
       swipe-decision-cards-mcp ask --project <name> --title <text> --question <text> --yes <label> --no <label>
                                    [--yes-reason <text>] [--supplement <text>]
                                    [--option <value=label> ... --predicted <value> ... [--multi]]
                                    [--risk high] [--urgency urgent|normal|low] [--tag <tag>] [--asker <name>]
                                    [--timeout <minutes>]
           Create a card and wait for the answer, printed as one line of JSON. Exit 0 approved without conditions,
           3 rejected, 4 approved with conditions, 5 on hold or returned, 6 closed or changed, 2 time limit
           (default 30 minutes; the card stays), 1 error. ask must be the first argument
       swipe-decision-cards-mcp gate --project <name> [--title <text>] [--supplement <text>]
                                     [--urgency urgent|normal] [--timeout <minutes>] -- <command> [args...]
           Run the command only after the user approves it on a high-risk card. It runs without a shell. The exit
           code is that of the command; 124 time limit, 125 not approved or gate error, 126 cannot run,
           127 not found. Not a sandbox: it cannot stop an agent that runs the command without gate
    ask and gate also connect with --url and --api-key-file. gate must be the first argument too.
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
  --auth <mode>            Login for the web UI (passkey or Slack), default on (CARDS_AUTH)
                             on      log in once per device
                             strict  also ask for high-risk approvals and safety settings
                                     (high-risk cards cannot be approved from Slack)
                             off     Risky: anyone who can reach the web port can answer
                             slack   log in with Slack, with the roles of the Slack config. Also needs an https
                                     --web-url, CARDS_SLACK_CLIENT_ID and CARDS_SLACK_CLIENT_SECRET
  --allow-high-risk-swipe  Risky: allow approving high-risk cards by swiping (CARDS_ALLOW_HIGH_RISK_SWIPE=1)
  --slack-config <path>    Post cards to Slack and let listed users answer (CARDS_SLACK_CONFIG). Also needs
                           CARDS_SLACK_BOT_TOKEN and CARDS_SLACK_APP_TOKEN. See docs/slack.md
  --allow-embeds           Show Figma and Canva designs inside cards (CARDS_ALLOW_EMBEDS=1).
                           The web screen then loads pages from figma.com and canva.com.
  --t3-cli <path>          Path of the t3 command of T3 Code (CARDS_T3_CLI). Adds a button that tells the agent's
                           thread which answers it has not read. The server runs this command when
                           you press it, and when an agent saves a card with a thread id.
  --allow-high-risk-slack  Risky: put Approve and Reject buttons on high-risk cards in Slack
                           (CARDS_ALLOW_HIGH_RISK_SLACK=1). Without it they can still be approved in the
                           Slack form, without a passkey (not with --auth strict)
  --minatto-url <url>      Show cards in MiNATTO and let listed people answer (CARDS_MINATTO_URL). Also needs
                           CARDS_MINATTO_TOKEN and --minatto-config. See docs/minatto.md
  --minatto-config <path>  Projects, channels and approvers for MiNATTO (CARDS_MINATTO_CONFIG)
  --answer-webhook-url <url>
                           POST a signed event when an answer is final, https or http on this computer; prefer the
                           variable (CARDS_ANSWER_WEBHOOK_URL). Also needs CARDS_ANSWER_WEBHOOK_SECRET
                           (whsec_ and the base64 of 24 to 64 bytes)
  --wait-command           Return wait_command from create_card, a command the agent runs in the background to be
                           woken when the card is answered (CARDS_WAIT_COMMAND=1)
  --wait-command-format <path|npx|name>
                           Form of wait_command, default path (CARDS_WAIT_COMMAND_FORMAT). Implies --wait-command.
                           npx and name contain no local path: set CARDS_DATA_DIR, or CARDS_URL and
                           CARDS_API_KEY_FILE, for the agent
  --undo-seconds <0-60>    Time to undo an answer on the web screen, default ${defaults.undoSeconds} (CARDS_UNDO_SECONDS). Risky when
                           shorter: a wrong swipe reaches the agent sooner, and with 0 it cannot be undone at all
  --answer-image-edge <256-4096>
                           Long side in pixels that images attached to answers are scaled to on the web screen,
                           default ${defaults.answerImageEdge} (CARDS_ANSWER_IMAGE_EDGE). Some AIs refuse images over 2000
  -h, --help               Show this help

Both listeners bind to 127.0.0.1.`;

const argv = process.argv.slice(2);
// gate は、実行しないときは必ず 0 以外で終わる。使い方の誤りも 125 にする
const gating = argv[0] === 'gate';

function exitWithUsage(message) {
  console.error(`${message}\n\n${HELP}`);
  process.exit(gating ? GATE_EXIT.notRun : 1);
}

let values;
let positionals;
let tokens;
try {
  ({ values, positionals, tokens } = parseArgs({
    allowPositionals: true,
    tokens: true,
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
      'allow-embeds': { type: 'boolean' },
      't3-cli': { type: 'string' },
      'slack-config': { type: 'string' },
      'minatto-url': { type: 'string' },
      'minatto-config': { type: 'string' },
      'wait-command': { type: 'boolean' },
      out: { type: 'string' },
      // ask では Yes のラベル、restore では確認
      yes: { type: argv[0] === 'ask' ? 'string' : 'boolean' },
      no: { type: 'string' },
      title: { type: 'string' },
      question: { type: 'string' },
      supplement: { type: 'string' },
      'yes-reason': { type: 'string' },
      option: { type: 'string', multiple: true },
      predicted: { type: 'string', multiple: true },
      multi: { type: 'boolean' },
      risk: { type: 'string' },
      urgency: { type: 'string' },
      tag: { type: 'string' },
      asker: { type: 'string' },
      'answer-webhook-url': { type: 'string' },
      'keep-sessions': { type: 'boolean' },
      'force-damaged': { type: 'boolean' },
      'send-test': { type: 'boolean' },
      'check-latest': { type: 'boolean' },
      'restart-cmd': { type: 'string' },
      'update-cmd': { type: 'string' },
      'expect-version': { type: 'string' },
      'health-timeout': { type: 'string' },
      'wait-command-format': { type: 'string' },
      'undo-seconds': { type: 'string' },
      'answer-image-edge': { type: 'string' },
      card: { type: 'string', multiple: true },
      idle: { type: 'boolean' },
      mode: { type: 'string' },
      project: { type: 'string' },
      since: { type: 'string' },
      url: { type: 'string' },
      file: { type: 'string' },
      wait: { type: 'boolean' },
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
  // gate を実行するつもりの指定は、ヘルプを出しても 0 にしない
  process.exit(gating ? GATE_EXIT.notRun : positionals[0] === 'gate' ? 1 : 0);
}

// gate で実行するコマンドは、-- より後ろをそのまま使う
let gateCommand;
const terminator = tokens.find((token) => token.kind === 'option-terminator');
if (positionals[0] === 'gate' && terminator) {
  gateCommand = argv.slice(terminator.index + 1);
  positionals = tokens.filter((token) => token.kind === 'positional' && token.index < terminator.index).map((token) => token.value);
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

function waitMinutes() {
  const minutes = Number(values.timeout ?? 30);
  if (!Number.isFinite(minutes) || minutes <= 0) exitWithUsage('--timeout must be a number of minutes');
  return minutes;
}

const serverConnection = (url) => connect({ url, apiKeyFile: values['api-key-file'] ?? env.CARDS_API_KEY_FILE });

// サーバーを呼ぶ先。--url がなければ、--mcp-port で動かしているこのコンピューターのサーバー
function serverUrl() {
  const url = values.url ?? (env.CARDS_URL || undefined);
  if (url) return url;
  const custom = values['mcp-port'] ?? env.CARDS_MCP_PORT;
  return custom ? `http://127.0.0.1:${custom}` : undefined;
}

// 1枚だけのときは、そのカードの結果だけを出す。終了コードは 0 回答待ちでなくなった、2 時間切れ
function printWait(query, result) {
  const { pending_cards: _, ...rest } = result;
  console.log(JSON.stringify(query.cardIds?.length === 1 ? singleResult(result) : rest));
  process.exitCode = result.done ? 0 : 2;
}

const translate = (lang, error) => (error instanceof UserError ? translator(lang)(error.key, error.params) : error.message);

// 回答を待つ。サーバーは動かしたまま。--url がなければ、同じコンピューターから、データを読み取り専用で開く
async function runWait() {
  if (!values.card && !values.project) exitWithUsage('wait needs --card <id> or --project <name>');
  if (values.card && values.project) exitWithUsage('--card and --project cannot be used together');
  if (values.since !== undefined && !values.project) exitWithUsage('--since is only for --project');
  if (values.mode !== undefined && !values.card) exitWithUsage('--mode is only for --card');
  if (values.idle && !values.card) exitWithUsage('--idle is only for --card');
  const timeoutMs = waitMinutes() * 60_000;
  const lang = startLanguage(values.lang ?? env.CARDS_LANG);
  let store;
  try {
    const query = waitQuery({ cardIds: values.card, mode: values.mode, project: values.project, since: values.since, idle: values.idle });
    // 明示した指定を、環境変数より優先する
    const url = values.url ?? (values['data-dir'] === undefined ? env.CARDS_URL || undefined : undefined);
    if (url) {
      printWait(query, await waitRemote(serverConnection(url), query, { timeoutMs }));
      return;
    }
    const dataDir = values['data-dir'] ?? env.CARDS_DATA_DIR ?? defaults.dataDir;
    if (!fs.existsSync(path.join(dataDir, 'system.sqlite'))) exitWithUsage(`No data in ${dataDir}. Pass --data-dir or --url`);
    store = createStore({ dataDir, lang, readOnly: true });
    if (query.idle) {
      for (const id of query.cardIds) store.getCard(id);
      // 知らせられなくても、待つことはできる。設定がオフなら、書き込み用には開かない
      try {
        if (store.getSettings().notify_idle) {
          // 別のユーザーが作業用のファイルを作ると、サーバーが開けなくなる
          if (ownedByOther(dataDir)) console.error('--idle was ignored: the data belongs to another user');
          else markIdleInData(dataDir, query.cardIds);
        }
      } catch (error) {
        console.error(`--idle was ignored: ${error.message}`);
      }
    }
    if (query.cardIds?.length === 1) {
      const result = await waitForCard({ store, cardId: query.cardIds[0], timeoutMs });
      console.log(JSON.stringify(result));
      process.exitCode = result.done ? 0 : 2;
      return;
    }
    if (query.project !== undefined) query.since ??= Date.now();
    printWait(query, await waitFor({ check: createCheck(store, query), timeoutMs }));
  } catch (error) {
    console.error(translate(store?.language() ?? lang, error));
    if (error.cursor !== undefined) console.error(`cursor: ${error.cursor}`);
    process.exitCode = 1;
  } finally {
    store?.close();
  }
}

// カードをまとめて作る。通知と Slack への投稿が行われるように、必ずサーバー経由にする
async function runCreate() {
  if (!values.wait && (values.mode !== undefined || values.timeout !== undefined)) exitWithUsage('--mode and --timeout need --wait');
  // 作った後で指定の誤りに気づかないように、先に確かめる
  if (values.mode !== undefined && !['all', 'any'].includes(values.mode)) exitWithUsage('--mode must be all or any');
  const timeoutMs = values.wait ? waitMinutes() * 60_000 : 0;
  try {
    const conn = serverConnection(serverUrl());
    const input = JSON.parse(fs.readFileSync(values.file ?? 0, 'utf8'));
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('The input must be a JSON object');
    const created = await createCards(conn, input);
    const output = JSON.stringify(created);
    if (!values.wait) {
      console.log(output);
      return;
    }
    // 待ちを途中で止めても id が残るように、先に出す
    console.error(output);
    const query = { cardIds: created.cards.map((card) => card.card_id), mode: values.mode ?? 'all' };
    printWait(query, await waitRemote(conn, query, { timeoutMs }));
  } catch (error) {
    console.error(error.cause?.message ? `${error.message}: ${error.cause.message}` : error.message);
    process.exitCode = 1;
  }
}

const apiOptions = () => ({
  url: serverUrl(),
  apiKeyFile: values['api-key-file'] ?? env.CARDS_API_KEY_FILE,
  timeoutMs: waitMinutes() * 60_000,
});

async function ask() {
  if (argv[0] !== 'ask') exitWithUsage('ask must be the first argument');
  const missing = ['project', 'title', 'question', 'yes', 'no'].find((key) => !values[key]);
  if (missing) exitWithUsage(`ask needs --${missing}`);
  if (!values.option && (values.predicted || values.multi)) exitWithUsage('--predicted and --multi need --option');
  await runAsk(values, apiOptions());
}

async function gate() {
  if (argv[0] !== 'gate') exitWithUsage('gate must be the first argument');
  if (!values.project) exitWithUsage('gate needs --project <name>');
  if (!gateCommand?.length) exitWithUsage('gate needs -- <command>');
  if (values.urgency !== undefined && !['urgent', 'normal'].includes(values.urgency)) exitWithUsage('--urgency must be urgent or normal');
  await runGate(values, gateCommand, apiOptions());
}

// コマンドごとの処理。args は名前の後ろに取る引数の数、options はそのコマンドだけで使える指定。
// ほかのコマンドの options は拒否する
const COMMANDS = {
  'auth code': { options: ['open'], run: () => runAuth('code') },
  'auth reset': { options: [], run: () => runAuth('reset') },
  wait: { options: ['card', 'idle', 'mode', 'project', 'since', 'timeout', 'url'], run: runWait },
  create: { options: ['file', 'wait', 'mode', 'timeout', 'url'], run: runCreate },
  ask: {
    options: ['project', 'title', 'question', 'yes', 'no', 'yes-reason', 'supplement', 'option', 'predicted', 'multi',
      'risk', 'urgency', 'tag', 'asker', 'timeout', 'url'],
    run: ask,
  },
  gate: { options: ['project', 'title', 'supplement', 'urgency', 'timeout', 'url'], run: gate },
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
// process.exit() は、パイプに書いている途中の出力を切るので、書き終えてから終了する
const flushed = (stream) => new Promise((resolve) => {
  stream.once('error', resolve);
  stream.write('', resolve);
});

if (command) {
  await command.run(args);
  await Promise.all([process.stdout, process.stderr].map(flushed));
  process.exit();
}

function port(name, value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 65535) exitWithUsage(`${name} must be a port number from 1 to 65535`);
  return number;
}

const dataDir = values['data-dir'] ?? env.CARDS_DATA_DIR ?? defaults.dataDir;
const waitCommandFormat = values['wait-command-format'] ?? env.CARDS_WAIT_COMMAND_FORMAT;
const undo = values['undo-seconds'] ?? env.CARDS_UNDO_SECONDS;
if (undo !== undefined && !(/^\d+$/.test(undo) && Number(undo) <= 60)) exitWithUsage('--undo-seconds must be an integer from 0 to 60');
const imageEdge = values['answer-image-edge'] ?? env.CARDS_ANSWER_IMAGE_EDGE;
if (imageEdge !== undefined && !(/^\d+$/.test(imageEdge) && Number(imageEdge) >= 256 && Number(imageEdge) <= 4096)) {
  exitWithUsage('--answer-image-edge must be an integer from 256 to 4096');
}

const app = await startApp({
  mcpPort: port('--mcp-port / CARDS_MCP_PORT', values['mcp-port'] ?? env.CARDS_MCP_PORT ?? defaults.mcpPort),
  webPort: port('--web-port / CARDS_WEB_PORT', values['web-port'] ?? env.CARDS_WEB_PORT ?? defaults.webPort),
  dataDir,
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
  minatto: {
    url: values['minatto-url'] ?? env.CARDS_MINATTO_URL,
    token: env.CARDS_MINATTO_TOKEN,
    configPath: values['minatto-config'] ?? env.CARDS_MINATTO_CONFIG,
  },
  allowEmbeds: values['allow-embeds'] ?? env.CARDS_ALLOW_EMBEDS === '1',
  t3Cli: values['t3-cli'] ?? env.CARDS_T3_CLI,
  // 秘密は、プロセス一覧に出ないように、環境変数だけで受け取る
  answerWebhook: {
    url: values['answer-webhook-url'] ?? env.CARDS_ANSWER_WEBHOOK_URL,
    secret: env.CARDS_ANSWER_WEBHOOK_SECRET,
  },
  waitCommand: values['wait-command'] ?? env.CARDS_WAIT_COMMAND === '1',
  waitCommandFormat,
  ...(undo === undefined ? {} : { undoSeconds: Number(undo) }),
  ...(imageEdge === undefined ? {} : { answerImageEdge: Number(imageEdge) }),
  lang: values.lang ?? env.CARDS_LANG,
  auth: values.auth ?? env.CARDS_AUTH ?? defaults.auth,
  slackLogin: { clientId: env.CARDS_SLACK_CLIENT_ID, clientSecret: env.CARDS_SLACK_CLIENT_SECRET },
});

const authMode = values.auth ?? env.CARDS_AUTH ?? defaults.auth;
const webAddress = (authMode !== 'off' && (values['web-url'] ?? env.CARDS_WEB_URL)) || `http://localhost:${app.webPort}/`;
console.error(`[swipe-decision-cards] MCP http://127.0.0.1:${app.mcpPort}/mcp  Web ${webAddress}  auth: ${authMode}`);

if (['npx', 'name'].includes(waitCommandFormat) && path.resolve(dataDir) !== defaults.dataDir) {
  console.error(`[swipe-decision-cards] wait_command has no data directory: set CARDS_DATA_DIR=${path.resolve(dataDir)} (or CARDS_URL and CARDS_API_KEY_FILE) for the agent`);
}

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    if (closing) return;
    closing = true;
    await app.close();
    process.exit(0);
  });
}
