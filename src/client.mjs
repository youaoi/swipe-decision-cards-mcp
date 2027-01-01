import { setTimeout as delay } from 'node:timers/promises';
import { readKeys } from './mcp.mjs';

// CLI から動作中のサーバーを呼ぶ。カードの作成は、通知と Slack への投稿が行われるように、必ずサーバー経由にする

export const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

// 鍵を平文で外へ送らないように、https か、このコンピューター宛ての http だけを受ける。鍵は引数で受け取らない
export function connect({ url = 'http://127.0.0.1:8792', apiKeyFile }) {
  const target = new URL(url);
  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && LOOPBACK.has(target.hostname))) {
    throw new Error('--url must be https, or http on this computer');
  }
  if (target.username || target.password || target.search || target.hash) throw new Error('--url must not contain credentials, a query or a fragment');
  if (!apiKeyFile) throw new Error('--api-key-file (CARDS_API_KEY_FILE) is required');
  const base = target.href.replace(/\/+$/, '').replace(/\/mcp$/, '');
  const [key] = readKeys(apiKeyFile);
  if (!key) throw new Error(`No API key in ${apiKeyFile}`);
  return { base, key };
}

// 転送先に鍵を渡さないように、リダイレクトは追わない
export const authorizedFetch = (conn) => (input, init = {}) => {
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${conn.key}`);
  return fetch(input, { ...init, headers, redirect: 'error' });
};

// MCP のツールを1回呼ぶ。作成は二重にならないように、自動で再試行しない
export async function callTool(conn, name, args = {}) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const client = new Client({ name: 'swipe-decision-cards-cli', version: '0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${conn.base}/mcp`), { fetch: authorizedFetch(conn) });
  await client.connect(transport);
  try {
    const result = await client.callTool({ name, arguments: args });
    const text = result.content?.[0]?.text ?? '';
    if (result.isError) throw new Error(text);
    return JSON.parse(text);
  } finally {
    // サーバーにセッションを残さない。終了に失敗しても、呼び出しの結果は変えない
    await transport.terminateSession().catch(() => {});
    await client.close();
  }
}

// まとめて作る。guidelines_rev を省くと、今の版で作る（固定のスクリプトが、方針の変更で止まらないように）
export async function createCards(conn, input) {
  let body = input;
  if (input.guidelines_rev === undefined && input.project) {
    const { project } = await callTool(conn, 'get_project', { project: input.project });
    body = { ...input, guidelines_rev: project.guidelines_rev };
  }
  return callTool(conn, 'create_cards', body);
}

// 読み取りだけなので、サーバーやプロキシの側の失敗（5xx。Cloudflare の 520〜530 を含む）は全部再試行する
const isRetryable = (status) => status === 429 || status >= 500;
const HOLD_SECONDS = 25;
// 期限の直前の失敗は、この時間内に応答があれば、エラーではなく時間切れとする
const RECENT_MS = 60_000;

// GET /wait を繰り返して待つ。戻り値は checkWait と同じ。待つだけなので、接続の失敗は時間内で再試行する。
// 最後まで接続できなければ、時間切れではなくエラーにする。stopWhen が true を返したら、回答待ちのままでも返る
export async function waitRemote(conn, query, { timeoutMs, signal, retryMs = 5000, stopWhen }) {
  const request = authorizedFetch(conn);
  const until = Date.now() + timeoutMs;
  let since = query.since;
  let last;
  // 手が空いた知らせは、サーバーに届くまでの間だけ付ける
  let idle = query.idle;
  for (;;) {
    signal?.throwIfAborted();
    // プロジェクトを待つときは、まずサーバーの時刻の cursor を受け取る（接続が切れた間の回答を落とさないように）
    const probe = query.project !== undefined && since === undefined;
    const hold = probe ? 0 : Math.max(0, Math.min(HOLD_SECONDS, Math.ceil((until - Date.now()) / 1000)));
    const params = new URLSearchParams({ hold: String(hold) });
    if (query.project !== undefined) {
      params.set('project', query.project);
      if (since !== undefined) params.set('since', String(since));
    } else {
      for (const id of query.cardIds) params.append('card', id);
      if (query.mode) params.set('mode', query.mode);
      if (idle) params.set('idle', '1');
    }
    const startedAt = Date.now();
    let failure;
    try {
      const timeout = AbortSignal.timeout((hold + 15) * 1000);
      const res = await request(`${conn.base}/wait?${params}`, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      if (res.ok) {
        idle = false;
        const result = await res.json();
        since = result.cursor ?? since;
        if (result.done || Date.now() >= until || stopWhen?.(result)) return result;
        last = { result, at: Date.now() };
      } else {
        const body = await res.json().catch(() => ({}));
        failure = new Error(body.error ?? `HTTP ${res.status}`);
        if (!isRetryable(res.status)) failure.fatal = true;
      }
    } catch (error) {
      signal?.throwIfAborted();
      failure = new Error(`Cannot reach ${conn.base}: ${error.cause?.message ?? error.message}`);
      if (error.cause?.message === 'unexpected redirect') failure.fatal = true;
    }
    if (failure && !failure.fatal && Date.now() >= until && last && Date.now() - last.at <= RECENT_MS) return last.result;
    // 起点の cursor を受け取る前に再試行すると、その間の回答を落とすので、初回の失敗はエラーにする
    if (failure && (failure.fatal || probe || Date.now() >= until)) {
      // プロジェクトを待っていたら、続きから待てるように返す
      failure.cursor = since;
      throw failure;
    }
    // 失敗したら間を空ける。すぐ返る応答が続いても、連続して呼ばない
    const pause = failure ? retryMs : probe ? 0 : 1000 - (Date.now() - startedAt);
    await delay(Math.max(0, Math.min(pause, until - Date.now())), undefined, { signal });
  }
}
