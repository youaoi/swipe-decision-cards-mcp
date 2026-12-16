// 表紙・画面一覧・流れ図の HTML。アプリの画面は stills.mjs が撮った本物の画像を埋め込む。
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
};
const arrow = (direction, size = 24) => `<svg class="arrow" width="${size}" height="${size}" viewBox="0 0 24 24">${ICONS[direction]}</svg>`;

// ---- 表紙（1600×900） ----

const COVER = {
  en: {
    headline: ['Agents queue', 'their questions.', 'You swipe.'],
    sub: 'An MCP server with a small web app. Your agents keep working, and you answer from your phone when you have a minute.',
    gestures: ['Reject', 'Details', 'Approve'],
  },
  ja: {
    headline: ['AI は判断を', 'カードに溜める。', '人はスワイプで答える。'],
    sub: 'MCP サーバーと小さな Web アプリ。AI は作業を止めずに進め、人は空いた時間にスマートフォンで答えます。',
    gestures: ['否認', '詳細', '承認'],
  },
};

export function coverPage(lang, shots) {
  const text = COVER[lang];
  const gesture = (direction, color, label) =>
    `<li><span class="dot" style="background:${color}">${arrow(direction, 30)}</span>${esc(label)}</li>`;
  return page(1600, 900, `
body { background: ${COLORS.ink}; color: #fff; position: relative; }
.copy { position: absolute; left: 100px; top: 0; bottom: 0; width: 740px; display: flex; flex-direction: column; justify-content: center; }
.name { font-size: 30px; color: #b3a5f5; letter-spacing: -.01em; }
h1 { margin-top: 26px; font-size: ${lang === 'ja' ? 66 : 82}px; line-height: 1.14; font-weight: 800; letter-spacing: ${lang === 'ja' ? '0' : '-.02em'}; }
h1 span { display: block; white-space: nowrap; }
h1 span:last-child { color: #5fd3a2; }
.sub { margin-top: 30px; max-width: 640px; font-size: 27px; line-height: 1.5; color: #c6c2d3; }
ul { margin-top: 44px; display: flex; gap: 38px; list-style: none; font-size: 30px; font-weight: 700; }
li { display: flex; align-items: center; gap: 14px; }
.dot { width: 54px; height: 54px; border-radius: 50%; display: grid; place-items: center; color: #fff; }
.phone { position: absolute; width: 338px; box-shadow: 0 30px 60px rgba(0, 0, 0, .5); }
.phone.back { left: 858px; top: 160px; }
.phone.front { left: 1190px; top: 52px; width: 366px; }
`, `
<div class="copy">
  <p class="name mono">swipe-decision-cards-mcp</p>
  <h1>${text.headline.map((line) => `<span>${esc(line)}</span>`).join('')}</h1>
  <p class="sub">${esc(text.sub)}</p>
  <ul>
    ${gesture('left', COLORS.no, text.gestures[0])}
    ${gesture('up', COLORS.other, text.gestures[1])}
    ${gesture('right', COLORS.yes, text.gestures[2])}
  </ul>
</div>
<div class="phone back"><img src="${shots.deck}"></div>
<div class="phone front"><img src="${shots.right}"></div>
`, lang);
}

// ---- 画面一覧（幅 1200 の 3 列 × 2 段） ----

const SCREENS = {
  en: [
    ['deck', 'The deck', 'One card, one decision. The box at the bottom says what Yes means and why the agent expects it.'],
    ['right', 'Swiping', 'The card is covered by the color and label of the choice. Move back to cancel.'],
    ['locked', 'High-risk cards', 'They cannot be approved by a swipe. Swiping right opens the details instead.'],
    ['sheet', 'Details and reasons', 'Approve with conditions, reject with a reason, send it back or put it on hold.'],
    ['list', 'List', 'Waiting, on hold and answered cards. An answer can be changed later.'],
    ['settings', 'Settings', 'Per project: pause, color, notifications, digest interval, and guidelines for the AI.'],
  ],
  ja: [
    ['deck', 'カードの束', '1枚に判断を1つ。下の枠に、Yes の意味と、AI がそう予想した理由が出ます。'],
    ['right', 'スワイプ中', '選ぶ回答の色とボタン名がカードを覆います。指を戻せば中止できます。'],
    ['locked', '重要なカード', 'スワイプでは承認できません。右にスワイプすると詳細が開きます。'],
    ['sheet', '詳細と理由', '条件つきの承認、理由つきの否認、差し戻し、保留を選べます。'],
    ['list', '一覧', '待ち・保留・回答済みのカード。回答は後から変えられます。'],
    ['settings', '設定', 'プロジェクトごとに、一時停止、色、通知、まとめ通知の間隔、AI への指示を変えられます。'],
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
      ['The agent reads the answer', 'An answer becomes final after 5 seconds, so a slip of the thumb can be undone.'],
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
      ['AI が回答を読む', '回答は5秒後に確定します。それまでは取り消せます。'],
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
