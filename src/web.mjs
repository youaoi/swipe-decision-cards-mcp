// 回答画面の待受口（Tailscale 内だけに公開する）
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { encode } from 'uqr';
import { deviceName } from './auth.mjs';
import { PROJECT_SAFETY } from './changes.mjs';
import { UserError, fail } from './errors.mjs';
import { canAct } from './push.mjs';
import { ANSWER_IMAGE_MAX_BYTES } from './rules.mjs';
import { registerUrl } from './setup-qr.mjs';
import { needsDetail } from './web/kinds.js';
import { LANGUAGES, translator } from './web/i18n.js';

const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'web');

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/swipe.js': ['swipe.js', 'text/javascript; charset=utf-8'],
  '/passkey.js': ['passkey.js', 'text/javascript; charset=utf-8'],
  '/i18n.js': ['i18n.js', 'text/javascript; charset=utf-8'],
  '/kinds.js': ['kinds.js', 'text/javascript; charset=utf-8'],
  '/diff.js': ['diff.js', 'text/javascript; charset=utf-8'],
  '/danger.js': ['danger.js', 'text/javascript; charset=utf-8'],
  ...Object.fromEntries(Object.keys(LANGUAGES).map((code) =>
    [`/locales/${code}.js`, [`locales/${code}.js`, 'text/javascript; charset=utf-8']])),
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/apple-touch-icon.png': ['apple-touch-icon.png', 'image/png'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
  '/icon-maskable-512.png': ['icon-maskable-512.png', 'image/png'],
};

const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
  'cache-control': 'no-store',
};

// 画面から変えられる項目。これ以外は受け付けない（プロジェクトの作成は MCP だけ）
const PROJECT_FIELDS = [
  'name', 'emoji', 'color', 'paused', 'notify_normal', 'notify_urgent', 'digest_minutes', 'digest_offset',
  'position', 'allow_swipe_high_risk', 'card_guidelines', 'reasons',
];
// Web Push の送り先として受け付ける Push サービス（サーバーが送る先なので、任意の URL は許さない）
const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com'];
const PUSH_HOST_SUFFIXES = ['.push.apple.com', '.notify.windows.com'];
const SETTING_FIELDS = ['quiet_start', 'quiet_end', 'language', 'project_order'];

function only(body, allowed) {
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknown.length) fail('error.unknownFields', { fields: unknown.join(', ') });
  return body;
}

const sendJson = (res, status, body) => {
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
  return true;
};

async function readBytes(req, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) fail('error.tooLarge', {}, 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const bytes = await readBytes(req, 64 * 1024);
  let body;
  try {
    body = JSON.parse(bytes.toString('utf8') || '{}');
  } catch {
    body = null;
  }
  if (!body || typeof body !== 'object') fail('error.badJson');
  return body;
}

