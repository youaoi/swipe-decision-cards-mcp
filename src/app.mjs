// 2つの待受口と定期処理をまとめて起動する
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { AUTH_MODES, createAuth } from './auth.mjs';
import { createChanges } from './changes.mjs';
import { createMcpHttpServer, readKeys } from './mcp.mjs';
import { createMinatto, readMinattoConfig } from './minatto.mjs';
import { createNotifier } from './notify.mjs';
import { createNudger, createThreadCheck } from './nudge.mjs';
import { createPush } from './push.mjs';
import { interruptedRestore } from './restore-marker.mjs';
import { createSlackAuth } from './slack-auth.mjs';
import { createSlack, readSlackConfig } from './slack.mjs';
import { createStore } from './store.mjs';
import { checkWebhook, createAnswerWebhook } from './webhook.mjs';
import { WAIT_COMMAND_FORMATS, waitCommandFor } from './wait.mjs';
import { matchLanguage } from './web/i18n.js';
import { createWebHttpServer } from './web.mjs';

const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const defaults = {
  mcpPort: 8792,
  webPort: 8793,
  dataDir: path.join(os.homedir(), '.local', 'share', 'swipe-decision-cards'),
  undoSeconds: 5,
  answerImageEdge: 1024,
  auth: 'on',
};

const listen = (server, port, address = '127.0.0.1') =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, address, () => resolve(server.address().port));
  });

