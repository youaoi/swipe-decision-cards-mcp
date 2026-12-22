import { readKeys } from './mcp.mjs';

// CLI から動作中のサーバーを呼ぶ。カードの作成は、通知と Slack への投稿が行われるように、必ずサーバー経由にする

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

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
  await client.connect(new StreamableHTTPClientTransport(new URL(`${conn.base}/mcp`), { fetch: authorizedFetch(conn) }));
  try {
    const result = await client.callTool({ name, arguments: args });
    const text = result.content?.[0]?.text ?? '';
    if (result.isError) throw new Error(text);
    return JSON.parse(text);
  } finally {
    await client.close();
  }
}
