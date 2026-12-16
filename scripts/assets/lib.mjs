// 紹介素材（assets/）を書き出すスクリプトの共通部分。使い方は build.mjs の冒頭を参照。
// 見本のデータはすべて架空のもの。
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const repo = path.resolve(here, '..', '..');
export const assetsDir = path.join(repo, 'assets');

// Playwright は依存に入れていないので、場所を環境変数で受け取る
export function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const target = process.env.PLAYWRIGHT_PATH || 'playwright';
  try {
    return require(target);
  } catch {
    console.error('Playwright が見つかりません。PLAYWRIGHT_PATH に playwright パッケージのフォルダを指定してください。\n'
      + '例: PLAYWRIGHT_PATH=/path/to/node_modules/playwright node scripts/assets/build.mjs');
    process.exit(1);
  }
}

export const PROJECTS = {
  en: [
    { project: 'trail-app', name: 'Trail app', emoji: '📱' },
    { project: 'docs-site', name: 'Docs site', emoji: '🌐' },
    { project: 'dice-game', name: 'Dice game', emoji: '🎲' },
  ],
  ja: [
    { project: 'trail-app', name: '山歩きアプリ', emoji: '📱' },
    { project: 'docs-site', name: '説明サイト', emoji: '🌐' },
    { project: 'dice-game', name: 'サイコロゲーム', emoji: '🎲' },
  ],
};

// 束に出る順（緊急 → 通常は作成順）に並べてある
export const CARDS = {
  en: {
    maps: {
      project: 'trail-app', asker: 'app-agent', tag: 'UI', urgency: 'urgent', blocking: true, complexity: 2,
      title: 'Offline maps switch',
      question: '• New switch in Map settings\n• Off by default, Wi-Fi only\n\nI will build it this way. OK?',
      supplement: '• Map tiles for a saved route take about 40 MB\n• Old tiles are removed after 30 days\n• No change to the online map',
      yes_label: 'Build it', no_label: 'Skip',
      yes_reason: 'You asked for maps that work without signal',
    },
    theme: {
      project: 'docs-site', asker: 'docs-agent', complexity: 1,
      title: 'Dark theme for the docs',
      question: '• Follows the system setting\n• About half a day of work\n\nI will add it this week. OK?',
      yes_label: 'Add it', no_label: 'Not now',
      yes_reason: 'Two readers asked for it this month',
    },
    release: {
      project: 'trail-app', asker: 'app-agent', risk: 'high', complexity: 1,
      title: 'Release 1.4.0 to the store',
      question: '• All 212 tests pass\n• The changelog is ready\n\nI will submit 1.4.0 for review today. OK?',
      supplement: '• Includes offline maps and 6 bug fixes\n• Review usually takes one or two days\n• A release cannot be taken back once it is live',
      yes_label: 'Release', no_label: 'Hold',
      yes_reason: 'Every item on the release checklist is done',
    },
    reroll: {
      project: 'dice-game', asker: 'game-agent', kind: 'choice', complexity: 2,
      title: 'Rerolls per turn',
      question: 'How many rerolls should a player get each turn?',
      yes_label: 'Use this',
      yes_reason: 'Playtests felt best with two',
      options: [
        { value: '1', label: 'One', desc: 'Fast, but luck decides most games' },
        { value: '2', label: 'Two', desc: 'A turn takes about 20 seconds' },
        { value: 'free', label: 'No limit', desc: 'Turns can drag on' },
      ],
      predicted: ['2'],
    },
    search: {
      project: 'docs-site', asker: 'docs-agent', urgency: 'low', complexity: 3,
      title: 'Search box on every page',
      question: '• Runs in the browser, no server needed\n• Adds about 80 KB to each page\n\nI will add it to the header. OK?',
      yes_label: 'Add it', no_label: 'Skip',
      yes_reason: 'Search is the most requested docs feature',
    },
  },
  ja: {
    maps: {
      project: 'trail-app', asker: 'app-agent', tag: 'UI', urgency: 'urgent', blocking: true, complexity: 2,
      title: 'オフライン地図を追加',
      question: '・地図の設定にスイッチを足します\n・初期値はオフ、Wi-Fi のみ\n\nこの形で実装します。よいですか？',
      supplement: '・保存した1ルートぶんの地図は約 40 MB です\n・古い地図は30日後に消します\n・オンラインの地図は変えません',
      yes_label: '実装する', no_label: '見送る',
      yes_reason: '「圏外でも地図を見たい」と指示があったため',
    },
    theme: {
      project: 'docs-site', asker: 'docs-agent', complexity: 1,
      title: '説明サイトのダークテーマ',
      question: '・端末の設定に合わせて切り替えます\n・作業は半日ほどです\n\n今週のうちに追加します。よいですか？',
      yes_label: '追加する', no_label: '今はしない',
      yes_reason: '今月、読者2人から要望があったため',
    },
    release: {
      project: 'trail-app', asker: 'app-agent', risk: 'high', complexity: 1,
      title: '1.4.0 をストアに公開',
      question: '・テスト 212 件はすべて成功しました\n・更新履歴も書き終えています\n\n今日 1.4.0 を審査に出します。よいですか？',
      supplement: '・オフライン地図と不具合の修正6件を含みます\n・審査はふつう1〜2日かかります\n・公開した後は取り消せません',
      yes_label: '公開する', no_label: '待つ',
      yes_reason: '公開前の確認項目がすべて済んだため',
    },
    reroll: {
      project: 'dice-game', asker: 'game-agent', kind: 'choice', complexity: 2,
      title: '1ターンの振り直し回数',
      question: '1ターンに何回まで振り直せるようにしますか？',
      yes_label: 'これにする',
      yes_reason: '試遊では2回がいちばん好評だったため',
      options: [
        { value: '1', label: '1回', desc: '早く進むが、運で決まりやすい' },
        { value: '2', label: '2回', desc: '1ターンは20秒ほど' },
        { value: 'free', label: '制限なし', desc: 'ターンが長引きやすい' },
      ],
      predicted: ['2'],
    },
    search: {
      project: 'docs-site', asker: 'docs-agent', urgency: 'low', complexity: 3,
      title: '全ページに検索窓',
      question: '・ブラウザーの中で動き、サーバーは不要です\n・各ページが約 80 KB 増えます\n\nヘッダーに追加します。よいですか？',
      yes_label: '追加する', no_label: '見送る',
      yes_reason: '説明サイトでいちばん要望が多いため',
    },
  },
};

