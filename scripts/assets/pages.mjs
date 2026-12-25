// 表紙・画面一覧・流れ図の HTML。アプリの画面は stills.mjs が撮った本物の画像を埋め込む。
import fs from 'node:fs';
import path from 'node:path';
import { assetsDir, here } from './lib.mjs';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// アプリと同じ色（src/web/styles.css）
export const COLORS = { ink: '#16141d', paper: '#f3f1ec', text: '#21262e', muted: '#5d6470', yes: '#129e68', no: '#f3485b', other: '#1786ff', accent: '#6d4ad9' };

const BASE = `
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: -apple-system, 'Hiragino Sans', 'Noto Sans JP', sans-serif; -webkit-font-smoothing: antialiased; }
code, pre, .mono { font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace; }
.phone { background: #0c0b10; border-radius: 40px; padding: 9px; box-shadow: 0 24px 50px rgba(10, 8, 20, .28); }
.phone img { display: block; width: 100%; border-radius: 31px; }
svg.arrow { fill: none; stroke: currentColor; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
`;

const page = (width, height, css, body, lang) => `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><style>${BASE}
html, body { width: ${width}px; ${height ? `height: ${height}px; overflow: hidden;` : ''} }
${css}</style></head><body>${body}</body></html>`;

const ICONS = {
  right: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  left: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  zoom: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2M11 8v6M8 11h6"/>',
};
const arrow = (direction, size = 24) => `<svg class="arrow" width="${size}" height="${size}" viewBox="0 0 24 24">${ICONS[direction]}</svg>`;

// ---- 表紙（1600×900。共有画像は同じ構図を 1600×800 で描いて縮める） ----

const COVER = {
  en: {
    headline: ["Don't stop the AI.", 'Swipe to decide', 'in spare moments.'],
    sub: 'An MCP server with a small web app. Agents queue decisions as cards, and you answer from your phone when you have a minute.',
    gestures: ['Reject', 'Details', 'Approve', 'Compare'],
    kinds: ['Yes / No', 'Choice', 'Media compare', 'Command', 'Diff', 'Number', 'Date', 'Ranking'],
    setup: 'Recommended setup',
    steps: [
      ['AI agent', 'Creates a card over MCP when it needs your call'],
      ['Card server', 'Runs on your computer and listens on 127.0.0.1 only'],
      ['Push notification', 'ntfy, Discord or webhook. Slack can answer, too'],
      ['Private access', 'Tailscale keeps the screen to your own devices'],
      ['Passkey and swipe', 'Log in with Face ID or Touch ID, then answer'],
    ],
  },
  ja: {
    headline: ['AIを止めないで', '〜判断は親指で スキマ時間に〜'],
    sub: 'MCP サーバーと小さな Web アプリ。AI は判断事項をカードに溜め、人は空いた時間にスマートフォンで答えます。',
    gestures: ['否認', '詳細', '承認', '比較'],
    kinds: ['はい／いいえ', '選択', '画像・動画・音声の比較', 'コマンド', 'diff', '数値', '日時', '順位'],
    setup: 'おすすめの構成',
    steps: [
      ['AI エージェント', '判断が必要になったら MCP でカードを作る'],
      ['カードサーバー', '自分の PC で常駐。待ち受けは 127.0.0.1 だけ'],
      ['プッシュ通知', 'ntfy・Discord などに通知。Slack は回答も'],
      ['安全な接続', '画面は Tailscale 内の自分の端末からだけ'],
      ['スワイプで回答', 'パスキー（Face ID / Touch ID）でログイン'],
    ],
  },
};

// 構成の各段に出すロゴ（Simple Icons の SVG は単色なので、ここで色を付ける）
const STEP_ICONS = [
  [['modelcontextprotocol', '#111111']],
  [['app'], ['sqlite', '#003b57', 'small']],
  [['ntfy', '#317f6f'], ['slack', '#4a154b', 'small'], ['discord', '#5865f2', 'small'], ['json', null, 'small']],
  [['tailscale', '#242424']],
  [['passkey']],
];

