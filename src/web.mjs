// 回答画面の待受口（Tailscale 内だけに公開する）
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { UserError, fail } from './errors.mjs';
import { LANGUAGES, translator } from './web/i18n.js';

const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'web');

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/swipe.js': ['swipe.js', 'text/javascript; charset=utf-8'],
  '/i18n.js': ['i18n.js', 'text/javascript; charset=utf-8'],
  ...Object.fromEntries(Object.keys(LANGUAGES).map((code) =>
    [`/locales/${code}.js`, [`locales/${code}.js`, 'text/javascript; charset=utf-8']])),
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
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
const SETTING_FIELDS = ['quiet_start', 'quiet_end', 'language'];

function only(body, allowed) {
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknown.length) fail('error.unknownFields', { fields: unknown.join(', ') });
  return body;
}

const sendJson = (res, status, body) => {
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
};

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) fail('error.tooLarge', {}, 413);
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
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

export function createWebHttpServer({ store, notifier, webUrl, serverInfo, log = console.error }) {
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

  async function onRequest(req, res) {
    checkRequest(req);
    const url = new URL(req.url || '/', 'http://localhost');
    const { pathname } = url;

    if (req.method === 'GET') {
      if (pathname === '/healthz') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end('ok');
      }
      if (pathname === '/api/state') {
        return sendJson(res, 200, {
          projects: store.listProjects(),
          cards: store.listCards({}, 'human'),
          settings: store.getSettings(),
          server: serverInfo,
          language: store.language(),
        });
      }
      // ホーム画面に追加するときの名前を、選んでいる言語にする
      if (pathname === '/manifest.webmanifest') {
        const manifest = JSON.parse(fs.readFileSync(path.join(webDir, 'manifest.webmanifest'), 'utf8'));
        const name = translator(store.language())('appName');
        res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'application/manifest+json' });
        return res.end(JSON.stringify({ ...manifest, name, short_name: name, lang: store.language() }));
      }
      const file = pathname.match(/^\/files\/([a-z0-9-]+)\/(up_[a-f0-9]+)$/);
      if (file) return serveAttachment(req, res, store.attachmentFile(file[1], file[2]));
      const asset = STATIC[pathname];
      if (asset) {
        const [name, type] = asset;
        res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': type });
        return res.end(fs.readFileSync(path.join(webDir, name)));
      }
    }

    if (req.method === 'POST') {
      const answer = pathname.match(/^\/api\/cards\/(c_[a-f0-9]+)\/answer$/);
      if (answer) return sendJson(res, 200, store.answer(answer[1], await readJson(req), 'web'));
      const undo = pathname.match(/^\/api\/cards\/(c_[a-f0-9]+)\/undo$/);
      if (undo) return sendJson(res, 200, store.undo(undo[1], (await readJson(req)).response_id));
      const project = pathname.match(/^\/api\/projects\/([a-z0-9-]+)$/);
      if (project) {
        const body = only(await readJson(req), PROJECT_FIELDS);
        const { slug } = store.getProject(project[1]);
        const updated = store.updateProject({ ...body, project: slug });
        if (body.digest_minutes !== undefined || body.digest_offset !== undefined) notifier.reschedule(slug);
        return sendJson(res, 200, { project: updated });
      }
      if (pathname === '/api/settings') {
        const settings = store.updateSettings(only(await readJson(req), SETTING_FIELDS));
        notifier.reschedule();
        return sendJson(res, 200, { settings });
      }
      if (pathname === '/api/notifications/test') {
        await readJson(req);
        return sendJson(res, 200, await notifier.test());
      }
    }

    return sendJson(res, 404, { error: 'Not Found' });
  }

  return http.createServer((req, res) => {
    onRequest(req, res).catch((error) => {
      if (!(error instanceof UserError)) log(`[swipe-decision-cards] Web: ${error.stack}`);
      if (!res.headersSent) {
        sendJson(res, error.status ?? 500, {
          error: error instanceof UserError ? translator(store.language())(error.key, error.params) : 'Internal server error',
        });
      }
    });
  });
}