// 一覧の「保留」「回答済み」に並べる、回答の済んだカード
export const ANSWERED = {
  en: [
    [{ project: 'dice-game', asker: 'game-agent', title: 'Sound when dice land', question: 'I will add a short click sound. OK?', yes_label: 'Add it', no_label: 'Skip', yes_reason: 'You liked it in the prototype' },
      { decision: 'approve', method: 'swipe' }],
    [{ project: 'trail-app', asker: 'app-agent', title: 'Share a route as a link', question: 'I will add a Share button to the route page. OK?', yes_label: 'Build it', no_label: 'Skip', yes_reason: 'It was on the roadmap for this month' },
      { decision: 'approve', method: 'sheet', reasons: ['With conditions'], note: 'Links should expire after 7 days' }],
    [{ project: 'docs-site', asker: 'docs-agent', title: 'Move the FAQ to the top menu', question: 'I will move the FAQ link to the top menu. OK?', yes_label: 'Move it', no_label: 'Keep', yes_reason: 'The FAQ is the second most visited page' },
      { decision: 'reject', method: 'swipe' }],
    [{ project: 'dice-game', asker: 'game-agent', title: 'Online leaderboard', question: 'I will add a weekly leaderboard. OK?', yes_label: 'Build it', no_label: 'Skip', yes_reason: 'Players asked how they compare' },
      { decision: 'other', method: 'sheet', reasons: ['On hold'] }],
  ],
  ja: [
    [{ project: 'dice-game', asker: 'game-agent', title: 'サイコロが止まる音', question: '短いクリック音を足します。よいですか？', yes_label: '追加する', no_label: '見送る', yes_reason: '試作で好評だったため' },
      { decision: 'approve', method: 'swipe' }],
    [{ project: 'trail-app', asker: 'app-agent', title: 'ルートをリンクで共有', question: 'ルートの画面に共有ボタンを足します。よいですか？', yes_label: '実装する', no_label: '見送る', yes_reason: '今月の予定に入っていたため' },
      { decision: 'approve', method: 'sheet', reasons: ['条件あり'], note: 'リンクは7日で切れるようにする' }],
    [{ project: 'docs-site', asker: 'docs-agent', title: 'FAQ を上のメニューへ', question: 'FAQ へのリンクを上のメニューに移します。よいですか？', yes_label: '移す', no_label: 'そのまま', yes_reason: 'FAQ は2番目によく読まれているため' },
      { decision: 'reject', method: 'swipe' }],
    [{ project: 'dice-game', asker: 'game-agent', title: 'オンラインの順位表', question: '週ごとの順位表を足します。よいですか？', yes_label: '実装する', no_label: '見送る', yes_reason: '順位を知りたいという声があったため' },
      { decision: 'other', method: 'sheet', reasons: ['保留'] }],
  ],
};