// ロゴのないもの：汎用の Webhook と、パスキー（指紋）
const MARKS = {
  json: '<em class="mono">{ }</em>',
  passkey: `<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="${COLORS.accent}" stroke-width="1.8" stroke-linecap="round">
<path d="M4.5 6.5a10 10 0 0 1 15 0"/><path d="M3.5 13a8.5 8.5 0 0 1 17 0v2"/><path d="M6.8 18.5c-.3-1.8-.3-3.6-.3-5.5a5.5 5.5 0 0 1 11 0v1.5c0 2 .1 3.4-.4 4.5"/>
<path d="M9.5 20.8c-.4-2.5-.5-5-.5-7.8a3 3 0 0 1 6 0c0 3.2 0 5.5-.8 8"/><path d="M12 13c0 3 0 6-.4 8.5"/></svg>`,
};

function logo(name, color) {
  if (MARKS[name]) return MARKS[name];
  const file = name === 'app' ? path.join(assetsDir, 'icon.svg') : path.join(here, 'icons', `${name}.svg`);
  const svg = fs.readFileSync(file, 'utf8');
  const tinted = color ? svg.replace('<svg ', `<svg fill="${color}" `) : svg;
  return `<img class="${name}" src="data:image/svg+xml;base64,${Buffer.from(tinted).toString('base64')}" alt="">`;
}

export function coverPage(lang, shots, height = 900) {
  const text = COVER[lang];
  const gesture = (direction, color, label) =>
    `<li><span class="dot" style="background:${color}">${arrow(direction, 26)}</span>${esc(label)}</li>`;
  const step = ([title, body], i) => `<li>
    <div class="icons">${STEP_ICONS[i].map(([name, color, size = '']) => `<i class="${size}">${logo(name, color)}</i>`).join('')}</div>
    <b>${esc(title)}</b><span>${esc(body)}</span></li>`;
  // 共有画像（高さ 800）は、上下の余白を残せるように段を詰める
  const compact = height < 900;
  return page(1600, height, `
body { word-break: auto-phrase; background: ${COLORS.ink}; color: #fff; display: flex; flex-direction: column; justify-content: center; }
.top { position: relative; height: ${compact ? 490 : 510}px; flex: none; }
.copy { position: absolute; left: 90px; top: 0; bottom: 0; width: 720px; display: flex; flex-direction: column; justify-content: center; }
.brand { display: flex; align-items: center; gap: 12px; }
.brand i { width: 46px; height: 46px; border-radius: 12px; background: #fff; display: grid; place-items: center; }
.brand img { width: 32px; height: 32px; }
.brand img.app { width: 46px; height: 46px; }
.name { margin-left: 6px; font-size: 27px; color: #b3a5f5; letter-spacing: -.01em; }
h1 { margin-top: 14px; font-size: ${lang === 'ja' ? 76 : 60}px; line-height: 1.17; font-weight: 800; letter-spacing: ${lang === 'ja' ? '-.01em' : '-.02em'}; }
h1 span { display: block; white-space: nowrap; }
h1 span:last-child { color: #5fd3a2; ${lang === 'ja' ? 'margin-top: 12px; font-size: 40px; line-height: 1.3; letter-spacing: -.01em;' : ''} }
.sub { margin-top: 14px; max-width: 630px; font-size: ${lang === 'ja' ? 21 : 23}px; line-height: 1.55; color: #c6c2d3; }
.gestures { margin-top: 20px; display: flex; gap: 24px; list-style: none; font-size: 22px; font-weight: 700; }
.gestures li { display: flex; align-items: center; gap: 10px; white-space: nowrap; }
.kinds { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 18px; max-width: 720px; list-style: none; }
.kinds li { font-size: 14px; padding: 5px 10px; border: 1px solid #47415c; border-radius: 99px; color: #d8d5e4; white-space: nowrap; }
.dot { width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center; color: #fff; }
.phone { position: absolute; padding: 7px; border-radius: 32px; box-shadow: 0 30px 60px rgba(0, 0, 0, .5); }
.phone img { border-radius: 25px; }
.phone.back { left: 816px; top: ${compact ? 48 : 64}px; width: 220px; }
.phone.mid { left: 1054px; top: ${compact ? 24 : 34}px; width: 228px; }
.phone.front { left: 1300px; top: ${compact ? 2 : 6}px; width: 238px; }
.setup { margin: ${compact ? 18 : 26}px 70px 0; }
.setup h2 { font-size: 19px; font-weight: 700; color: #b3a5f5; margin: 0 0 14px 20px; }
.setup ol { display: flex; gap: 34px; list-style: none; }
.setup li { position: relative; flex: 1; height: 184px; border: 1px solid #353045; border-radius: 18px; background: #201d2a; padding: 20px 20px 0; }
.setup li:not(:last-child)::after { content: ''; position: absolute; right: -23px; top: 84px; width: 11px; height: 11px; border-top: 3px solid #8b6cf0; border-right: 3px solid #8b6cf0; transform: rotate(45deg); }
.icons { display: flex; align-items: flex-end; gap: 8px; }
.icons i { width: 54px; height: 54px; border-radius: 13px; background: #fff; display: grid; place-items: center; overflow: hidden; }
.icons img { width: 34px; height: 34px; }
.icons img.app { width: 54px; height: 54px; }
.icons i.small { width: 36px; height: 36px; border-radius: 9px; }
.icons i.small img { width: 22px; height: 22px; }
.icons em { font-style: normal; font-size: 13px; font-weight: 700; color: ${COLORS.text}; white-space: nowrap; }
.setup b { display: block; margin-top: 16px; font-size: ${lang === 'ja' ? 19 : 21}px; white-space: nowrap; }
.setup li > span { display: block; margin-top: 7px; font-size: ${lang === 'ja' ? 14 : 15}px; line-height: 1.5; color: #b0abc0; }
`, `
<div class="top">
  <div class="copy">
    <div class="brand">${logo('app')}<i>${logo('modelcontextprotocol', '#111111')}</i><p class="name mono">swipe-decision-cards-mcp</p></div>
    <h1>${text.headline.map((line) => `<span>${esc(line)}</span>`).join('')}</h1>
    <p class="sub">${esc(text.sub)}</p>
    <ul class="gestures">
      ${gesture('left', COLORS.no, text.gestures[0])}
      ${gesture('up', COLORS.other, text.gestures[1])}
      ${gesture('right', COLORS.yes, text.gestures[2])}
      ${gesture('zoom', COLORS.accent, text.gestures[3])}
    </ul>
    <ul class="kinds">${text.kinds.map((kind) => `<li>${esc(kind)}</li>`).join('')}</ul>
  </div>
  <div class="phone back"><img src="${shots.swipe}"></div>
  <div class="phone mid"><img src="${shots.video}"></div>
  <div class="phone front"><img src="${shots.audio}"></div>
</div>
<div class="setup"><h2>${esc(text.setup)}</h2><ol>${text.steps.map(step).join('')}</ol></div>
`, lang);
}

