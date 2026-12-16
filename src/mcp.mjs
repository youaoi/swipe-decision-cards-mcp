// MCP 側の待受口: /mcp（Bearer）、/uploads/<token>、/healthz だけを持つ
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { UserError, fail } from './errors.mjs';
import { FIXED_RULES, LIMITS } from './rules.mjs';

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const reasonsSchema = object({
  approve: { type: 'array', items: { type: 'string' } },
  reject: { type: 'array', items: { type: 'string' } },
  other: { type: 'array', items: { type: 'string' } },
});

const cardProperties = {
  asker: str('質問者の固定名（毎回同じ表記にする）'),
  source: str('誰の報告・依頼にもとづくか'),
  tag: str('話題の分類'),
  title: str(`件名（${LIMITS.title}文字まで）`),
  question: str(`質問本文（${LIMITS.question}文字まで）。箇条書き可。Yes が予想回答になる形で書く`),
  supplement: str('補足。詳細画面に表示する'),
  kind: str('yesno（既定）または choice', { enum: ['yesno', 'choice'] }),
  yes_label: str(`Yes（右スワイプ）で何が起きるか。${LIMITS.label}文字まで`),
  no_label: str(`No（左スワイプ）で何が起きるか。${LIMITS.label}文字まで。yesno では必須`),
  yes_reason: str(`ユーザーが Yes と答えると予想する理由（${LIMITS.yesReason}文字まで）`),
  urgency: str('urgent=すぐ通知 / normal=まとめて通知 / low=通知なし', { enum: ['urgent', 'normal', 'low'] }),
  complexity: { type: 'integer', enum: [1, 2, 3], description: '1=すぐ判断 2=補足を読む 3=じっくり' },
  risk: str('削除・配信・課金など取り消せないものは high', { enum: ['normal', 'high'] }),
  blocking: { type: 'boolean', description: 'この回答を待って作業が止まっているか' },
  due_at: str('期限（ISO 8601）'),
  options: {
    type: 'array',
    description: 'choice の選択肢（2〜6件）',
    items: object({ value: str('識別子'), label: str('表示名'), desc: str('説明') }, ['value', 'label']),
  },
  multi: { type: 'boolean', description: 'choice で複数選べるか' },
  predicted: { type: 'array', items: { type: 'string' }, description: 'choice で、ユーザーが選ぶと予想する value' },
  extra_reasons: { ...reasonsSchema, description: 'このカードだけの理由の候補（合計3件まで）' },
};

const attachmentsSchema = {
  type: 'array',
  description: 'create_upload で送ったファイル',
  items: object({ upload_id: str('create_upload の upload_id'), caption: str('説明') }, ['upload_id']),
};