// 通知を外へ送らず、手元で受け取って中身を記録する（ntfy の代わり）
export async function startNtfyCatcher() {
  const received = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = String(req.headers.title ?? '');
    const encoded = /^=\?UTF-8\?B\?(.*)\?=$/.exec(raw);
    received.push({
      title: encoded ? Buffer.from(encoded[1], 'base64').toString('utf8') : raw,
      message: Buffer.concat(chunks).toString('utf8'),
      click: String(req.headers.click ?? ''),
    });
    res.end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { received, url: `http://127.0.0.1:${server.address().port}/demo-topic`, close: () => server.close() };
}

// 一時フォルダにデータを置いてサーバーを起動する（稼働中のサービスや既定のデータには触れない）
export async function startDemo(lang, { seed = true, ntfyUrl = 'http://127.0.0.1:9/unused' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-assets-'));
  const apiKeyFile = path.join(dir, 'api.key');
  fs.writeFileSync(apiKeyFile, 'demo-key\n', { mode: 0o600 });
  const { startApp } = await import(path.join(repo, 'src', 'app.mjs'));
  const app = await startApp({
    dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, lang, ntfyUrl, allowHighRiskSwipe: false,
    auth: 'off', // 素材はログインなしで撮る
  });
  const { store } = app;
  for (const project of PROJECTS[lang]) store.updateProject(project);
  const create = (card) => store.createCard({ guidelines_rev: 1, ...card });
  const cards = {};
  if (seed) {
    for (const [key, card] of Object.entries(CARDS[lang])) cards[key] = create(card);
    for (const [card, answer] of ANSWERED[lang]) {
      const made = create(card);
      store.answer(made.id, { rev: made.rev, ...answer });
    }
    store.updateSettings({ quiet_start: '23:00', quiet_end: '07:00' });
  }
  return {
    app, store, cards, create,
    url: `http://127.0.0.1:${app.webPort}`,
    mcpUrl: `http://127.0.0.1:${app.mcpPort}/mcp`,
    apiKey: 'demo-key',
    async close() {
      await app.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// AI エージェントの代わりに、本物の MCP の口からツールを呼ぶ
export async function connectAgent(demo) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const client = new Client({ name: 'assets-demo', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(demo.mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${demo.apiKey}` } },
  }));
  return {
    async call(name, args) {
      const result = await client.callTool({ name, arguments: args });
      const body = result.structuredContent ?? JSON.parse(result.content[0].text);
      if (result.isError) throw new Error(`${name}: ${JSON.stringify(body)}`);
      return body;
    },
    close: () => client.close(),
  };
}

// カードの本文をつかんで動かす（指の代わり）。離さずに止めたいときは release: false
export async function drag(page, { dx = 0, dy = 0, steps = 12, release = true, pause = 0, frame = page }) {
  const box = await frame.locator('.card.top .card-body').boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height * 0.45;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i += 1) {
    // 動き始めと終わりをゆるやかにする
    const k = (1 - Math.cos((Math.PI * i) / steps)) / 2;
    await page.mouse.move(x + dx * k, y + dy * k);
    await page.waitForTimeout(16);
  }
  if (pause) await page.waitForTimeout(pause);
  if (release) await page.mouse.up();
}