// ブラウザは localhost を ::1 から試すので、回答画面は ::1 でも受ける（空けておくと、別のプログラムが間に入れる）。
// 受けた接続は同じ HTTP サーバーに渡す。IPv6 がない環境では何もしない
async function listenLoopback6(server, port) {
  const extra = net.createServer({ allowHalfOpen: true, noDelay: true }, (socket) => server.emit('connection', socket));
  try {
    await listen(extra, port, '::1');
    return extra;
  } catch (error) {
    if (['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(error.code)) return null;
    if (error.code !== 'EADDRINUSE') throw error;
    throw new Error(`Not starting: another program is using [::1]:${port} and would receive requests to localhost`);
  }
}

// 起動時の言語: 指定 → 端末の LANG → 英語。Web の設定で上書きできる
export function startLanguage(option, env = process.env) {
  if (!option) return matchLanguage(env.LC_ALL || env.LANG) ?? 'en';
  const code = matchLanguage(option);
  if (!code) throw new Error(`Unsupported language: ${option} (use ja, en, zh-CN or ko)`);
  return code;
}

// 不正な URL は送信時のエラー文に全文が載るので、起動時に断る。トピックは秘密なので値は出さない
export function checkNtfyUrl(value) {
  if (!value) return;
  const url = URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Not starting: the ntfy URL must be an http(s) URL without a user name or password');
  }
}

// パスキーは、https のホスト名か localhost でしか使えない
export function checkAuth(mode, webUrl) {
  if (!AUTH_MODES.includes(mode)) throw new Error(`Unsupported auth mode: ${mode} (use ${AUTH_MODES.join(', ')})`);
  // Slack からの戻り先は、https でなければ登録できない
  if (mode === 'slack') {
    if (URL.parse(webUrl ?? '')?.protocol !== 'https:') throw new Error('Not starting: --auth slack needs an https --web-url');
    return;
  }
  if (mode === 'off' || !webUrl) return;
  const url = URL.parse(webUrl);
  const host = url?.hostname ?? '';
  const isIp = /^[\d.]+$/.test(host) || host.startsWith('[');
  if (host !== 'localhost' && (url?.protocol !== 'https:' || isIp)) {
    throw new Error('Not starting: passkeys need the web URL to be https with a host name, or http://localhost (or set --auth off)');
  }
}

const hasKey = (file) => {
  try {
    return readKeys(file).length > 0;
  } catch {
    return false;
  }
};

export async function startApp(options) {
  const config = { ...defaults, ...options };
  if (!config.apiKeyFile || !hasKey(config.apiKeyFile)) {
    throw new Error(`Not starting: the API key file is missing or empty: ${config.apiKeyFile ?? '(not set)'}`);
  }
  const restore = interruptedRestore(config.dataDir);
  if (restore) {
    throw new Error(`Not starting: a restore was interrupted. The previous data is in ${restore.before}. Put it back by hand (README "restore"), then delete ${restore.marker}`);
  }
  checkNtfyUrl(config.ntfyUrl);
  const webUrl = config.webUrl?.replace(/\/+$/, '');
  checkAuth(config.auth, webUrl);
  if (!Number.isInteger(config.undoSeconds) || config.undoSeconds < 0 || config.undoSeconds > 60) {
    throw new Error('Not starting: undo seconds must be an integer from 0 to 60');
  }
  if (!Number.isInteger(config.answerImageEdge) || config.answerImageEdge < 256 || config.answerImageEdge > 4096) {
    throw new Error('Not starting: the answer image size must be an integer from 256 to 4096');
  }
  // 形を指定すれば wait_command も有効にする
  const waitFormat = config.waitCommandFormat || (config.waitCommand ? 'path' : null);
  if (waitFormat && !WAIT_COMMAND_FORMATS.includes(waitFormat)) {
    throw new Error(`Unsupported wait command format: ${waitFormat} (use ${WAIT_COMMAND_FORMATS.join(', ')})`);
  }
  const strict = config.auth === 'strict';
  // Figma・Canva の埋め込みは、外部の画面を読み込むので、指定したときだけ
  const embeds = Boolean(config.allowEmbeds);
  // 未読の回答を T3 のスレッドに知らせる機能は、外部のコマンドを実行するので、指定したときだけ
  const t3Cli = config.t3Cli?.trim() || null;
  // strict では、重要カードは毎回パスキーで承認するので、スワイプ承認は使えない
  const allowHighRiskSwipe = Boolean(config.allowHighRiskSwipe) && !strict;
  const slackConfig = readSlackConfig(config.slack ?? {});
  const webhookConfig = checkWebhook(config.answerWebhook);
  // Web を誰でも開ける状態では、Slack で承認者を絞っても意味がない
  if (slackConfig && config.auth === 'off') throw new Error('Not starting: Slack needs --auth on, strict or slack');
  const slackLogin = config.auth === 'slack';
  const { clientId, clientSecret } = config.slackLogin ?? {};
  if (slackLogin && !(slackConfig && clientId && clientSecret)) {
    throw new Error('Not starting: --auth slack needs the Slack tokens, CARDS_SLACK_CONFIG, CARDS_SLACK_CLIENT_ID and CARDS_SLACK_CLIENT_SECRET');
  }
  // Slack にはパスキーの確認がないので、strict では重要カードを承認できない
  const allowHighRiskSlack = Boolean(slackConfig && config.allowHighRiskSlack) && !strict;
  const minattoConfig = readMinattoConfig(config.minatto);
  if (minattoConfig && config.auth === 'off') throw new Error('Not starting: MiNATTO needs --auth on, strict or slack');

  const lang = startLanguage(config.lang);
  const store = createStore({
    dataDir: config.dataDir, undoSeconds: config.undoSeconds, allowHighRiskSwipe, allowHighRiskSlack, strict, lang,
  });
  // 作成の途中で止まると、索引がないカードが残ることがある
  store.repairCardIndex();
  const auth = config.auth === 'off' ? null : createAuth({ store });
  const changes = auth ? createChanges({ store }) : null;
  const push = createPush({ store });
  const slack = slackConfig
    ? createSlack({ store, config: slackConfig, webUrl, allowHighRisk: allowHighRiskSlack, strict, ...config.slackIo }) // slackIo はテスト用
    : null;
  const nudger = t3Cli ? createNudger({ store, command: t3Cli, ...config.nudgeIo }) : null; // nudgeIo はテスト用
  const minatto = minattoConfig
    ? createMinatto({
      store, config: minattoConfig, webUrl, strict,
      nudge: nudger ? (cards, options) => nudger.notify(cards, options) : null, ...config.minattoIo, // minattoIo はテスト用
    })
    : null;
  const sso = slackLogin ? createSlackAuth({ store, slack, clientId, clientSecret, webUrl }) : null;
  // Slack ログインでは、役割のあるプロジェクトの通知だけを、ログインした人の端末に送る
  const audience = sso ? {
    owns: (sub) => sub.credential_id.startsWith('slack:'),
    canSee: async (sub, slug) => (await slack.roleFor(sub.credential_id.slice(6), slug)) !== null,
    // 通知はログインが切れた端末にも届くので、回答のボタンは付けない
    actions: false,
  } : undefined;
  const notifier = createNotifier({ store, ntfyUrl: config.ntfyUrl, webUrl, push, audience });
  const webhook = webhookConfig ? createAnswerWebhook({ store, ...webhookConfig }) : null;
  // upgrade が、同じコンピューターの data-dir を取り違えないための目印（パスは出さない。MCP にだけ返す）
  const { dev, ino } = fs.statSync(path.join(config.dataDir, 'system.sqlite'), { bigint: true });
  const dataId = `${dev}:${ino}`;
  const serverInfo = {
    notify_configured: Boolean(config.ntfyUrl),
    high_risk_swipe_available: allowHighRiskSwipe,
    default_language: lang,
    answer_image_edge: config.answerImageEdge,
    auth: config.auth,
    get push_public_key() { return push.publicKey; },
    ...(waitFormat ? { wait_command_available: true } : {}),
    ...(embeds ? { embeds_available: true } : {}),
    ...(t3Cli ? { t3_notify_available: true } : {}),
    ...(webhook ? { answer_webhook_configured: true } : {}),
    ...(slack ? { slack_configured: true, high_risk_slack_available: allowHighRiskSlack } : {}),
    ...(minatto ? { minatto_configured: true, high_risk_minatto_available: !strict } : {}),
  };
  const mcp = createMcpHttpServer({
    store, notifier, changes, serverInfo, apiKeyFile: config.apiKeyFile, webUrl,
    publicMcpUrl: config.publicMcpUrl?.replace(/\/+$/, ''), version, dataId,
    waitCommand: waitFormat ? (cardIds) => waitCommandFor({ cardIds, dataDir: config.dataDir, format: waitFormat, version }) : null,
    needsDevice: () => Boolean(auth) && !sso && auth.count() === 0,
    sharedToSlack: (project) => Boolean(slack?.shares(project)),
    sharedToMinatto: (project) => Boolean(minatto?.shares(project)),
    embeds,
    t3: Boolean(t3Cli),
    threadMissing: t3Cli ? createThreadCheck({ command: t3Cli, run: config.nudgeIo?.run }) : null,
  });
  const web = createWebHttpServer({ store, notifier, push, auth, sso, changes, strict, webUrl, serverInfo, nudger });
  let mcpPort;
  let webPort;
  let web6;
  try {
    mcpPort = await listen(mcp, config.mcpPort);
    webPort = await listen(web, config.webPort);
    web6 = await listenLoopback6(web, webPort);
  } catch (error) {
    for (const server of [mcp, web]) server.close();
    await webhook?.close();
    store.close();
    throw error;
  }

  const timer = setInterval(() => {
    try {
      store.sweepUploads();
      store.sweepHistory();
    } catch (error) {
      console.error(`[swipe-decision-cards] cleanup failed: ${error.message}`);
    }
    void notifier.flush();
    void webhook?.flush();
    void slack?.tick();
    void minatto?.tick();
  }, 60_000);
  timer.unref();
  // Slack につながらなくても、サーバーは起動する（接続はやり直し続ける）
  slack?.start();
  minatto?.start();
  // 前回の起動で送れなかった分
  void webhook?.flush();

  return {
    store,
    push,
    mcpPort,
    webPort,
    async close() {
      clearInterval(timer);
      await slack?.stop();
      await minatto?.stop();
      await webhook?.close();
      for (const server of [mcp, web]) server.closeAllConnections();
      for (const server of [mcp, web, web6]) {
        if (server) await new Promise((resolve) => server.close(resolve));
      }
      store.close();
    },
  };
}