// 画像と動画だけを画面内に表示し、それ以外はダウンロードさせる
function serveAttachment(req, res, file) {
  const { size } = fs.statSync(file.filePath);
  const inline = file.kind !== 'file';
  const headers = {
    'content-type': inline ? file.mime : 'application/octet-stream',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-resource-policy': 'same-origin',
    'cache-control': 'private, max-age=3600',
    'accept-ranges': 'bytes',
  };
  // iOS の動画再生には Range が必要
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  let start = 0;
  let end = size - 1;
  let status = 200;
  if (range && (range[1] || range[2])) {
    start = range[1] ? Number(range[1]) : Math.max(size - Number(range[2]), 0);
    end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end || start >= size) {
      res.writeHead(416, { 'content-range': `bytes */${size}` });
      return res.end();
    }
    status = 206;
    headers['content-range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['content-length'] = end - start + 1;
  res.writeHead(status, headers);
  return pipeline(fs.createReadStream(file.filePath, { start, end }), res, () => {});
}

export function createWebHttpServer({ store, notifier, push, auth, changes, strict, webUrl, serverInfo, log = console.error }) {
  const publicHost = webUrl ? new URL(webUrl).host : null;

  // 別のサイトや DNS rebinding から回答されないようにする
  function checkRequest(req) {
    const host = String(req.headers.host || '');
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) && host !== publicHost) fail('Forbidden', {}, 403);
    if (req.method === 'POST') {
      // 独自ヘッダーは、別オリジンからは事前確認（CORS）なしに付けられない
      if (req.headers['x-cards-client'] !== 'web') fail('Forbidden', {}, 403);
      const origin = req.headers.origin;
      if (origin && URL.parse(origin)?.host !== host) fail('Forbidden', {}, 403);
    }
  }

  // サービスワーカーには、静的ファイルの一覧と、その中身から決めた版を差し込む（変わるとキャッシュが入れ替わる）
  function serveWorker(res) {
    const assets = Object.keys(STATIC).filter((p) => p !== '/sw.js');
    const hash = crypto.createHash('sha256');
    for (const p of [...assets, '/sw.js']) hash.update(fs.readFileSync(path.join(webDir, STATIC[p][0])));
    const source = fs.readFileSync(path.join(webDir, 'sw.js'), 'utf8')
      .replace('__VERSION__', hash.digest('hex').slice(0, 16))
      .replace('__ASSETS__', JSON.stringify(assets));
    res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'text/javascript; charset=utf-8' });
    res.end(source);
    return true;
  }

  // パスキーを結びつけるホスト。リクエストの値は使わず、起動時の設定から決める
  function relyingParty(server) {
    if (webUrl) {
      const url = new URL(webUrl);
      return { rpID: url.hostname, origin: url.origin };
    }
    return { rpID: 'localhost', origin: `http://localhost:${server.address().port}` };
  }

  // 添付は、認証が有効なら期限つきの署名 URL で配る。回答に添えた画像も同じ
  const withFileUrls = (card) => {
    const signed = (list) => list?.map((a) => ({ ...a, url: auth.signFile(`/files/${card.project}/${a.id}`) }));
    const withImages = (r) => (r?.attachments ? { ...r, attachments: signed(r.attachments) } : r);
    return { ...card, attachments: signed(card.attachments), verdict: withImages(card.verdict), history: card.history.map(withImages) };
  };
  // 回答と取り消しの返事にも、画像の URL を付ける
  const answered = (result) => (auth ? { ...result, card: withFileUrls(result.card) } : result);

  function state(current) {
    const cards = store.listCards({}, 'human');
    const base = {
      projects: store.listProjects(),
      cards,
      settings: store.getSettings(),
      server: serverInfo,
      push: store.listPushSubscriptions().map(({ id, name, normal_mode: mode }) => ({ id, name, normal_mode: mode })),
      language: store.language(),
    };
    if (!auth) return base;
    return {
      ...base,
      cards: cards.map(withFileUrls),
      requests: changes.pending(),
      devices: auth.devices(current.credentialId),
      notices: auth.unseen(current.credentialId),
    };
  }

  // strict では、安全に関わる値が実際に変わるときだけ、パスキーを求める
  const changesSafety = (project, body) =>
    PROJECT_SAFETY.some((key) => body[key] !== undefined
      && (typeof body[key] === 'string' ? body[key].trim() : body[key]) !== project[key]);
  const changesQuiet = (body) => {
    const settings = store.getSettings();
    return ['quiet_start', 'quiet_end'].some((key) => body[key] !== undefined && body[key] !== settings[key]);
  };

  // ログイン前に使える入口（パスキーの登録とログイン）
  async function publicAuth(req, res, pathname, server) {
    const rp = relyingParty(server);
    if (pathname === '/api/auth/login/options') {
      await readJson(req);
      return sendJson(res, 200, await auth.loginOptions(rp));
    }
    if (pathname === '/api/auth/login') return sendJson(res, 200, { token: await auth.login(await readJson(req), rp) });
    if (pathname === '/api/auth/register/options') {
      try {
        return sendJson(res, 200, await auth.registerOptions((await readJson(req)).code, rp));
      } catch (error) {
        void notifier.flush();
        throw error;
      }
    }
    if (pathname === '/api/auth/register') {
      const token = await auth.register(await readJson(req), rp, req.headers['user-agent']);
      void notifier.flush();
      return sendJson(res, 200, { token });
    }
    return null;
  }

  // 通知のボタンからの回答。ログインなしで呼べるので、カードと版に結びついたトークンだけで認める
  async function pushAct(req, res) {
    const { token, decision } = await readJson(req);
    const verified = push.verifyAction(token);
    if (!verified || !store.getPushSubscription(verified.subscriptionId)) fail('error.pushToken', {}, 403);
    if (decision !== 'approve' && decision !== 'reject') fail('error.decision');
    const card = store.getCard(verified.cardId, 'human');
    // 回答済み・更新済み・重要・選択式のカードには使えない
    if (card.status !== 'open' || card.rev !== verified.rev || !canAct(card)) fail('error.pushToken', {}, 409);
    store.answer(card.id, { rev: card.rev, decision, method: 'button' }, 'push');
    return sendJson(res, 200, { title: card.title, decision, badge: notifier.openCount() });
  }

  function pushSubscription(body, current, req) {
    const { endpoint, keys } = body.subscription ?? {};
    const url = typeof endpoint === 'string' && endpoint.length <= 2048 ? URL.parse(endpoint) : null;
    const hosts = url && !url.port && !url.username && !url.password
      && (PUSH_HOSTS.includes(url.hostname) || PUSH_HOST_SUFFIXES.some((s) => url.hostname.length > s.length && url.hostname.endsWith(s)));
    const key = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(v);
    if (url?.protocol !== 'https:' || !hosts || !key(keys?.p256dh) || !key(keys?.auth)) fail('error.pushSubscription');
    return store.savePushSubscription({
      endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
      credentialId: current?.credentialId ?? '',
      name: deviceName(req.headers['user-agent']),
      normalMode: body.normal_mode ?? 'digest',
    });
  }

  async function post(req, res, pathname, current, server) {
    const url = pathname;
    // strict の確認。assertion は本文から外して、以降の処理に渡す
    const confirmed = async (body, needed) => {
      const { assertion, ...rest } = body;
      if (strict && needed(rest)) await auth.confirm(current, url, body, relyingParty(server));
      return rest;
    };

    const answer = pathname.match(/^\/api\/cards\/(c_[a-f0-9]+)\/answer$/);
    if (answer) {
      // strict では、重要カードと、中身を開いて確かめるカードの承認にパスキーを求める
      const body = await confirmed(await readJson(req), (b) => {
        if (b.decision !== 'approve') return false;
        const card = store.getCard(answer[1], 'human');
        return card.risk === 'high' || needsDetail(card);
      });
      return sendJson(res, 200, answered(store.answer(answer[1], body, 'web')));
    }
    const undo = pathname.match(/^\/api\/cards\/(c_[a-f0-9]+)\/undo$/);
    if (undo) return sendJson(res, 200, answered(store.undo(undo[1], (await readJson(req)).response_id)));
    const image = pathname.match(/^\/api\/cards\/(c_[a-f0-9]+)\/uploads$/);
    if (image) return sendJson(res, 200, store.addAnswerImage(image[1], await readBytes(req, ANSWER_IMAGE_MAX_BYTES)));
    const project = pathname.match(/^\/api\/projects\/([a-z0-9-]+)$/);
    if (project) {
      const found = store.getProject(project[1]);
      const body = only(await confirmed(await readJson(req), (b) => changesSafety(found, b)), PROJECT_FIELDS);
      const updated = store.updateProject({ ...body, project: found.slug });
      if (body.digest_minutes !== undefined || body.digest_offset !== undefined) notifier.reschedule(found.slug);
      return sendJson(res, 200, { project: updated });
    }
    if (pathname === '/api/settings') {
      const settings = store.updateSettings(only(await confirmed(await readJson(req), changesQuiet), SETTING_FIELDS));
      notifier.reschedule();
      return sendJson(res, 200, { settings });
    }
    if (pathname === '/api/push/subscribe') {
      const body = await readJson(req);
      const sub = pushSubscription(body, current, req);
      return sendJson(res, 200, { id: sub.id, normal_mode: sub.normal_mode });
    }
    if (pathname === '/api/push/settings') {
      const { id, normal_mode: mode } = await readJson(req);
      const saved = store.setPushMode(id, mode);
      notifier.pushModeChanged(id);
      return sendJson(res, 200, { id, normal_mode: saved.normal_mode });
    }
    if (pathname === '/api/push/unsubscribe') {
      store.deletePushSubscription((await readJson(req)).id);
      return sendJson(res, 200, {});
    }
    if (pathname === '/api/push/test') return sendJson(res, 200, await notifier.testPush((await readJson(req)).id));
    if (pathname === '/api/notifications/test') {
      await readJson(req);
      return sendJson(res, 200, await notifier.test());
    }
    if (!auth) return null;

    const request = pathname.match(/^\/api\/requests\/(r_[a-f0-9]+)$/);
    if (request) {
      const { decision } = await confirmed(await readJson(req), (b) => b.decision === 'approve');
      if (decision !== 'approve' && decision !== 'reject') fail('error.decision');
      const decided = changes.decide(request[1], decision);
      if (decision === 'approve' && !decided.project) notifier.reschedule();
      return sendJson(res, 200, { request: decided });
    }
    if (pathname === '/api/auth/nonce') {
      await readJson(req);
      return sendJson(res, 200, auth.nonce(current));
    }
    if (pathname === '/api/auth/code') {
      await confirmed(await readJson(req), () => true);
      const issued = auth.issueCode();
      void notifier.flush();
      // コード入りの URL は、ログイン中の画面にだけ返す（通知には載せない）
      const url = registerUrl(webUrl, issued.code);
      return sendJson(res, 200, { ...issued, url, qr: url && encode(url, { border: 2 }).data });
    }
    if (pathname === '/api/auth/code/cancel') {
      await readJson(req);
      auth.cancelCode();
      return sendJson(res, 200, {});
    }
    const device = pathname.match(/^\/api\/auth\/devices\/([A-Za-z0-9_-]+)\/remove$/);
    if (device) {
      await confirmed(await readJson(req), () => true);
      auth.removeDevice(device[1]);
      void notifier.flush();
      return sendJson(res, 200, {});
    }
    if (pathname === '/api/auth/seen') {
      auth.markSeen(current.credentialId, (await readJson(req)).id);
      return sendJson(res, 200, {});
    }
    if (pathname === '/api/auth/logout') {
      await readJson(req);
      auth.logout(current);
      return sendJson(res, 200, {});
    }
    return null;
  }

  async function onRequest(req, res, server) {
    checkRequest(req);
    const url = new URL(req.url || '/', 'http://localhost');
    const { pathname } = url;

    if (req.method === 'GET') {
      if (pathname === '/healthz') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end('ok');
      }
      // パスキーは登録したホストでしか使えないので、このコンピューターのアドレスで開いたら移す
      const host = String(req.headers.host || '');
      if (auth && pathname === '/' && /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) {
        const { origin } = relyingParty(server);
        if (new URL(origin).host !== host) {
          res.writeHead(302, { ...SECURITY_HEADERS, location: `${origin}/` });
          return res.end();
        }
      }
      if (pathname === '/api/state') {
        const current = auth?.session(req.headers.authorization);
        if (auth && !current) return loginRequired(res);
        return sendJson(res, 200, state(current));
      }
      // ホーム画面に追加するときの名前を、選んでいる言語にする
      if (pathname === '/manifest.webmanifest') {
        const manifest = JSON.parse(fs.readFileSync(path.join(webDir, 'manifest.webmanifest'), 'utf8'));
        const name = translator(store.language())('appName');
        res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'application/manifest+json' });
        return res.end(JSON.stringify({ ...manifest, name, short_name: name, lang: store.language() }));
      }
      const file = pathname.match(/^\/files\/([a-z0-9-]+)\/(up_[a-f0-9]+)$/);
      if (file) {
        if (auth && !auth.checkFile(pathname, url.searchParams)) fail('Forbidden', {}, 403);
        return serveAttachment(req, res, store.attachmentFile(file[1], file[2]));
      }
      if (pathname === '/sw.js') return serveWorker(res);
      const asset = STATIC[pathname];
      if (asset) {
        const [name, type] = asset;
        res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': type });
        return res.end(fs.readFileSync(path.join(webDir, name)));
      }
    }

    if (req.method === 'POST') {
      if (pathname === '/api/push/act') return pushAct(req, res).then(() => undefined);
      if (auth && await publicAuth(req, res, pathname, server) !== null) return undefined;
      const current = auth?.session(req.headers.authorization);
      if (auth && !current) return loginRequired(res);
      if (await post(req, res, pathname, current, server) !== null) return undefined;
    }

    return sendJson(res, 404, { error: 'Not Found' });
  }

  const loginRequired = (res) => sendJson(res, 401, {
    error: translator(store.language())('error.loginRequired'),
    login: { registered: auth.count() > 0, language: store.language() },
  });

  const server = http.createServer((req, res) => {
    onRequest(req, res, server).catch((error) => {
      if (!(error instanceof UserError)) log(`[swipe-decision-cards] Web: ${error.stack}`);
      if (!res.headersSent) {
        sendJson(res, error.status ?? 500, {
          error: error instanceof UserError ? translator(store.language())(error.key, error.params) : 'Internal server error',
        });
      }
    });
  });
  return server;
}