const TOOLS = [
  {
    name: 'get_project',
    description: 'プロジェクトの作成方針（card_guidelines）と guidelines_rev を読む。create_card の前に必ず呼ぶ。project を省くと一覧を返す。',
    inputSchema: object({ project: str('プロジェクトの識別子') }),
  },
  {
    name: 'update_project',
    description: 'プロジェクトを作成・変更する。表示や通知、色、作成方針、理由の候補などを設定できる。指定した項目だけが変わる。',
    inputSchema: object({
      project: str('識別子（英小文字・数字・ハイフン）'),
      name: str('表示名'),
      emoji: str('絵文字'),
      color: str('差し色 #rrggbb（緑・赤・青・橙は回答の色なので避ける）'),
      card_guidelines: str('カードの作成方針'),
      reasons: reasonsSchema,
      digest_minutes: { type: 'integer', description: 'normal のカードをまとめて通知する間隔（分、5〜1440。既定 30）' },
      digest_offset: { type: 'integer', description: 'まとめ通知を毎時何分に合わせるか（0〜59。既定 0）' },
      notify_normal: { type: 'boolean', description: 'normal のカードを通知する（既定 true）。ユーザーの指示がある場合だけ変える' },
      notify_urgent: { type: 'boolean', description: 'urgent のカードを通知する（既定 true）。ユーザーの指示がある場合だけ変える' },
      paused: { type: 'boolean', description: '一時停止。画面にも通知にも出さない（既定 false）。ユーザーの指示がある場合だけ変える' },
      position: { type: 'integer', description: '画面での並び順（1 が先頭）' },
      allow_swipe_high_risk: { type: 'boolean', description: '重要カードをスワイプで承認できるようにする（既定 false）。ユーザーの指示がある場合だけ true にする' },
    }, ['project']),
  },
  {
    name: 'get_settings',
    description: '設定の一覧を返す。全体の設定（通知しない時間帯）と、全プロジェクトの設定、サーバー側で使える機能。',
    inputSchema: object({}),
  },
  {
    name: 'update_settings',
    description: '全体の設定を変える。通知しない時間帯の normal の通知は、明けてから送る（urgent は送る）。ユーザーの指示がある場合だけ使う。',
    inputSchema: object({
      quiet_start: str('通知しない時間帯の開始（HH:MM）。解除するときは quiet_end と両方を空文字にする'),
      quiet_end: str('通知しない時間帯の終了（HH:MM）'),
    }),
  },
  {
    name: 'create_upload',
    description: '画像・動画・ファイルを添付するための使い捨て URL を作る。返る curl で送ってから create_card の attachments に upload_id を渡す。',
    inputSchema: object({ project: str('プロジェクト'), filename: str('拡張子つきのファイル名') }, ['project', 'filename']),
  },
  {
    name: 'create_card',
    description: `ユーザーに判断してもらうカードを作る。\n${FIXED_RULES.map((r) => `- ${r}`).join('\n')}`,
    inputSchema: object({
      project: str('プロジェクト'),
      guidelines_rev: { type: 'integer', description: 'get_project で読んだ版番号' },
      ...cardProperties,
      attachments: attachmentsSchema,
    }, ['project', 'guidelines_rev', 'asker', 'title', 'question', 'yes_label', 'yes_reason']),
  },
  {
    name: 'get_card',
    description: 'カードと回答を読む。status が open なら未回答。verdict が回答。',
    inputSchema: object({ card_id: str('カード ID') }, ['card_id']),
  },
  {
    name: 'list_cards',
    description: 'カードの概要一覧。回答を待っているときは status を変えて確認する。',
    inputSchema: object({
      project: str('プロジェクト'),
      asker: str('質問者'),
      status: str('状態', { enum: ['open', 'hold', 'returned', 'answered', 'closed'] }),
    }),
  },
  {
    name: 'update_card',
    description: 'カードを直す（rev が上がり、前の回答は無効になる）。close_reason を指定すると終了にする。',
    inputSchema: object({
      card_id: str('カード ID'),
      patch: object(cardProperties),
      attachments: attachmentsSchema,
      close_reason: str('終了にする理由（対応済み・取り下げなど）'),
    }, ['card_id']),
  },
  {
    name: 'reply_card',
    description: '聞き返しに答える。既定ではカードを未回答に戻す。',
    inputSchema: object({ card_id: str('カード ID'), text: str('返信'), reopen: { type: 'boolean' } }, ['card_id', 'text']),
  },
];

const summary = (c) => ({
  card_id: c.id, project: c.project, asker: c.asker, title: c.title, status: c.status, rev: c.rev,
  urgency: c.urgency, verdict: c.verdict && { approved: c.verdict.approved, decision: c.verdict.decision, has_conditions: c.verdict.has_conditions },
});

export function createToolHandler({ store, notifier, webUrl, serverInfo }) {
  const cardUrl = (id) => (webUrl ? `${webUrl}/#card=${id}` : undefined);
  const handlers = {
    get_project: ({ project }) => project
      ? { project: store.getProject(project), fixed_rules: FIXED_RULES }
      : { projects: store.listProjects().map(({ slug, name, emoji, guidelines_rev, paused }) => ({ project: slug, name, emoji, guidelines_rev, paused })) },
    update_project: (args) => {
      const project = store.updateProject(args);
      if (args.digest_minutes !== undefined || args.digest_offset !== undefined) notifier.reschedule(project.slug);
      return { project };
    },
    get_settings: () => ({ settings: store.getSettings(), server: serverInfo, projects: store.listProjects() }),
    update_settings: (args) => {
      const settings = store.updateSettings(args);
      notifier.reschedule();
      return { settings };
    },
    create_upload: (args, { baseUrl }) => {
      const { token, ...upload } = store.createUpload(args);
      const url = `${baseUrl}/uploads/${token}`;
      return { ...upload, upload_url: url, curl: `curl -fsS -T <ファイルのパス> '${url}'`, expires_in_seconds: 600 };
    },
    create_card: (args) => {
      const card = store.createCard(args);
      notifier.schedule(card);
      const notice = store.getProject(card.project).paused
        ? 'このプロジェクトは一時停止中です。カードは保存しましたが、再開するまでユーザーの画面に出ません。このカードの通知は、再開した後も送りません'
        : undefined;
      return { card_id: card.id, rev: card.rev, status: card.status, url: cardUrl(card.id), notice };
    },
    get_card: ({ card_id }) => store.getCard(card_id),
    list_cards: (args) => ({ cards: store.listCards(args).map(summary) }),
    update_card: (args) => {
      const card = store.updateCard(args);
      if (card.status === 'open') notifier.schedule(card);
      return { card_id: card.id, rev: card.rev, status: card.status };
    },
    reply_card: (args) => {
      const card = store.replyCard(args);
      if (card.status === 'open') notifier.schedule(card);
      return { card_id: card.id, rev: card.rev, status: card.status };
    },
  };

  return (name, args = {}, context = {}) => {
    const handler = handlers[name];
    if (!handler) fail(`不明なツール: ${name}`, 404);
    return handler(args, context);
  };
}