// ---- 画面一覧（幅 1200 の 3 列 × 2 段） ----

const SCREENS = {
  en: [
    ['deck', 'The deck', 'One card, one decision. It says what Yes means and why the agent expects it.'],
    ['right', 'Swipe to answer', 'The card shows your choice in color. Move back to cancel.'],
    ['sheet', 'Add conditions', 'Approve with conditions, reject with a reason, send it back or put it on hold.'],
    ['command', 'Check a command', 'See the exact command. Risky parts are marked and cannot be approved by a swipe.'],
    ['diff', 'Review a diff', 'Read the change on your phone and comment on single lines.'],
    ['video', 'Compare videos', 'Play two candidates in sync and move the divider. Images work too.'],
    ['audio', 'Compare sounds', 'Switch between waveforms without losing your place.'],
    ['list', 'Read receipts', 'See which answers the agent has read. An answer can be changed later.'],
    ['settings', 'Settings', 'Per project: pause, color, notifications and guidelines for the AI.'],
  ],
  ja: [
    ['deck', 'カードの束', '1枚に判断を1つ。Yes の意味と、AI がそう予想した理由が出ます。'],
    ['right', 'スワイプで回答', '選ぶ回答が色で出ます。指を戻せば中止できます。'],
    ['sheet', '条件をつける', '条件つきの承認、理由つきの否認、差し戻し、保留を選べます。'],
    ['command', 'コマンドの確認', '実行するコマンドがそのまま出ます。危ない操作には印がつき、スワイプでは承認できません。'],
    ['diff', 'diff のレビュー', '変更をスマホで読み、行ごとにコメントできます。'],
    ['video', '動画の比較', '2つの候補を同時に再生し、境目を動かして見比べます。画像もできます。'],
    ['audio', '音声の聴き比べ', '波形を見ながら、再生位置を保ったまま切り替えます。'],
    ['list', '既読の確認', 'AI が回答を読んだかがわかります。回答は後から変えられます。'],
    ['settings', '設定', 'プロジェクトごとに、一時停止、色、通知、AI への指示を変えられます。'],
  ],
};

