// 設定と動作の確認。何も書き換えない。通知の URL や鍵などの秘密と、例外の生の文は表示しない
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { checkAuth, checkNtfyUrl, defaults, startLanguage } from './app.mjs';
import { cliTranslator, compareVersions, dataDirFrom, hasTable, ownedByOther, packageVersion, readDb, report } from './backup.mjs';
import { authorizedFetch, connect } from './client.mjs';
import { readKeys } from './mcp.mjs';
import { notifyRequest } from './notify.mjs';
import { WAIT_COMMAND_FORMATS } from './wait.mjs';
import { interruptedRestore } from './restore-marker.mjs';
import { readMinattoConfig } from './minatto.mjs';
import { readSlackConfig } from './slack.mjs';
import { checkWebhook } from './webhook.mjs';

const REGISTRY = 'https://registry.npmjs.org/swipe-decision-cards-mcp/latest';

export function portsFrom(values, env = process.env) {
  const port = (name, value) => {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > 65535) throw new Error(`${name} must be a port number from 1 to 65535`);
    return number;
  };
  return {
    mcp: port('--mcp-port / CARDS_MCP_PORT', values['mcp-port'] ?? env.CARDS_MCP_PORT ?? defaults.mcpPort),
    web: port('--web-port / CARDS_WEB_PORT', values['web-port'] ?? env.CARDS_WEB_PORT ?? defaults.webPort),
  };
}

// up = このサーバーの /healthz、down = 何も待ち受けていない、other = 別のプログラム、none = IPv6 がない
export function probe(host, port) {
  return new Promise((resolve) => {
    // 画面の待受口は Host を確かめるので、::1 でも localhost を名乗る
    const req = http.get({ host, port, path: '/healthz', headers: { host: `localhost:${port}` }, timeout: 3000, agent: false }, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
        if (body.length > 16) req.destroy();
      });
      res.on('end', () => resolve(res.statusCode === 200 && body === 'ok' ? 'up' : 'other'));
      res.on('close', () => resolve('other'));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', ({ code }) => {
      if (code === 'ECONNREFUSED') resolve('down');
      else if (['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'ENETUNREACH'].includes(code)) resolve('none');
      else resolve('other');
    });
  });
}