function createKeyVerifier(apiKeyFile) {
  return (header) => {
    const match = String(header || '').match(/^Bearer\s+(\S+)\s*$/i);
    if (!match) return false;
    const token = Buffer.from(match[1]);
    let keys = [];
    try {
      keys = fs.readFileSync(apiKeyFile, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    } catch {
      return false;
    }
    return keys.some((key) => {
      const candidate = Buffer.from(key);
      return candidate.length === token.length && crypto.timingSafeEqual(candidate, token);
    });
  };
}

async function receiveUpload(req, store, token) {
  const upload = store.claimUpload(token);
  let size = 0;
  const limit = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      callback(size > upload.maxBytes ? new UserError(`ファイルが大きすぎます（上限 ${upload.maxBytes} バイト）`, 413) : null, chunk);
    },
  });
  try {
    await pipeline(req, limit, fs.createWriteStream(upload.filePath, { mode: 0o600 }));
  } catch (error) {
    fs.rmSync(upload.filePath, { force: true });
    throw error;
  }
  if (!size) {
    fs.rmSync(upload.filePath, { force: true });
    fail('ファイルが空です');
  }
  store.finishUpload(upload.id, size);
  return { upload_id: upload.id, size };
}

const sendJson = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
};

// クライアントに渡すアップロード URL の起点
function baseUrlFrom(headers, publicUrl) {
  if (publicUrl) return publicUrl;
  const host = String(headers.host || '');
  const local = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host);
  return `${local ? 'http' : 'https'}://${host}`;
}

export function createMcpHttpServer({ store, notifier, serverInfo, apiKeyFile, webUrl, publicMcpUrl, version, log = console.error }) {
  const verify = createKeyVerifier(apiKeyFile);
  const handle = createToolHandler({ store, notifier, webUrl, serverInfo });

  function createServer() {
    const server = new Server(
      { name: 'swipe-decision-cards', version },
      {
        capabilities: { tools: {} },
        instructions: `ユーザーの判断が必要なことは、会話で待たずに判断カードにする。作る前に get_project で方針を読む。回答を待つ間は他の作業を進める。\n${FIXED_RULES.map((r) => `- ${r}`).join('\n')}`,
      },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      try {
        const result = handle(request.params.name, request.params.arguments, {
          baseUrl: baseUrlFrom(extra.requestInfo?.headers ?? {}, publicMcpUrl),
        });
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (error) {
        if (!(error instanceof UserError)) log(`[swipe-decision-cards] ${request.params.name}: ${error.stack}`);
        return {
          isError: true,
          content: [{ type: 'text', text: error instanceof UserError ? error.message : '内部エラーが発生しました' }],
        };
      }
    });
    return server;
  }

  // playwright-mcp-dualhead と同じセッション表つきの Streamable HTTP
  const sessions = new Map();
  const sweeper = setInterval(() => {
    for (const [id, entry] of sessions) {
      if (Date.now() - entry.lastAccess > 30 * 60_000) {
        sessions.delete(id);
        void entry.transport.close().catch(() => {});
      }
    }
  }, 60_000);
  sweeper.unref();

  async function onRequest(req, res) {
    const { pathname } = new URL(req.url || '/', 'http://localhost');
    if (req.method === 'GET' && pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('ok');
    }
    const upload = pathname.match(/^\/uploads\/([a-f0-9]{48})$/);
    if (upload && req.method === 'PUT') return sendJson(res, 201, await receiveUpload(req, store, upload[1]));
    if (pathname !== '/mcp') return sendJson(res, 404, { error: 'Not Found' });
    if (!verify(req.headers.authorization)) return sendJson(res, 401, { error: 'Unauthorized' });

    const sid = req.headers['mcp-session-id'];
    if (sid) {
      const entry = sessions.get(sid);
      if (!entry) return sendJson(res, 404, { jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null });
      entry.lastAccess = Date.now();
      return entry.transport.handleRequest(req, res);
    }
    if (req.method !== 'POST') return sendJson(res, 400, { error: 'mcp-session-id header is required' });

    const server = createServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (id) => sessions.set(id, { transport, lastAccess: Date.now() }),
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    await server.connect(transport);
    return transport.handleRequest(req, res);
  }

  const httpServer = http.createServer((req, res) => {
    onRequest(req, res).catch((error) => {
      if (!(error instanceof UserError)) log(`[swipe-decision-cards] MCP: ${error.stack}`);
      if (!res.headersSent) sendJson(res, error.status ?? 500, { error: error instanceof UserError ? error.message : 'Internal server error' });
    });
  });
  httpServer.on('close', () => clearInterval(sweeper));
  return httpServer;
}