export function screensPage(lang, shots) {
  return page(1200, 0, `
body { background: ${COLORS.paper}; color: ${COLORS.text}; padding: 44px 36px 40px; }
.grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 44px 36px; }
figure { display: flex; flex-direction: column; align-items: center; }
.phone { width: 340px; box-shadow: 0 16px 34px rgba(30, 25, 50, .2); }
figcaption { width: 340px; margin-top: 20px; }
figcaption strong { display: flex; align-items: center; gap: 10px; font-size: 23px; }
figcaption b { flex: none; width: 32px; height: 32px; border-radius: 50%; background: ${COLORS.text}; color: #fff; font-size: 18px; display: grid; place-items: center; }
figcaption p { margin-top: 8px; font-size: 18px; line-height: 1.5; color: ${COLORS.muted}; }
`, `<div class="grid">${SCREENS[lang].map(([shot, title, note], i) => `
<figure>
  <div class="phone"><img src="${shots[shot]}"></div>
  <figcaption><strong><b>${i + 1}</b>${esc(title)}</strong><p>${esc(note)}</p></figcaption>
</figure>`).join('')}</div>`, lang);
}

// ---- 流れ図（幅 1200。上段が AI、下段が人） ----

const FLOW = {
  en: {
    lanes: ['AI agent', 'You'],
    steps: [
      ['The agent creates a card', 'It words the question so that Yes is the answer it expects, then goes on with other work.'],
      ['You get a notification', 'Urgent cards notify at once. The rest arrive together every 30 minutes. Tapping opens the card.'],
      ['You swipe', 'Right to approve, left to reject, up for details and an answer with a reason.'],
      ['The agent reads the answer', 'An answer is final after 5 seconds. Once the agent reads it, your screen shows it as read.'],
    ],
    via: 'via ntfy',
    now: 'now',
  },
  ja: {
    lanes: ['AI エージェント', 'あなた'],
    steps: [
      ['AI がカードを作る', '予想どおりの回答が Yes になるように質問を書き、ほかの作業を続けます。'],
      ['通知が届く', '緊急のカードはすぐ、それ以外は30分ごとにまとめて届きます。押すとカードが開きます。'],
      ['スワイプする', '右で承認、左で否認、上で詳細と理由つきの回答。'],
      ['AI が回答を読む', '回答は5秒後に確定します。AI が読むと、画面に既読がつきます。'],
    ],
    via: 'ntfy で届く',
    now: '今',
  },
};