// 稼働中の版は MCP の initialize が返す（/healthz は版を返さない）。鍵は 127.0.0.1 にだけ送る
export async function serverVersion({ mcpPort, apiKeyFile }) {
  const conn = connect({ url: `http://127.0.0.1:${mcpPort}`, apiKeyFile });
  const client = new Client({ name: 'swipe-decision-cards-cli', version: '0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${conn.base}/mcp`), { fetch: authorizedFetch(conn) });
  await client.connect(transport, { timeout: 5000 });
  try {
    return client.getServerVersion()?.version;
  } finally {
    await transport.terminateSession().catch(() => {});
    await client.close();
  }
}

const loose = (file) => (fs.statSync(file).mode & 0o077) !== 0;

export async function diagnose({ values, env = process.env, fetchImpl = fetch }) {
  const t = cliTranslator(values);
  const results = [];
  const add = (level, key, params, fix) => results.push({ level, text: t(key, params), fix: fix && t(fix, params) });
  const ok = (key, params) => add('OK', key, params);

  const node = process.versions.node;
  if (Number(node.split('.')[0]) >= 24) ok('cli.doctor.node', { version: node });
  else add('NG', 'cli.doctor.node', { version: node }, 'cli.doctor.nodeFix');

  // ---- 設定（このコマンドを実行した環境の値） ----
  const ports = portsFrom(values, env);
  const auth = values.auth ?? env.CARDS_AUTH ?? defaults.auth;
  const webUrl = (values['web-url'] ?? env.CARDS_WEB_URL)?.replace(/\/+$/, '');
  const ntfyUrl = values['ntfy-url'] ?? env.CARDS_NTFY_URL;
  const valid = (check) => {
    try {
      check();
      return true;
    } catch {
      return false;
    }
  };
  if (!valid(() => checkAuth(auth, webUrl))) add('NG', 'cli.doctor.authBad', {}, 'cli.doctor.authFix');
  else if (auth === 'off') add('WARN', 'cli.doctor.authOff', {}, 'cli.doctor.authOffFix');
  else ok('cli.doctor.authOk', { mode: auth });
  const ntfyValid = valid(() => checkNtfyUrl(ntfyUrl));
  if (!ntfyValid) add('NG', 'cli.doctor.ntfyBad', {}, 'cli.doctor.ntfyFix');
  if (!valid(() => startLanguage(values.lang ?? env.CARDS_LANG))) add('NG', 'cli.doctor.langBad', {}, 'cli.doctor.langFix');
  // 起動時に拒否される値
  const badSetting = (name, value) => add('NG', 'cli.doctor.badSetting', { name, value }, 'cli.doctor.badSettingFix');
  const undo = values['undo-seconds'] ?? env.CARDS_UNDO_SECONDS;
  if (undo !== undefined && !(/^\d+$/.test(undo) && Number(undo) <= 60)) badSetting('CARDS_UNDO_SECONDS', undo);
  const edge = values['answer-image-edge'] ?? env.CARDS_ANSWER_IMAGE_EDGE;
  if (edge !== undefined && !(/^\d+$/.test(edge) && Number(edge) >= 256 && Number(edge) <= 4096)) badSetting('CARDS_ANSWER_IMAGE_EDGE', edge);
  const format = values['wait-command-format'] ?? env.CARDS_WAIT_COMMAND_FORMAT;
  if (format && !WAIT_COMMAND_FORMATS.includes(format)) badSetting('CARDS_WAIT_COMMAND_FORMAT', format);
  const slack = {
    botToken: env.CARDS_SLACK_BOT_TOKEN,
    appToken: env.CARDS_SLACK_APP_TOKEN,
    configPath: values['slack-config'] ?? env.CARDS_SLACK_CONFIG,
  };
  let slackConfigured = false;
  if (!valid(() => { slackConfigured = Boolean(readSlackConfig(slack)); })) add('NG', 'cli.doctor.slackBad', {}, 'cli.doctor.slackFix');
  else if (slackConfigured && auth === 'off') add('NG', 'cli.doctor.slackBad', {}, 'cli.doctor.slackFix');
  if (auth === 'slack' && !(slackConfigured && env.CARDS_SLACK_CLIENT_ID && env.CARDS_SLACK_CLIENT_SECRET)) {
    add('NG', 'cli.doctor.slackLoginBad', {}, 'cli.doctor.slackLoginFix');
  }
  let minattoConfigured = false;
  if (!valid(() => {
    minattoConfigured = Boolean(readMinattoConfig({
      url: values['minatto-url'] ?? env.CARDS_MINATTO_URL, token: env.CARDS_MINATTO_TOKEN,
      configPath: values['minatto-config'] ?? env.CARDS_MINATTO_CONFIG,
    }));
  }) || (minattoConfigured && auth === 'off')) add('NG', 'cli.doctor.minattoBad', {}, 'cli.doctor.minattoFix');
  // URL と秘密は表示しない
  let webhook = null;
  const webhookInput = { url: values['answer-webhook-url'] ?? env.CARDS_ANSWER_WEBHOOK_URL, secret: env.CARDS_ANSWER_WEBHOOK_SECRET };
  if (!valid(() => { webhook = checkWebhook(webhookInput); })) add('NG', 'cli.doctor.webhookBad', {}, 'cli.doctor.webhookFix');
  else if (webhook) ok('cli.doctor.webhookOk');

  // ---- API キー ----
  const apiKeyFile = values['api-key-file'] ?? env.CARDS_API_KEY_FILE;
  let hasKey = false;
  try {
    hasKey = Boolean(apiKeyFile) && readKeys(apiKeyFile).length > 0;
  } catch {
    hasKey = false;
  }
  if (!hasKey) add('NG', 'cli.doctor.keyMissing', {}, 'cli.doctor.keyMissingFix');
  else if (loose(apiKeyFile)) add('WARN', 'cli.doctor.keyLoose', { file: apiKeyFile }, 'cli.doctor.keyLooseFix');
  else ok('cli.doctor.keyOk', { file: apiKeyFile });

  // ---- データ ----
  const dataDir = dataDirFrom(values);
  const system = path.join(dataDir, 'system.sqlite');
  let devices = null;
  const interrupted = interruptedRestore(dataDir);
  if (interrupted) add('NG', 'cli.restoreInterrupted', interrupted, 'cli.doctor.restoreFix');
  if (!fs.existsSync(system)) add('NG', 'cli.doctor.dataMissing', { dir: dataDir }, 'cli.doctor.dataMissingFix');
  else if (ownedByOther(dataDir)) add('WARN', 'cli.doctor.dataOwner', { dir: dataDir }, 'cli.doctor.dataOwnerFix');
  else {
    if (loose(dataDir)) add('WARN', 'cli.doctor.dataLoose', { dir: dataDir }, 'cli.doctor.dataLooseFix');
    const projects = path.join(dataDir, 'projects');
    const names = ['system.sqlite', ...(fs.existsSync(projects) ? fs.readdirSync(projects) : [])
      .filter((n) => n.endsWith('.sqlite')).map((n) => `projects/${n}`)];
    let broken = 0;
    for (const name of names) {
      let good = false;
      try {
        good = readDb(path.join(dataDir, name), (db) => db.prepare('PRAGMA quick_check').get().quick_check === 'ok');
      } catch {
        good = false;
      }
      if (!good) {
        broken += 1;
        add('NG', 'cli.doctor.dbBroken', { file: name }, 'cli.doctor.dbBrokenFix');
      }
    }
    if (!broken) ok('cli.doctor.dataOk', { dir: dataDir, count: names.length });
    try {
      readDb(system, (db) => {
        const count = (table, where = '') => (hasTable(db, table) ? db.prepare(`SELECT COUNT(*) AS n FROM ${table} ${where}`).get().n : 0);
        devices = count('auth_credentials');
        const kinds = [];
        if (ntfyUrl && ntfyValid) {
          const { hostname } = new URL(ntfyUrl);
          kinds.push(hostname === 'hooks.slack.com' ? 'Slack webhook' : /(^|\.)discord(app)?\.com$/.test(hostname) ? 'Discord' : 'ntfy');
        }
        if (slackConfigured) kinds.push('Slack');
        if (minattoConfigured) kinds.push('MiNATTO');
        const push = count('push_subscriptions');
        if (kinds.length || push) ok('cli.doctor.notify', { kinds: kinds.join(', ') || '-', push });
        else add('WARN', 'cli.doctor.notifyNone', {}, 'cli.doctor.notifyNoneFix');
        const errors = count('outbox', 'WHERE error IS NOT NULL') + count('notices', 'WHERE error IS NOT NULL');
        if (errors) add('WARN', 'cli.doctor.sendErrors', { count: errors }, 'cli.doctor.sendErrorsFix');
        // skipped と expired は、送る必要がなくなった分
        const failed = count('answer_events', "WHERE error IS NOT NULL AND error NOT IN ('skipped', 'expired')");
        if (failed) add('WARN', 'cli.doctor.webhookErrors', { count: failed }, 'cli.doctor.webhookErrorsFix');
      });
    } catch {
      // 壊れている場合は、上の quick_check で知らせている
    }
  }
  if (devices !== null && auth !== 'off' && auth !== 'slack') {
    if (devices) ok('cli.doctor.devices', { count: devices });
    else add('WARN', 'cli.doctor.noDevice', {}, 'cli.doctor.noDeviceFix');
  }

  // ---- 待受口と版 ----
  const listeners = [['MCP', '127.0.0.1', ports.mcp], ['Web', '127.0.0.1', ports.web], ['Web', '::1', ports.web]];
  const states = [];
  for (const [name, host, port] of listeners) {
    const state = await probe(host, port);
    states.push(state);
    const params = { name, address: `${host === '::1' ? '[::1]' : host}:${port}` };
    if (state === 'up') ok('cli.doctor.listening', params);
    else if (state === 'other') add('NG', 'cli.doctor.portOther', params, 'cli.doctor.portOtherFix');
    else if (state === 'down' && host !== '::1') add('NG', 'cli.doctor.portDown', params, 'cli.doctor.portDownFix');
    // サーバーが動いているのに ::1 が空いていると、別のプログラムが localhost を受けられる
    else if (state === 'down' && states[1] === 'up') add('WARN', 'cli.doctor.portDown', params, 'cli.doctor.portDownFix');
  }
  const cli = packageVersion();
  if (hasKey && states[0] === 'up') {
    try {
      const server = await serverVersion({ mcpPort: ports.mcp, apiKeyFile });
      if (server === cli) ok('cli.doctor.versionSame', { version: cli });
      else add('WARN', 'cli.doctor.versionDiffers', { server, cli }, 'cli.doctor.versionDiffersFix');
    } catch (error) {
      if (error.code === 401 || /401|Unauthorized/.test(error.message)) add('NG', 'cli.doctor.keyRejected', {}, 'cli.doctor.keyRejectedFix');
      else add('NG', 'cli.doctor.mcpFailed', {}, 'cli.doctor.portOtherFix');
    }
  }

  if (values['send-test']) {
    if (!ntfyUrl || !ntfyValid) add('WARN', 'cli.doctor.testNoTarget', {}, 'cli.doctor.ntfyFix');
    else {
      let sent = false;
      try {
        const message = { title: t('notify.testTitle'), message: t('notify.testBody'), url: webUrl ? `${webUrl}/` : '' };
        const res = await fetchImpl(ntfyUrl, { method: 'POST', ...notifyRequest(ntfyUrl, message), signal: AbortSignal.timeout(10_000) });
        sent = res.ok;
      } catch {
        sent = false;
      }
      if (sent) ok('cli.doctor.testSent');
      else add('NG', 'cli.doctor.testFailed', {}, 'cli.doctor.ntfyFix');
    }
  }

  // 外への問い合わせは、指定されたときだけ
  if (values['check-latest']) {
    try {
      const res = await fetchImpl(REGISTRY, { signal: AbortSignal.timeout(10_000) });
      const { version: latest } = await res.json();
      if (!/^\d+\.\d+\.\d+[\w.+-]*$/.test(latest)) throw new Error('no version');
      if (compareVersions(latest, cli) > 0) add('WARN', 'cli.doctor.newer', { latest, cli }, 'cli.doctor.newerFix');
      else ok('cli.doctor.latest', { latest });
    } catch {
      add('WARN', 'cli.doctor.latestUnknown', {}, 'cli.doctor.latestUnknownFix');
    }
  }
  return { t, results };
}

export async function runDoctor(values) {
  try {
    const { t, results } = await diagnose({ values });
    console.log(t('cli.doctor.env'));
    for (const { level, text, fix } of results) {
      console.log(`[${level}] ${text}`);
      if (fix && level !== 'OK') console.log(`     → ${fix}`);
    }
    if (results.some((r) => r.level === 'NG')) process.exitCode = 2;
  } catch (error) {
    report(cliTranslator(values), error);
  }
}