// facts は stills.mjs が実際に動かして得た値（作ったカード、届いた通知、読んだ回答）
export function flowPage(lang, shots, facts) {
  const text = FLOW[lang];
  const key = (name) => `<span class="k">${name}</span>`;
  const str = (value) => `<span class="s">"${esc(value)}"</span>`;
  const { card, notification, verdict } = facts;
  const question = card.question.split('\n').at(-1);
  const create = [
    'create_card({',
    `  ${key('title')}: ${str(card.title)},`,
    `  ${key('question')}: ${str(`… ${question}`)},`,
    `  ${key('yes_label')}: ${str(card.yes_label)}, ${key('no_label')}: ${str(card.no_label)},`,
    `  ${key('urgency')}: ${str(card.urgency)}`,
    '})',
  ].join('\n');
  const read = [
    `get_card({ ${key('card_id')}: ${str(card.id)} })`,
    `<span class="c">→</span> ${key('status')}: ${str(facts.status)}`,
    `  ${key('verdict')}: {`,
    `    ${key('approved')}: <span class="v">${verdict.approved}</span>,`,
    `    ${key('has_conditions')}: <span class="v">${verdict.has_conditions}</span>`,
    '  }',
  ].join('\n');
  const step = (i, lane, visual) => `
<section class="step">
  <p class="lane"><i style="background:${lane ? COLORS.yes : COLORS.accent}"></i>${esc(text.lanes[lane])}</p>
  <h2><b>${i + 1}</b>${esc(text.steps[i][0])}</h2>
  ${visual}
  <p class="note">${esc(text.steps[i][1])}</p>
</section>`;
  return page(1200, 0, `
body { background: ${COLORS.paper}; color: ${COLORS.text}; padding: 36px 40px 40px; }
.lane { font-size: 18px; font-weight: 700; color: #5d6470; display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
.lane i { width: 12px; height: 12px; border-radius: 50%; }
.row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 72px; }
.row + .row { margin-top: 74px; }
.step { position: relative; background: #fff; border: 1px solid #dcd8cf; border-radius: 20px; padding: 22px 24px 20px; display: flex; flex-direction: column; }
h2 { display: flex; align-items: center; gap: 12px; font-size: 25px; }
h2 b { flex: none; width: 36px; height: 36px; border-radius: 50%; background: ${COLORS.text}; color: #fff; font-size: 20px; display: grid; place-items: center; }
.note { margin-top: auto; padding-top: 14px; font-size: 18px; line-height: 1.5; color: ${COLORS.muted}; }
pre { margin-top: 16px; background: ${COLORS.ink}; color: #e8e6f0; border-radius: 12px; padding: 16px 18px; font-size: 16px; line-height: 1.6; white-space: pre; overflow: hidden; }
pre .k { color: #b3a5f5; } pre .s { color: #8fe0b8; } pre .v { color: #ffb86b; } pre .c { color: #8d889c; }
.push { margin-top: 16px; background: #ecebf0; border-radius: 18px; padding: 16px 18px; display: grid; grid-template-columns: 44px 1fr; gap: 4px 14px; }
.push .app { grid-row: span 3; width: 44px; height: 44px; border-radius: 11px; background: ${COLORS.text}; color: #fff; display: grid; place-items: center; }
.push small { font-size: 15px; color: ${COLORS.muted}; display: flex; justify-content: space-between; }
.push strong { font-size: 19px; line-height: 1.35; }
.push p { font-size: 17px; line-height: 1.45; color: #3d434c; }
.crop { margin-top: 16px; height: 262px; border-radius: 12px; overflow: hidden; background: #f0f2f4; border: 1px solid #dcd8cf; }
.crop img { display: block; width: 340px; margin: -156px auto 0; }
.link { position: absolute; color: ${COLORS.text}; display: grid; place-items: center; }
.link.down { left: 50%; top: 100%; height: 74px; transform: translateX(-50%); }
.link.side { left: 100%; top: 50%; width: 72px; transform: translateY(-50%); }
.link.up { left: 50%; bottom: 100%; height: 74px; transform: translateX(-50%); }
`, `
<div class="row">
  ${step(0, 0, `<pre>${create}</pre><span class="link down">${arrow('down', 44)}</span>`)}
  ${step(3, 0, `<pre>${read}</pre>`)}
</div>
<div class="row">
  ${step(1, 1, `
  <div class="push">
    <span class="app">${'<svg class="arrow" width="26" height="26" viewBox="0 0 24 24"><path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7 2.5 7h-17S6 15 6 9M10 20a2.2 2.2 0 0 0 4 0"/></svg>'}</span>
    <small><span>${esc(text.via)}</span><span>${esc(text.now)}</span></small>
    <strong>${esc(notification.title)}</strong>
    <p>${esc(notification.message.replace(/\n+/g, ' '))}</p>
  </div><span class="link side">${arrow('right', 44)}</span>`)}
  ${step(2, 1, `<div class="crop"><img src="${shots.right}"></div><span class="link up">${arrow('up', 44)}</span>`)}
</div>`, lang);
}
