// 回答画面。カードの内容は AI が書くので、すべて textContent で描く（innerHTML は使わない）。
import { LANGUAGES, matchLanguage, translator } from '/i18n.js';
import { actionChallenge, createPasskey, getPasskey, supported } from '/passkey.js';
import { attachSwipe, playSwipe, settle } from '/swipe.js';
import { openViewer } from '/viewer.js';
import { openCompareAudio } from '/audio.js';
import { openEmbedViewer } from '/embed-viewer.js';
import { parseEmbed } from '/embeds.js';
import { guardPageZoom } from '/zoom.js';
import { detectDanger, markParts, visible } from '/danger.js';
import { fileStates, parseDiff } from '/diff.js';
import {
  VALUE_KINDS, commandWarnings, constraintTexts, dateTimeProblem, dateTimeText, needsDetail, needsHighRole, numberText, parseNumber, sheetOnly, titleText, valueText,
} from '/kinds.js';

const $ = (id) => document.getElementById(id);

let t;
// 読み込み前はブラウザの言語、読み込んだ後はサーバーで選んでいる言語で表示する
function setLanguage(code) {
  if (code === state.lang) return false;
  state.lang = code;
  t = translator(code);
  document.documentElement.lang = code;
  document.title = t('appName');
  $('nav').setAttribute('aria-label', t('navLabel'));
  return true;
}

const state = {
  projects: [],
  cards: [],
  view: 'deck',
  project: null,
  asker: '',
  complexity: '',
  listTab: 'waiting',
  topId: null, // 表示中のカードは、新しいカードが届いても入れ替えない
  focusId: null,
  page: { id: null, rev: 0, n: 0 },
  choice: new Map(),
  comments: new Map(), // 差分カードの行コメントの下書き（カードID:版 ごと）
  images: new Map(), // 回答に添える画像の下書き（カードIDごとの { rev, list }）。空の list は「全部外した」
  uploading: new Map(), // 送っている途中の画像の枚数（カードIDごと）
  pending: new Set(),
  clipped: new Set(), // 本文が入りきらないカード（カードID:版）
  read: new Set(), // 本文の全体を表示したカード（カードID:版）
  refreshing: false,
  refreshStarted: 0,
  nudging: false,
  clockSkew: 0, // サーバーの時刻との差（ミリ秒）
  push: [], // サーバーに登録されている購読（id・端末名・通常カードの受け方）
  pushId: null, // この端末の購読の id
  undo: [],
  dragging: false,
  sheet: null,
  rendered: '',
  loaded: false,
  lang: null,
  settings: { quiet_start: '', quiet_end: '', language: '', wait_command: true, notify_idle: false, digest_minutes: 30, digest_offset: 0 },
  server: {},
  open: new Set(), // 設定画面で開いているプロジェクト
  drafts: new Map(), // 保存していない入力
  pressing: false,
  login: null, // ログインが必要なときの情報
  requests: [], // 承認待ちの設定変更
  devices: [],
  notices: [],
  nonce: null, // strict の確認に使う一度きりの値
  code: null, // この画面で出した登録コード
  linkedCode: null, // QR コードから開いたときの登録コード
  me: null, // Slack ログインのときの、自分の名前と役割（それ以外は null）
  slackTicket: null, // Slack から戻ってきたときの引換券
  slackError: null,
};

const TOKEN = 'cards.session';
const THEME = 'cards.theme';
const THEMES = ['auto', 'light', 'dark'];
const TEXT_SIZE = 'cards.textSize';
const TEXT_SIZES = ['normal', 'large', 'xlarge'];
const strict = () => state.server.auth === 'strict';

const darkMedia = matchMedia('(prefers-color-scheme: dark)');
const loadTheme = () => {
  try {
    const saved = localStorage.getItem(THEME);
    return THEMES.includes(saved) ? saved : 'auto';
  } catch {
    return 'auto';
  }
};
state.theme = loadTheme();
const effectiveTheme = () => (state.theme === 'auto' ? (darkMedia.matches ? 'dark' : 'light') : state.theme);

let themeTimer;
function applyTheme(animate = false) {
  const root = document.documentElement;
  if (animate && !reducedMotion()) {
    root.classList.add('theme-switching');
    clearTimeout(themeTimer);
    themeTimer = setTimeout(() => root.classList.remove('theme-switching'), 260);
  }
  if (state.theme === 'auto') root.removeAttribute('data-theme');
  else root.dataset.theme = state.theme;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', state.theme === 'auto' ? 'light dark' : state.theme);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', effectiveTheme() === 'dark' ? '#111418' : '#f0f2f4');
}

// 設定画面の見た目だけをその場で更新し、スイッチとチェックのアニメを途切れさせない
function syncAppearanceUi() {
  const active = effectiveTheme();
  for (const mode of ['light', 'dark']) {
    document.querySelector(`[data-key="theme-${mode}"]`)?.setAttribute('aria-checked', String(active === mode));
  }
  document.querySelector('[data-key="theme-auto"]')?.setAttribute('aria-checked', String(state.theme === 'auto'));
}

function setTheme(mode) {
  if (!THEMES.includes(mode) || state.theme === mode) return;
  state.theme = mode;
  try {
    localStorage.setItem(THEME, mode);
  } catch {
    // プライベートモード等で保存できなくても表示は切り替える
  }
  applyTheme(true);
  syncAppearanceUi();
}
applyTheme();

const loadTextSize = () => {
  try {
    const saved = localStorage.getItem(TEXT_SIZE);
    return TEXT_SIZES.includes(saved) ? saved : 'normal';
  } catch {
    return 'normal';
  }
};
function setTextSize(size) {
  state.textSize = size;
  try {
    localStorage.setItem(TEXT_SIZE, size);
  } catch {
    // 保存できなくても、この画面では切り替える
  }
  document.documentElement.dataset.textSize = size;
  for (const el of document.querySelectorAll('[data-size]')) el.setAttribute('aria-checked', String(el.dataset.size === size));
}
state.textSize = loadTextSize();
document.documentElement.dataset.textSize = state.textSize;

const DECISIONS = ['approve', 'reject', 'other'];
const RANK = { urgent: 0, normal: 1, low: 2 };

// ---- DOM ----

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'accent') applyAccent(el, value);
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== ''));
  return el;
}

function applyAccent(el, color) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  el.style.setProperty('--accent', color);
  el.style.setProperty('--on-accent', r * 0.299 + g * 0.587 + b * 0.114 > 160 ? '#111418' : '#ffffff');
  el.classList.add('accented');
}

const ICONS = {
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  cross: 'M6 6l12 12M18 6 6 18',
  up: 'M5 15l7-7 7 7',
  check: 'M4 12.5l5 5L20 6.5',
  cards: 'M8 8h12v12H8zM16 4H4v12',
  list: 'M9 6h12M9 12h12M9 18h12M3.5 6h.01M3.5 12h.01M3.5 18h.01',
  settings: 'M10.3 4.6L10.6 2.1L13.4 2.1L13.7 4.6L16.0 5.6L18.0 4.0L20.0 6.0L18.4 8.0L19.4 10.3L21.9 10.6L21.9 13.4L19.4 13.7L18.4 16.0L20.0 18.0L18.0 20.0L16.0 18.4L13.7 19.4L13.4 21.9L10.6 21.9L10.3 19.4L8.0 18.4L6.0 20.0L4.0 18.0L5.6 16.0L4.6 13.7L2.1 13.4L2.1 10.6L4.6 10.3L5.6 8.0L4.0 6.0L6.0 4.0L8.0 5.6zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  down: 'M5 9l7 7 7-7',
  grip: 'M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5z',
  alert: 'M12 3 2 20h20zM12 10v4M12 17h.01',
  clip: 'M21 11.5 12.5 20a5 5 0 0 1-7-7L14 4.5a3.5 3.5 0 0 1 5 5L10.5 18a2 2 0 0 1-3-3L15 7.5',
  file: 'M14 3H6v18h12V7zM14 3v4h4',
  refresh: 'M21 12a9 9 0 1 1-2.64-6.36L21 8M21 3v5h-5',
  info: 'M12 11v6M12 7h.01M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20',
  play: 'M7 5l12 7-12 7z',
  pause: 'M8 5v14M16 5v14',
  zoom: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4.2-4.2M11 8v6M8 11h6',
};

function icon(name, cls) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

const chip = (label, cls = '') => h('span', { class: `chip ${cls}` }, label);
const fileUrl = (card, attachment) => attachment.url ?? `/files/${card.project}/${attachment.id}`;
const attachmentOf = (card, id) => (id ? card.attachments.find((a) => a.id === id) ?? null : null);
const attachmentUrl = (card, id) => {
  const att = attachmentOf(card, id);
  return att ? fileUrl(card, att) : null;
};
const isBlindHidden = (card) => Boolean(card.kind === 'compare' && card.blind && card.status === 'open');
// 候補を並べる形で出すか。埋め込みだけの候補も並べるが、本文があれば文章の比較にする（差分も出すため）
const compareHasImages = (card) => card.kind === 'compare'
  && (card.options.some((o) => isVisual(attachmentOf(card, o.attachment_id)))
    || (card.options.some((o) => o.embed_url) && !card.options.some((o) => o.detail)));
// 画像か動画（拡大画面で見比べられるもの）
const isVisual = (attachment) => attachment?.kind === 'image' || attachment?.kind === 'video';
// 一覧の小さい表示。動画は最初の場面を出す
const thumbOf = (card, id, alt) => (attachmentOf(card, id)?.kind === 'video'
  ? h('video', { src: `${attachmentUrl(card, id)}#t=0.1`, 'aria-label': alt, preload: 'metadata', muted: true, playsinline: true, disablepictureinpicture: true })
  : h('img', { src: attachmentUrl(card, id), alt, draggable: 'false' }));
// 比較の候補と参照のうち、音声のもの
const audioTracks = (card) => (card.kind !== 'compare' ? [] : [
  ...card.options.map((o) => ({ option: o, label: o.label, badge: o.badge, value: o.value })),
  ...(card.references ?? []).map((r) => ({ option: r, label: r.label })),
]).flatMap(({ option, ...track }) => (attachmentOf(card, option.attachment_id)?.kind === 'audio'
  ? [{ ...track, url: attachmentUrl(card, option.attachment_id) }] : []));
// カードの埋め込みの数（添付、比較の候補と参照）
const embedCount = (card) => (card.embeds?.length ?? 0)
  + [...(card.options ?? []), ...(card.references ?? [])].filter((o) => o.embed_url).length;
// 比較の候補と参照のうち、埋め込みのもの
const embedItems = (card) => [
  ...card.options.map((o) => ({ url: o.embed_url, label: o.label, badge: o.badge, value: o.value })),
  ...(card.references ?? []).map((r) => ({ url: r.embed_url, label: r.label })),
].flatMap(({ url, ...item }) => {
  const found = url && parseEmbed(url);
  return found ? [{ ...item, ...found }] : [];
});
// 埋め込みを表示するボタンと、アプリで開くリンク。サーバーで無効なときと短縮リンクは、リンクだけ
const embedLinks = (items, open) => items.map((item, i) => h('div', { class: 'embed-row' },
  h('span', { class: 'chip' }, item.service),
  h('span', { class: 'embed-label' }, item.label),
  state.server?.embeds_available && item.src && h('button', { class: 'chip-btn', type: 'button', onclick: () => open(i) }, t('embed.show')),
  h('a', { class: 'embed-open', href: item.url, target: '_blank', rel: 'noopener noreferrer' }, t('embed.open'))));
const projectOf = (slug) => state.projects.find((p) => p.slug === slug);
const cardById = (id) => state.cards.find((c) => c.id === id);
// 一時停止中のプロジェクトのカードは、束にも一覧にも出さない
const activeCards = () => state.cards.filter((c) => !projectOf(c.project)?.paused);
const askerText = (card) => (card.source ? t('asker', { asker: card.asker, source: card.source }) : card.asker);
const needsSheet = (card) => card.kind === 'compare' || sheetOnly(card)
  || (card.risk === 'high' && !projectOf(card.project).allow_swipe_high_risk);
// Slack ログインでは、重要カードと危険な command を承認できるのは重要承認者と管理者だけ（サーバーも確かめる）
const canApprove = (card) => !state.me || state.me.admin || !needsHighRole(card) || ['admin', 'high'].includes(state.me.roles[card.project]);
// 重要カードは、否認や差し戻しも重要承認者と管理者だけ
const canAnswer = (card) => card.risk !== 'high' || canApprove(card);
// 承認できない理由。危険な command は、重要カードでなくても重要承認者が要る
const deniedKey = (card) => (card.risk === 'high' ? 'slack.notAllowedHigh' : 'auth.slack.dangerDenied');
// 詳細で承認する理由
const guardKey = (card) => (card.kind === 'diff' ? 'guard.diff' : needsDetail(card) ? 'guard.command' : 'guard');
const isPick = (card) => card.kind === 'choice' || card.kind === 'compare';
// 回答に値を含む種類
const hasSelected = (card) => isPick(card) || VALUE_KINDS.includes(card.kind);
const pickedText = (card, values) => {
  if (isPick(card)) return optionLabels(card, values);
  return VALUE_KINDS.includes(card.kind) ? valueText(card, values, state.lang) : card.yes_label;
};
const selectedOf = (card) => state.choice.get(card.id) ?? card.predicted ?? [];
const optionLabels = (card, values) => values.map((v) => card.options.find((o) => o.value === v)?.label ?? v).join(t('listSeparator'));
const yesLabel = (card) => (card.kind === 'choice' ? optionLabels(card, selectedOf(card)) || card.yes_label : card.yes_label);
const dateText = (iso) => new Date(iso).toLocaleString(state.lang, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function verdictTone(card) {
  if (card.status === 'open') return null;
  if (card.status === 'hold') return 'hold';
  if (card.status === 'returned') return 'other';
  if (card.closed_from) return 'closed';
  if (card.verdict?.decision === 'approve') return 'approve';
  if (card.verdict?.decision === 'reject') return 'reject';
  if (card.verdict?.decision === 'other') return 'other';
  return 'closed';
}

function verdictLabel(card) {
  if (card.status === 'answered' && card.verdict) return t(`decision.${card.verdict.decision}`);
  if (card.closed_from) return `${t('status.closed')} · ${t(`status.${card.closed_from}`)}`;
  if (card.status === 'closed' && card.verdict) return `${t('status.closed')} · ${t(`decision.${card.verdict.decision}`)}`;
  return t(`status.${card.status}`);
}

const verdictIcon = (tone) => ({ approve: 'check', reject: 'cross', other: 'up', hold: 'undo', closed: 'info' }[tone] ?? 'info');

function tagGroup(card) {
  if (!card.tag || card.status !== 'open') return null;
  const peers = activeCards()
    .filter((c) => c.status === 'open' && c.project === card.project && c.tag === card.tag)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  if (peers.length < 2) return null;
  return { tag: card.tag, index: peers.findIndex((c) => c.id === card.id) + 1, total: peers.length };
}

function chips(card) {
  const group = tagGroup(card);
  return h('div', { class: 'chips' },
    card.kind === 'compare' && chip(t('compare.badge'), 'compare'),
    isBlindHidden(card) && chip(t('compare.blind'), 'blind'),
    card.risk === 'high' && chip(t('important'), 'danger'),
    chip(t(`urgency.${card.urgency}`), card.urgency === 'urgent' ? 'urgent' : ''),
    chip(t('complexity', { dots: '●'.repeat(card.complexity) + '○'.repeat(3 - card.complexity) })),
    card.blocking && chip(t('blocked'), 'warn'),
    card.due_at && chip(t('due', { date: dateText(card.due_at) }), 'warn'),
    card.tag && chip(group ? t('compare.setTag', group) : card.tag, group ? 'set' : ''),
    embedCount(card) > 0 && chip(t('embed.count', { n: embedCount(card) })),
  );
}

// ---- 通信 ----

async function api(url, body) {
  const token = localStorage.getItem(TOKEN);
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  const res = await fetch(url, body === undefined ? { headers } : {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json', 'x-cards-client': 'web' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  // 古いトークンで送った分の 401 では、引き換えたばかりのセッションを消さない
  if (res.status === 401 && data.login && token === localStorage.getItem(TOKEN)) requireLogin(data.login);
  if (!res.ok) throw new Error(data.error || t('errorStatus', { status: res.status }));
  return data;
}

// strict の確認に使う値は、押す前に用意しておく（押した直後でないと、パスキーを呼べないブラウザがある）
async function prepareNonce() {
  if (!strict() || (state.nonce && Date.now() - state.nonce.at < 3 * 60_000)) return;
  try {
    state.nonce = { value: (await api('/api/auth/nonce', {})).nonce, at: Date.now() };
  } catch {
    state.nonce = null;
  }
}

async function signed(url, body) {
  if (!state.nonce) await prepareNonce();
  const { value } = state.nonce ?? {};
  if (!value) throw new Error(t('auth.retry'));
  const response = await getPasskey(await actionChallenge(value, url, body));
  state.nonce = null;
  return { ...body, assertion: { nonce: value, response } };
}

// ブラウザがパスキーを呼ばせてくれなかったときや、取り消したときは、ボタンを出してやり直す
function confirmDialog() {
  return new Promise((resolve) => {
    const close = (ok) => {
      backdrop.remove();
      box.remove();
      resolve(ok);
    };
    const backdrop = h('div', { class: 'backdrop over', onclick: () => close(false) });
    const box = h('div', { class: 'confirm', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': t('auth.confirm') },
      h('p', {}, t('auth.confirmNote')),
      h('button', { class: 'button primary wide', onclick: () => close(true) }, t('auth.confirm')),
      h('button', { class: 'button wide', onclick: () => close(false) }, t('cancel')));
    document.body.append(backdrop, box);
  });
}

// strict なら、パスキーの確認を付けて送る。取り消した場合は null
async function send(url, body, confirm) {
  if (!confirm || !strict()) return api(url, body);
  for (;;) {
    let request;
    try {
      request = await signed(url, body);
    } catch (error) {
      if (error.name !== 'NotAllowedError') throw error;
      if (!await confirmDialog()) return null;
      await prepareNonce();
      continue;
    }
    try {
      return await api(url, request);
    } finally {
      void prepareNonce();
    }
  }
}

async function refresh() {
  try {
    const token = localStorage.getItem(TOKEN);
    const data = await api('/api/state');
    // 読み込みの途中でログアウトしたら、届いた内容は使わない
    if (token !== localStorage.getItem(TOKEN)) return;
    const switched = setLanguage(data.language);
    state.login = null;
    state.linkedCode = null; // ログイン済みなら使わない
    state.clockSkew = data.now ? data.now - Date.now() : 0;
    state.projects = data.projects;
    state.cards = data.cards;
    // 版が変わったカードのコメントの下書きは、送れないので捨てる
    for (const key of state.comments.keys()) {
      if (!data.cards.some((c) => `${c.id}:${c.rev}` === key && c.status !== 'closed')) state.comments.delete(key);
    }
    // 画像は、その版の質問に添えたもの。版が変わったら持ち越さない
    for (const [id, draft] of state.images) {
      if (!data.cards.some((c) => c.id === id && c.rev === draft.rev && c.status !== 'closed')) state.images.delete(id);
    }
    state.settings = data.settings;
    state.push = data.push ?? [];
    state.server = data.server;
    state.requests = data.requests ?? [];
    // 新しい端末が登録されたら、追加の手順は閉じる
    if ((data.devices?.length ?? 0) > state.devices.length) state.code = null;
    state.devices = data.devices ?? [];
    state.notices = data.notices ?? [];
    state.me = data.me ?? null;
    // 役割を外されたプロジェクトは、絞り込みと開いているシートに残さない
    if (state.project && !projectOf(state.project)) state.project = null;
    if (state.sheet?.cardId && !cardById(state.sheet.cardId)) closeSheet();
    void prepareNonce();
    if (projectOf(state.project)?.paused) state.project = null;
    if (!state.loaded) {
      state.loaded = true;
      openLinkedCard();
    }
    // 開いている詳細シートも、新しい言語で作り直す
    if (switched && state.sheet?.cardId) openSheet(state.sheet.cardId, state.sheet.decision, state.sheet.note, state.sheet.editing);
    if (state.sheet?.requests && state.sheet.requests !== requestKey()) openRequests();
    updateBadge({ fresh: true });
    render();
  } catch (error) {
    if (!state.login) notify(t('loadFailed', { message: error.message }));
  }
}

// 回答待ちがないときの更新ボタン。押した後は一定時間、押せなくする（連打でサーバーに負荷をかけない）
const REFRESH_COOLDOWN_MS = 5000;
const SPIN_MS = 850;

// 更新ボタンの状態を DOM 作り直しなしで差し替え、幅の変化とアイコン回転を滑らかに保つ
function syncRefreshButton(animate = false) {
  const button = document.querySelector('[data-key="refresh"]');
  if (!button) return;
  const before = animate && !reducedMotion() ? button.offsetWidth : 0;
  button.disabled = state.refreshing;
  button.classList.toggle('spinning', state.refreshing);
  const svg = button.querySelector('svg');
  if (svg) svg.style.animationDelay = state.refreshing ? `${-((Date.now() - state.refreshStarted) % SPIN_MS)}ms` : '';
  const label = button.querySelector('span');
  if (label) label.textContent = t(state.refreshing ? 'refreshing' : 'refresh');
  if (!before) return;
  const after = button.offsetWidth;
  if (before === after) return;
  button.getAnimations().forEach((a) => a.cancel());
  button.animate([{ width: `${before}px` }, { width: `${after}px` }], { duration: 220, easing: EASE });
}

async function manualRefresh() {
  if (state.refreshing) return;
  state.refreshing = true;
  state.refreshStarted = Date.now();
  syncRefreshButton(true);
  await refresh();
  setTimeout(() => {
    state.refreshing = false;
    state.refreshStarted = 0;
    syncRefreshButton(true);
  }, Math.max(0, REFRESH_COOLDOWN_MS - (Date.now() - state.refreshStarted)));
}

// ---- アプリのバッジとプッシュ通知 ----

// ホーム画面のアイコンに、回答待ちの枚数を出す
function updateBadge(options) {
  void closeAnsweredNotifications(options);
  if (!('setAppBadge' in navigator)) return;
  const count = activeCards().filter((c) => c.status === 'open').length;
  (count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge()).catch(() => {});
}

// 回答待ちでなくなったカードの通知を、この端末の通知センターから消す。
// 画面が知っているカードだけを調べる（届いたばかりの通知を、古い一覧で消さない）。
// まとめ通知は、一覧を取り直した直後に、回答待ちが 0 件のときだけ消す
async function closeAnsweredNotifications({ fresh = false } = {}) {
  if (!('serviceWorker' in navigator) || !state.loaded) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const notes = (await reg?.getNotifications?.()) ?? [];
    const known = new Map(state.cards.map((c) => [c.id, c.status]));
    const waiting = state.cards.some((c) => c.status === 'open');
    for (const n of notes) {
      if (n.tag === 'digest' ? fresh && !waiting : known.has(n.tag) && known.get(n.tag) !== 'open') n.close();
    }
  } catch {
    // 通知を閉じられなくても、画面の動作には影響しない
  }
}

const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const urlBase64ToBytes = (value) => {
  const raw = atob(value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '='));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

async function syncPushState() {
  try {
    const subscription = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
    state.pushId = subscription ? await sha256Hex(subscription.endpoint) : null;
  } catch {
    state.pushId = null;
  }
  render();
}

let pushBusy = false;

async function enablePush() {
  if (pushBusy) return;
  pushBusy = true;
  try {
    try {
      if (await Notification.requestPermission() !== 'granted') {
        notify(t('push.denied'));
        return;
      }
      await navigator.serviceWorker.register('/sw.js');
      const registration = await navigator.serviceWorker.ready;
      const subscribe = () => registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToBytes(state.server.push_public_key),
      });
      let subscription;
      try {
        subscription = await subscribe();
      } catch (error) {
        // リセットなどでサーバーの鍵が替わったときは、古い購読を外して取り直す
        if (error.name !== 'InvalidStateError') throw error;
        await (await registration.pushManager.getSubscription())?.unsubscribe();
        subscription = await subscribe();
      }
      await api('/api/push/subscribe', { subscription: subscription.toJSON(), normal_mode: 'digest' });
      notify(t('push.enabled'));
    } catch (error) {
      notify(t('push.failed', { message: error.message }));
    }
    await syncPushState();
    await refresh();
  } finally {
    pushBusy = false;
  }
}

async function disablePush() {
  if (pushBusy) return;
  pushBusy = true;
  try {
    try {
      const subscription = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (state.pushId) await api('/api/push/unsubscribe', { id: state.pushId });
      await subscription?.unsubscribe();
    } catch (error) {
      notify(error.message);
    }
    await syncPushState();
    await refresh();
  } finally {
    pushBusy = false;
  }
}

// ログアウトの前に、この端末の購読を外す。ブラウザ側で外れれば、サーバーの分は次の送信で消える。
// 外せなければ、そのお知らせを返す（ログアウトでお知らせ欄が消えるので、呼び出し側が後で出す）
async function dropSubscription() {
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    const subscription = await registration?.pushManager?.getSubscription();
    if (!subscription) return '';
    await api('/api/push/unsubscribe', { id: await sha256Hex(subscription.endpoint) }).catch(() => {});
    if (!await subscription.unsubscribe()) return t('push.disableFailed', { message: 'unsubscribe' });
    await syncPushState();
    return '';
  } catch (error) {
    return t('push.disableFailed', { message: error.message });
  }
}

async function pushRequest(url, body, done) {
  try {
    await api(url, body);
    if (done) notify(done);
  } catch (error) {
    notify(error.message);
  }
  return refresh();
}

// まとめ通知の「毎時何分」と、実際に送る時刻
function digestTiming(key, { digest_minutes: minutes, digest_offset: offset }, set) {
  const offsets = [...new Set([...Array.from({ length: 12 }, (_, i) => i * 5), offset])].sort((x, y) => x - y);
  const times = [0, 1, 2].map((i) => (offset % minutes) + i * minutes).filter((m) => m < 1440).map(clock).join(t('listSeparator'))
    + (minutes < 1440 ? ' …' : '');
  return [
    choose(`${key}offset`, t('project.offset'), offset, offsets.map((m) => [m, t('project.minute', { n: m })]), (v) => set({ digest_offset: v })),
    h('small', {}, t('project.times', { times })),
  ];
}

const intervalOptions = (current) => [...new Set([...INTERVALS, current])].sort((x, y) => x - y).map((m) => [m, intervalText(m)]);

function pushSettings() {
  const mine = state.push.find((p) => p.id === state.pushId);
  const body = [];
  if (!pushSupported() || (isApple() && !standalone())) {
    body.push(h('small', {}, t(pushSupported() ? 'push.needHome' : 'push.unsupported')));
  } else if (!mine) {
    body.push(h('div', { class: 'field' }, h('button', { class: 'button wide', 'data-key': 'push-enable', onclick: enablePush }, t('push.enable'))));
  } else {
    body.push(
      choose('push-mode', t('push.mode'), mine.normal_mode, ['each', 'digest', 'off'].map((v) => [v, t(`push.mode.${v}`)]),
        (v) => pushRequest('/api/push/settings', { id: mine.id, normal_mode: v })),
      h('div', { class: 'field' }, h('div', { class: 'row' },
        h('button', { class: 'button', 'data-key': 'push-test', onclick: () => pushRequest('/api/push/test', { id: mine.id }, t('push.testSent')) }, t('push.test')),
        h('button', { class: 'button', 'data-key': 'push-disable', onclick: disablePush }, t('push.disable')))),
    );
  }
  return group(t('settings.push'), body, h('small', {}, t('push.note')));
}

function replaceCard(card) {
  state.cards = state.cards.map((c) => (c.id === card.id ? { ...card, attachments: c.attachments } : c));
  updateBadge();
}

// ---- ログイン ----

let loginOptions = null;
let registration = null;

// ログアウトやセッション切れの後に、読み込んだカードを残さない。
// Slack ログインは別の人が使うことがあるので、下書き・添付中の画像・取り消しの手掛かりも消す
function forget() {
  localStorage.removeItem(TOKEN);
  if (state.me) {
    Object.assign(state, { me: null, undo: [], project: null, asker: '', topId: null, focusId: null });
    for (const key of ['choice', 'comments', 'images', 'uploading', 'pending', 'clipped', 'read', 'open', 'drafts']) state[key].clear();
    // 画面の外に残る表示（お知らせと、回答のトースト）も消す
    $('toast').replaceChildren();
  }
  Object.assign(state, { loaded: false, cards: [], projects: [], push: [], requests: [], devices: [], notices: [], nonce: null, code: null, rendered: '' });
  closeSheet();
}

function requireLogin({ registered, language, method }) {
  setLanguage(language);
  const first = !state.login;
  state.login = { registered, method };
  if (!first) {
    render(); // 登録の有無が変わったときだけ作り直される
    void prepareLogin();
    return;
  }
  forget();
  render();
  void prepareLogin();
}

async function prepareLogin() {
  if (!state.login?.registered || (loginOptions && Date.now() - loginOptions.at < 3 * 60_000)) return;
  try {
    loginOptions = { ...(await api('/api/auth/login/options', {})).options, at: Date.now() };
  } catch {
    loginOptions = null;
  }
}

async function signedIn(token) {
  localStorage.setItem(TOKEN, token);
  registration = null;
  loginOptions = null;
  state.rendered = '';
  await refresh();
}

async function logIn() {
  try {
    if (!loginOptions) await prepareLogin();
    if (!loginOptions) throw new Error(t('auth.retry'));
    const { challenge } = loginOptions;
    loginOptions = null;
    const response = await getPasskey(challenge);
    await signedIn((await api('/api/auth/login', { response })).token);
  } catch (error) {
    if (error.name !== 'NotAllowedError') notify(error.message);
    void prepareLogin();
  }
}

async function register(code) {
  try {
    registration ??= await api('/api/auth/register/options', { code });
    const response = await createPasskey(registration.options);
    const { ticket } = registration;
    registration = null;
    await signedIn((await api('/api/auth/register', { ticket, response })).token);
  } catch (error) {
    // コードの確認後に作成が始まらなければ、もう一度押すとパスキーを作る
    if (error.name === 'NotAllowedError') notify(t('auth.pressAgain'));
    else {
      registration = null;
      notify(error.name === 'InvalidStateError' ? t('auth.already') : error.message);
    }
  }
}

// QR コードから開いたときの登録コードや、Slack から戻ってきたときの値は、読んだらすぐアドレス欄と履歴から消す
function takeLinkedCode() {
  const slack = /^#slack(-error)?=([\w-]+)(?:&card=(c_[a-f0-9]+))?$/.exec(location.hash);
  if (slack) {
    const [, failed, value, card] = slack;
    state.slackError = failed && ['expired', 'denied', 'team', 'failed'].includes(value) ? value : null;
    state.slackTicket = failed ? null : value;
    history.replaceState(null, '', location.pathname + location.search + (card ? `#card=${card}` : ''));
    return;
  }
  const code = /^#register=(\d{6})$/.exec(location.hash)?.[1];
  if (!code) return;
  state.linkedCode = code;
  history.replaceState(null, '', location.pathname + location.search);
}

// Slack から戻ってきたら、引換券をセッションに替える
async function exchangeTicket() {
  const ticket = state.slackTicket;
  if (!ticket) return;
  state.slackTicket = null;
  try {
    localStorage.setItem(TOKEN, (await api('/api/auth/slack/session', { ticket })).token);
    state.slackError = null;
  } catch (error) {
    notify(error.message);
  }
}

function slackLoginView() {
  // カードへのリンクから来たときは、ログインの後もそのカードを開く
  const card = /^#card=(c_[a-f0-9]+)$/.exec(location.hash)?.[1];
  return [h('div', { class: 'box group' },
    h('h1', {}, t('appName')),
    state.slackError && h('p', { class: 'guard', role: 'alert' }, t(`auth.slack.error.${state.slackError}`)),
    // 同じ画面で開く（ホーム画面のアプリから Slack へ行って、そのまま戻れるように）
    h('a', { class: 'button primary wide link', href: `/auth/slack/start${card ? `?card=${card}` : ''}` },
      icon('lock', 'inline'), t('auth.slack.login')))];
}

function loginView() {
  if (state.login.method === 'slack') return slackLoginView();
  const code = h('input', {
    type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6',
    'data-key': 'code', 'aria-label': t('auth.code'), placeholder: '000000',
    oninput: () => { registration = null; },
  });
  code.value = state.linkedCode ?? '';
  if (!supported()) return [h('div', { class: 'box' }, h('h1', {}, t('appName')), h('p', {}, t('auth.unsupported')))];
  return [
    state.login.registered && h('div', { class: 'box' },
      h('h1', {}, t('appName')),
      h('button', { class: 'button primary wide', onclick: logIn }, icon('lock', 'inline'), t('auth.login'))),
    h('div', { class: 'box group' },
      h('h3', {}, t('auth.register')),
      h('p', {}, t(state.login.registered ? 'auth.codeFromDevice' : 'auth.codeFromComputer')),
      !state.login.registered && h('code', {}, 'swipe-decision-cards-mcp auth code'),
      h('label', { class: 'field' }, h('span', {}, t('auth.code')), code),
      h('button', { class: 'button wide', onclick: () => register(code.value.trim()) }, t('auth.registerThis'))),
  ];
}

// ---- お知らせ ----

const EASE = 'cubic-bezier(.2, .8, .2, 1)';
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const enter = (el, from, duration = 200) => {
  if (el && !reducedMotion()) el.animate([from, { opacity: 1, transform: 'none' }], { duration, easing: EASE });
};

// 消える動きの間は、表示中のお知らせとして扱わない
function dismiss(box) {
  if (!box) return;
  box.classList.remove('notice', 'answered');
  box.classList.add('closing');
  setTimeout(() => box.remove(), reducedMotion() ? 0 : 160);
}

let noticeTimer;
function notify(message, action) {
  dismiss($('toast').querySelector('.notice'));
  const box = h('div', { class: 'toast notice' }, action
    ? [h('span', { class: 'grow' }, message),
      h('button', { onclick: () => { dismiss(box); action.run(); } }, action.label)]
    : message);
  $('toast').append(box);
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => dismiss(box), action ? 8000 : 4000);
}

// final は、取り消せる時間が 0 秒の回答。お知らせ（理由の追加）だけを出し、元に戻すことはできない
const latestAnswered = () => state.undo.filter((u) => u.until > Date.now()).at(-1);
const latestUndo = () => state.undo.filter((u) => !u.final && u.until > Date.now()).at(-1);

// 秒数の表示だけを書き換える（作り直すと、押している最中のボタンが消える）
function tickUndo() {
  state.undo = state.undo.filter((u) => u.until > Date.now());
  const entry = latestAnswered();
  let box = $('toast').querySelector('.answered');
  const id = entry && `${entry.cardId}:${entry.responseId}`;
  if (box && box.dataset.id !== id) {
    dismiss(box);
    box = null;
  }
  if (entry && !box) {
    box = h('div', { class: 'toast answered', 'data-id': id },
      h('span', { class: 'grow' }, t('toast.answered', { label: entry.label })),
      entry.decision === 'reject' && h('button', { onclick: () => openSheet(entry.cardId, 'reject', '', true) }, t('toast.addReason')),
      !entry.final && h('button', { onclick: () => undo(entry) }, `${t('undo')} `, h('span', { class: 'count' })),
    );
    $('toast').append(box);
  }
  if (box && !entry.final) box.querySelector('.count').textContent = String(Math.ceil((entry.until - Date.now()) / 1000));
  document.querySelectorAll('[data-undo]').forEach((button) => { button.disabled = !latestUndo(); });
}

// ---- 回答 ----

async function submit(card, body, label) {
  if (state.pending.has(card.id)) return false;
  state.pending.add(card.id);
  const images = body.attachments && imagesOf(card.id);
  render();
  try {
    // 画面が見ていた回答の id。他の人の回答を黙って上書きしないように、サーバーが確かめる
    const res = await send(`/api/cards/${card.id}/answer`, { rev: card.rev, expected: card.verdict?.response_id ?? null, ...body },
      body.decision === 'approve' && (card.risk === 'high' || needsDetail(card)));
    if (!res) return false;
    replaceCard(res.card);
    const final = !res.undo_seconds;
    state.undo.push({ cardId: card.id, responseId: res.response_id, until: Date.now() + (final ? 5 : res.undo_seconds) * 1000, label, decision: body.decision, rev: card.rev, comments: body.comments, images, final });
    return true;
  } catch (error) {
    notify(error.message);
    await refresh();
    return false;
  } finally {
    state.pending.delete(card.id);
    render();
    tickUndo();
  }
}

async function undo(entry = latestUndo()) {
  if (!entry || !state.undo.includes(entry)) return;
  state.undo = state.undo.filter((u) => u !== entry);
  try {
    const res = await api(`/api/cards/${entry.cardId}/undo`, { response_id: entry.responseId });
    replaceCard(res.card);
    // 取り消した回答の行コメントは、下書きに戻す
    restoreComments({ id: entry.cardId, rev: entry.rev }, entry.comments);
    if (entry.images) setImages({ id: entry.cardId, rev: entry.rev }, entry.images.map((image) => ({ ...image, sent: false })));
    state.focusId = entry.cardId;
    state.project = null;
    state.view = 'deck';
    closeSheet();
  } catch (error) {
    notify(error.message);
  }
  render();
  tickUndo();
}

// 保留・差し戻しのカードを終わらせる（finish）、元に戻す（reopen）。回答は変えない
const canFinish = (card) => ['hold', 'returned'].includes(card.status) && canAnswer(card);
async function setFinished(card, action) {
  if (state.pending.has(card.id)) return;
  state.pending.add(card.id);
  // 押したボタンは行ごと消えるので、キーボードでは同じ位置の行（なければタブ）に移す
  const position = [...document.querySelectorAll('.rows li')].findIndex((li) => li.contains(document.activeElement));
  try {
    const res = await api(`/api/cards/${card.id}/${action}`, { response_id: card.verdict.response_id });
    replaceCard(res.card);
    // 終わらせると回答が確定するので、回答の取り消しは出さない
    state.undo = state.undo.filter((u) => u.cardId !== card.id);
    // 待っている間に開いた、ほかのカードの詳細は閉じない
    if (state.sheet?.cardId === card.id) closeSheet();
    if (action === 'finish') notify(t('toast.finished', { title: titleText(card) }), { label: t('undo'), run: () => setFinished(res.card, 'reopen') });
    else notify(t('toast.reopened', { status: t(`status.${res.card.status}`) }));
  } catch (error) {
    notify(error.message);
    await refresh();
  } finally {
    state.pending.delete(card.id);
    render();
    tickUndo();
    if (position >= 0 && !state.sheet && [document.body, null].includes(document.activeElement)) {
      const rows = document.querySelectorAll('.rows li');
      (rows[Math.min(position, rows.length - 1)]?.querySelector('button') ?? document.querySelector('[role=tab][aria-selected=true]'))
        ?.focus({ preventScroll: true });
    }
  }
}
const finishButton = (card, className) => h('button', {
  class: `button ${className}`, 'data-key': `finish-${card.id}`, 'aria-label': `${t('finish')}: ${titleText(card)}`, disabled: state.pending.has(card.id), onclick: () => setFinished(card, 'finish'),
}, t('finish'));

let acting = false;

const topCard = () => document.querySelector('.card.top');

// 「その他」ボタンと上矢印キー。上スワイプと同じ動きを見せてから詳細を開く
async function openOther(card) {
  if (acting) return;
  const top = topCard();
  acting = true;
  if (top) await playSwipe(top, 'up', { lead: true });
  acting = false;
  openSheet(card.id, 'other');
  if (top) settle(top);
}

// 主画面の Yes / No。スワイプ、ボタン、矢印キーで共通
async function act(card, decision, method) {
  if (acting || state.pending.has(card.id)) return;
  if (!canAnswer(card)) {
    notify(t(deniedKey(card)));
    openSheet(card.id, 'other');
    return;
  }
  // 承認できない人には、承認を選べないシートを開く
  if (decision === 'approve' && !canApprove(card)) {
    notify(t(deniedKey(card)));
    openSheet(card.id, 'other');
    return;
  }
  if (card.kind === 'compare') {
    if (decision === 'approve') {
      notify(t('notice.compareNeedsSheet'));
      openSheet(card.id, 'approve');
    } else {
      openSheet(card.id, 'reject');
    }
    return;
  }
  // 添えかけの画像は、シートから一緒に送る。ここで送ると、画像のない（条件のない）回答になる
  if (imagesOf(card.id).length || state.uploading.has(card.id)) {
    openSheet(card.id, decision);
    return;
  }
  if (decision === 'reject' && card.kind === 'choice') {
    openSheet(card.id, canApprove(card) ? 'approve' : 'reject');
    return;
  }
  // 書きかけの行コメントは、シートから一緒に送る
  if (decision === 'reject' && card.kind === 'diff' && draftComments(card).length) {
    openSheet(card.id, 'reject');
    return;
  }
  if (decision === 'approve' && needsSheet(card)) {
    notify(t(needsDetail(card) ? guardKey(card) : 'notice.needsSheet'));
    openSheet(card.id, 'approve');
    return;
  }
  // 本文をこの版で最後まで表示していなければ、詳細で確認してもらう
  if (decision === 'approve' && !state.read.has(commentKey(card))) {
    notify(t('notice.clipped'));
    openSheet(card.id, 'approve');
    return;
  }
  // 予想の日時を過ぎていたら、選び直してもらう
  if (decision === 'approve' && card.kind === 'datetime' && dateTimeProblem(card.datetime, card.predicted[0], Date.now())) {
    notify(t('error.datetimePast'));
    openSheet(card.id, 'approve');
    return;
  }
  const body = { decision, method, shown: card.kind };
  if (decision === 'approve' && VALUE_KINDS.includes(card.kind)) body.selected = card.predicted;
  if (card.kind === 'choice') {
    body.selected = selectedOf(card);
    if (!body.selected.length) {
      notify(t('notice.choose'));
      return;
    }
  }
  acting = true;
  const top = topCard();
  if (top) await playSwipe(top, decision === 'approve' ? 'right' : 'left', { lead: method === 'button' });
  acting = false;
  submit(card, body, decision === 'approve' ? yesLabel(card) : card.no_label);
}

// ---- カードの束 ----

function queue() {
  const list = activeCards().filter((c) =>
    c.status === 'open' && !state.pending.has(c.id) && (!state.project || c.project === state.project));
  const due = (c) => (c.due_at ? Date.parse(c.due_at) : Infinity);
  const clusterKey = (c) => (c.tag ? `${RANK[c.urgency]}\0${c.project}\0${c.tag}` : '');
  const anchors = new Map();
  for (const c of list) {
    const k = clusterKey(c);
    if (!k) continue;
    const prev = anchors.get(k);
    if (!prev || c.created_at < prev) anchors.set(k, c.created_at);
  }
  return list.sort((a, b) =>
    (b.id === state.focusId) - (a.id === state.focusId)
    || (b.id === state.topId) - (a.id === state.topId)
    || RANK[a.urgency] - RANK[b.urgency]
    || Number(b.blocking) - Number(a.blocking)
    || due(a) - due(b)
    || (anchors.get(clusterKey(a)) ?? a.created_at).localeCompare(anchors.get(clusterKey(b)) ?? b.created_at)
    || clusterKey(a).localeCompare(clusterKey(b))
    || a.created_at.localeCompare(b.created_at)
    || a.id.localeCompare(b.id));
}

// 画面上部の並び順。設定の一覧は常に手動の並び順のまま
function orderedProjects() {
  const order = state.settings.project_order;
  if (order === 'manual') return state.projects;
  if (order === 'name') return [...state.projects].sort((a, b) => a.name.localeCompare(b.name, state.lang));
  const latest = new Map();
  for (const c of state.cards) {
    if (!latest.has(c.project) || c.created_at > latest.get(c.project)) latest.set(c.project, c.created_at);
  }
  // カードのないプロジェクトは最後に、手動の並び順で置く
  return [...state.projects].sort((a, b) => (latest.get(b.slug) ?? '').localeCompare(latest.get(a.slug) ?? ''));
}

function projectFilters() {
  const open = activeCards().filter((c) => c.status === 'open');
  const item = (slug, label, count, color) => h('button', {
    class: 'filter',
    accent: color,
    'aria-pressed': String(state.project === slug),
    onclick: () => {
      state.project = slug;
      state.topId = null;
      state.focusId = null;
      render();
    },
  }, `${label} ${count}`);
  // カードのタブには、回答待ちが残っているプロジェクトだけを並べる
  const shown = orderedProjects().filter((p) => !p.paused
    && (state.view !== 'deck' || open.some((c) => c.project === p.slug)));
  return h('div', { class: 'filters' },
    item(null, t('filter.all'), open.length),
    shown.map((p) => item(p.slug, `${p.emoji} ${p.name}`, open.filter((c) => c.project === p.slug).length, p.color)),
  );
}

function optionList(card, selected, onToggle, readonly = false) {
  return h('div', { class: `options${readonly ? ' readonly' : ''}`, role: card.multi ? 'group' : 'radiogroup' },
    card.options.map((o) => h('button', {
      class: 'option',
      role: card.multi ? 'checkbox' : 'radio',
      'aria-checked': String(selected.includes(o.value)),
      'aria-disabled': readonly ? 'true' : null,
      onclick: () => {
        if (!readonly) {
          onToggle(card.multi
            ? (selected.includes(o.value) ? selected.filter((v) => v !== o.value) : [...selected, o.value])
            : [o.value]);
        }
      },
    },
    h('span', {}, o.label, card.predicted.includes(o.value) && t('predicted')),
    o.desc && h('small', {}, o.desc))),
  );
}

// ---- 種類ごとの表示 ----

// 危険な箇所は印と文字で示す。横に隠れないように折り返す
function commandView(card) {
  const reasons = [...new Set(commandWarnings(card).map((w) => t(`danger.${w.reason}`)))];
  return h('div', { class: 'command' },
    h('pre', {}, markParts(card.command, detectDanger(card.command)).map((part) => (part.marked ? h('mark', {}, part.text) : part.text))),
    card.cwd && h('p', { class: 'note' }, t('command.cwd', { cwd: visible(card.cwd) })),
    reasons.length > 0 && h('p', { class: 'guard' }, icon('alert', 'inline'), reasons.join(t('listSeparator'))),
    h('p', { class: 'note' }, t('command.disclaimer')));
}

const diffStat = (file) => h('span', { class: 'diff-stat' },
  h('span', { class: 'plus' }, `+${file.added}`), ' ', h('span', { class: 'minus' }, `-${file.removed}`));

const fileName = (file) => visible(file.oldPath && file.oldPath !== file.path ? `${file.oldPath} → ${file.path}` : file.path);
// 開かなくても分かるように、状態は見出しに出す
const fileStatus = (file) => {
  const states = fileStates(file).map((key) => t(`diff.${key}`)).join(' · ');
  return states && h('span', { class: 'diff-state' }, states);
};

const diffSign = { add: '+ ', del: '- ', eq: '  ', note: '' };
const diffText = (line) => `${diffSign[line.kind]}${visible(line.text)}\n`;

function diffSummary(card) {
  const files = parseDiff(card.diff) ?? [];
  return h('div', { class: 'diff-summary' },
    h('p', { class: 'note' }, t('diff.files', { count: files.length })),
    h('ul', {}, files.map((file) => h('li', {}, h('span', { class: 'diff-path' }, fileName(file), fileStatus(file)), diffStat(file)))));
}

const commentKey = (card) => `${card.id}:${card.rev}`;
const lineKey = (file, side, line) => `${file}\0${side}\0${line}`;
// 送った行コメントを下書きに戻す。書きかけがあれば、そちらを残す
function restoreComments(card, comments) {
  if (!comments?.length || state.comments.has(commentKey(card))) return;
  state.comments.set(commentKey(card), new Map(comments.map((c) => [
    lineKey(c.file, c.side, c.line), { file: c.file, line: c.line, side: c.side, text: c.text },
  ])));
}

// ---- 回答に添える画像 ----

const IMAGE_MAX = 4;

const imagesOf = (cardId) => state.images.get(cardId)?.list ?? [];

// 空でも残す。消すと、開き直したときに前の回答の画像が戻ってしまう
const setImages = (card, list) => state.images.set(card.id, { rev: card.rev, list });

// 送った画像を、答え直しの下書きに戻す
function restoreImages(card) {
  if (state.images.has(card.id) || !card.verdict?.attachments?.length) return;
  setImages(card, card.verdict.attachments.map((a) => ({ id: a.id, url: fileUrl(card, a), sent: true })));
}

function drawScaled(source, width, height, edge) {
  const scale = Math.min(1, edge / Math.max(width, height));
  const canvas = h('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff'; // JPEG は透明を持てない
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

// 縮めて作り直す。位置情報などの EXIF は、ここで落ちる
async function uploadImage(cardId, file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  if (!bitmap) throw new Error(t('error.notImage'));
  const canvas = drawScaled(bitmap, bitmap.width, bitmap.height, state.server.answer_image_edge);
  bitmap.close();
  const blobOf = (type) => new Promise((resolve) => canvas.toBlob(resolve, type, 0.85));
  // スクリーンショットは PNG のままが読みやすい。大きければ JPEG にする
  let blob = file.type === 'image/png' ? await blobOf('image/png') : null;
  if (!blob || blob.size > 3 * 1024 * 1024) blob = await blobOf('image/jpeg');
  const token = localStorage.getItem(TOKEN);
  const res = await fetch(`/api/cards/${cardId}/uploads`, {
    method: 'POST',
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': blob.type, 'x-cards-client': 'web' },
    body: blob,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return { id: data.id, thumb: drawScaled(canvas, canvas.width, canvas.height, 192) };
}

const sentImages = (card, list) => list?.length > 0 && h('div', { class: 'thumbs' }, list.map((image, i) => {
  const url = fileUrl(card, image);
  const items = list.map((sent, n) => ({ label: t('sheet.imageAlt', { n: n + 1 }), url: fileUrl(card, sent) }));
  const open = () => openImages(items, url);
  return zoomable(h('button', { class: 'thumb', type: 'button', onclick: open },
    h('img', { src: url, alt: t('sheet.imageAlt', { n: i + 1 }) })), open);
}));

const draftComments = (card) => [...(state.comments.get(commentKey(card))?.values() ?? [])].filter((c) => c.text.trim());

// 行をタップすると、下に入力欄が出る。下書きは閉じても残す
function diffView(card, sheet) {
  const files = parseDiff(card.diff) ?? [];
  const sent = card.verdict?.comments ?? [];
  const drafts = () => state.comments.get(commentKey(card));
  let unfold;
  const lineView = (file, line) => {
    if (line.kind === 'note') return h('span', { class: 'diff-line eq' }, diffText(line));
    const side = line.kind === 'del' ? 'old' : 'new';
    const number = line[side];
    const key = lineKey(file.path, side, number);
    const box = h('div', { class: 'line-comment' });
    const label = () => t('diff.commentAt', { file: visible(file.path), line: `${number}${side === 'old' ? t('diff.before') : ''}` });
    const save = (value) => {
      const map = drafts() ?? new Map();
      if (value.trim()) map.set(key, { file: file.path, line: number, side, text: value });
      else map.delete(key);
      if (map.size) state.comments.set(commentKey(card), map);
      else state.comments.delete(commentKey(card));
      sheet.updatePanel?.();
    };
    const remove = () => h('button', {
      class: 'remove',
      type: 'button',
      'aria-label': t('diff.removeComment'),
      // 先に欄からフォーカスが外れて、ボタンが消えないようにする
      onmousedown: (event) => event.preventDefault(),
      onclick: () => {
        save('');
        fold(false);
        box.replaceChildren();
      },
    }, icon('cross'));
    // 低い画面でも書いている行が見えるように、判定ボタンと理由を畳む
    const fold = (on) => box.closest('.dialog')?.querySelector('.panel')?.classList.toggle('commenting', on);
    // 書き終えた欄は、ラベルにする。押すと直せる
    const showLabel = () => box.replaceChildren(...(drafts()?.has(key)
      ? [h('button', { class: 'comment-label', type: 'button', onclick: () => edit() }, drafts().get(key).text), remove()]
      : []));
    let settle;
    const edit = () => {
      if (box.querySelector('textarea')) return box.querySelector('textarea').focus();
      const area = h('textarea', { rows: '2', maxlength: '500', 'aria-label': label(), placeholder: t('diff.comment') });
      area.value = drafts()?.get(key)?.text ?? '';
      autoGrow(area);
      area.addEventListener('focus', () => {
        clearTimeout(unfold);
        clearTimeout(settle);
        fold(true);
      });
      area.addEventListener('blur', () => {
        unfold = setTimeout(() => fold(false), 250);
        // すぐ描き直すと、次に押そうとした行がずれる
        settle = setTimeout(showLabel, 250);
      });
      area.addEventListener('input', () => save(area.value));
      box.replaceChildren(area, remove());
      return area.focus();
    };
    if (sheet.editing) showLabel();
    else {
      box.append(...sent.filter((c) => c.file === file.path && c.side === side && c.line === number)
        .map((c) => h('p', { class: 'message' }, c.text)));
    }
    return [
      h('button', {
        class: `diff-line ${line.kind}`,
        type: 'button',
        disabled: !sheet.editing,
        onclick: () => edit(),
      }, h('span', { class: 'diff-number', 'aria-hidden': 'true' }, String(number)), diffText(line)),
      box,
    ];
  };
  return h('div', { class: 'code-diff' }, files.map((file, i) => h('details', {
    open: i === 0,
    ontoggle: (event) => {
      if (!event.target.open || sheet.opened.has(i)) return;
      sheet.opened.add(i);
      sheet.updatePanel?.();
    },
  },
    h('summary', {}, h('span', { class: 'diff-path' }, fileName(file), fileStatus(file)), diffStat(file)),
    file.meta.length > 0 && h('p', { class: 'note' }, visible(file.meta.join('\n'))),
    file.hunks.map((hunk) => h('div', { class: 'diff-body' },
      h('span', { class: 'diff-line hunk' }, `${visible(hunk.header)}\n`),
      hunk.lines.map((line) => lineView(file, line)))))));
}

const optionOf = (card, value) => card.options.find((o) => o.value === value);

// つまみを引くと行が指についてきて、離した位置に入る。画面の端まで引くとスクロールする
function dragRow(event, move) {
  const handle = event.currentTarget;
  const row = handle.closest('li');
  if (row.parentElement.querySelector('.dragging')) return;
  const rows = [...row.parentElement.children];
  const from = rows.indexOf(row);
  const tops = rows.map((r) => r.offsetTop + r.offsetHeight / 2);
  const scroller = row.closest('.dialog-body');
  const startY = event.clientY;
  const startScroll = scroller.scrollTop;
  let pointerY = startY;
  let to = from;
  let frame;
  handle.setPointerCapture(event.pointerId);
  row.classList.add('dragging');
  const place = () => {
    // 一覧の外へは出さない（出すと、スクロールが伸び続ける）
    const dy = Math.min(Math.max(pointerY - startY + scroller.scrollTop - startScroll, tops[0] - tops[from]), tops.at(-1) - tops[from]);
    row.style.transform = `translateY(${dy}px)`;
    const center = tops[from] + dy;
    to = tops.reduce((best, top, i) => (Math.abs(top - center) < Math.abs(tops[best] - center) ? i : best), from);
    const step = row.offsetHeight + 6;
    rows.forEach((other, i) => {
      if (other === row) return;
      const shift = i > from && i <= to ? -step : i < from && i >= to ? step : 0;
      other.style.transform = shift ? `translateY(${shift}px)` : '';
    });
  };
  const scroll = () => {
    if (!row.isConnected) return;
    const box = scroller.getBoundingClientRect();
    const speed = pointerY > box.bottom - 40 ? 8 : pointerY < box.top + 40 ? -8 : 0;
    if (speed) {
      scroller.scrollTop += speed;
      place();
    }
    frame = requestAnimationFrame(scroll);
  };
  const follow = (e) => {
    pointerY = e.clientY;
    place();
  };
  const finish = (e) => {
    cancelAnimationFrame(frame);
    handle.removeEventListener('pointermove', follow);
    handle.removeEventListener('pointerup', finish);
    handle.removeEventListener('pointercancel', finish);
    if (e.type === 'pointerup' && to !== from) return move(from, to - from);
    row.classList.remove('dragging');
    for (const other of rows) other.style.transform = '';
    return undefined;
  };
  handle.addEventListener('pointermove', follow);
  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);
  frame = requestAnimationFrame(scroll);
}

function rankRows(card, values, move) {
  return h('ol', { class: 'rank' }, values.map((value, i) => {
    const found = optionOf(card, value);
    const label = found?.label ?? value;
    const button = (dir, offset) => h('button', {
      class: 'move',
      type: 'button',
      'data-key': `rank-${dir}-${value}`,
      'aria-label': t('rank.move', { label, dir: t(`rank.${dir}`) }),
      disabled: i + offset < 0 || i + offset >= values.length,
      onclick: () => move(i, offset, `rank-${dir}-${value}`),
    }, icon(dir));
    return h('li', { 'data-value': value },
      move && h('span', {
        class: 'grip',
        role: 'img',
        'aria-label': t('rank.drag', { label }),
        onpointerdown: (event) => dragRow(event, move),
      }, icon('grip')),
      h('span', { class: 'rank-number' }, String(i + 1)),
      h('span', { class: 'rank-label' }, label, found?.desc && h('small', {}, found.desc)),
      move && [button('up', -1), button('down', 1)]);
  }));
}

const constraints = (card) => constraintTexts(card, t, state.lang).map((text) => h('small', { class: 'note' }, text));

// カードの表面。入力欄は置かず、予想の値を大きく出す
function kindFace(card) {
  if (card.kind === 'command') return commandView(card);
  if (card.kind === 'diff') return diffSummary(card);
  if (card.kind === 'rank') return rankRows(card, card.predicted);
  if (card.kind === 'number') {
    return h('div', { class: 'big-value' }, h('strong', {}, numberText(card, card.predicted[0])), constraints(card));
  }
  if (card.kind === 'datetime') {
    return h('div', { class: 'big-value' }, h('strong', {}, dateTimeText(card.predicted[0], state.lang)), constraints(card));
  }
  return null;
}

// datetime-local は端末の時間帯の 'YYYY-MM-DDTHH:mm'
function localInput(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

// 送れない値なら、その理由の文言
function valueError(card, values) {
  if (card.kind === 'number') return parseNumber(card.number, values[0]) === null ? t('error.numberValue') : '';
  if (card.kind !== 'datetime') return '';
  const problem = dateTimeProblem(card.datetime, values[0], Date.now());
  return problem ? t(`error.datetime${{ format: 'Format', past: 'Past', range: 'Range' }[problem]}`) : '';
}

function numberField(card, sheet) {
  const { min, max, step } = card.number;
  const integers = [min, max, Number(card.predicted[0])].every(Number.isInteger);
  const slidable = step === undefined ? integers && max - min <= 1000 : (max - min) / step <= 1000;
  const attrs = { min: String(min), max: String(max), step: String(step ?? (slidable ? 1 : 'any')), disabled: !sheet.editing };
  const number = h('input', { type: 'number', inputmode: min < 0 ? undefined : 'decimal', 'aria-label': t('number.label'), ...attrs, step: String(step ?? 'any') });
  number.value = sheet.selected[0] ?? '';
  const slider = slidable ? h('input', { type: 'range', 'aria-label': t('number.slider'), ...attrs }) : null;
  if (slider) slider.value = number.value;
  const error = h('p', { class: 'field-error', role: 'alert' }, valueError(card, sheet.selected));
  const change = (value) => {
    sheet.selected = [value];
    error.textContent = valueError(card, sheet.selected);
    sheet.updatePanel?.();
  };
  number.addEventListener('input', () => {
    if (slider) slider.value = number.value;
    change(number.value);
  });
  slider?.addEventListener('input', () => {
    number.value = slider.value;
    change(slider.value);
  });
  return h('div', { class: 'value-field' },
    h('div', { class: 'value-row' }, number, card.number.unit && h('span', {}, card.number.unit)),
    slider,
    constraints(card),
    error);
}

function dateTimeField(card, sheet) {
  const input = h('input', {
    type: 'datetime-local',
    'aria-label': titleText(card),
    min: localInput(card.datetime.min),
    max: localInput(card.datetime.max),
    disabled: !sheet.editing,
  });
  input.value = localInput(sheet.selected[0]);
  const error = h('p', { class: 'field-error', role: 'alert' }, sheet.editing ? valueError(card, sheet.selected) : '');
  // 入力欄は分までなので、秒がある値は文でも出す
  const exact = () => (new Date(sheet.selected[0]).getUTCSeconds() ? dateTimeText(sheet.selected[0], state.lang) : '');
  const precise = h('p', { class: 'note' }, exact());
  input.addEventListener('input', () => {
    const date = new Date(input.value);
    sheet.selected = [Number.isNaN(date.getTime()) ? '' : date.toISOString()];
    precise.textContent = exact();
    error.textContent = valueError(card, sheet.selected);
    sheet.updatePanel?.();
  });
  return h('div', { class: 'value-field' },
    input,
    precise,
    h('p', { class: 'note' }, t('datetime.zone', { zone: Intl.DateTimeFormat().resolvedOptions().timeZone })),
    constraints(card),
    error);
}

// 詳細シートの中身。変わったら redraw で描き直す
function kindSheet(card, sheet, redraw) {
  if (card.kind === 'command') return commandView(card);
  if (card.kind === 'diff') return diffView(card, sheet);
  if (card.kind === 'number') return numberField(card, sheet);
  if (card.kind === 'datetime') return dateTimeField(card, sheet);
  if (card.kind === 'rank') {
    return rankRows(card, sheet.selected, sheet.editing && ((i, offset, focus) => {
      // 描き直す前の見た目の位置から、新しい位置へ動かす
      const rows = () => [...document.querySelectorAll('.dialog .rank li')];
      const before = new Map(rows().map((row) => [row.dataset.value, row.getBoundingClientRect().top]));
      const next = [...sheet.selected];
      next.splice(i + offset, 0, ...next.splice(i, 1));
      sheet.selected = next;
      redraw();
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        for (const row of rows()) {
          const dy = before.get(row.dataset.value) - row.getBoundingClientRect().top;
          if (dy) row.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 220, easing: EASE });
        }
      }
      // 端に着いて押せなくなったら、反対のボタンに移る
      const buttons = [...document.querySelectorAll('.dialog .rank .move')];
      const same = buttons.find((b) => b.dataset.key === focus);
      (same?.disabled ? same.parentElement.querySelector('.move:not(:disabled)') : same)?.focus({ preventScroll: true });
    }));
  }
  return null;
}

function media(card, attachment) {
  const url = fileUrl(card, attachment);
  if (attachment.kind === 'image') {
    return zoomable(h('img', { src: url, alt: attachment.caption || attachment.name, draggable: 'false' }),
      () => openImages(imageItems(card), url));
  }
  if (attachment.kind === 'audio') return h('audio', { src: url, controls: true, preload: 'metadata', 'aria-label': attachment.caption || attachment.name });
  if (attachment.kind === 'video') return h('video', { src: url, controls: true, playsinline: true, preload: 'metadata' });
  return h('a', { class: 'file', href: url, download: attachment.name }, icon('file', 'inline'), attachment.name);
}

// スワイプ中にカードを覆う表示。アイコンは下のボタンと同じものを使う
function stamp(cls, iconName, label, hint) {
  const el = h('div', { class: `stamp ${cls}`, 'aria-hidden': 'true' },
    h('div', { class: 'stamp-body' }, h('span', { class: 'stamp-icon' }, icon(iconName)), h('strong', {}, label), h('small', {}, hint)));
  // 長いラベルは文字を小さくする。英数字は全角の約6割の幅として数える
  const width = [...label].reduce((n, c) => n + (c.codePointAt(0) > 0x2e7f ? 1 : 0.6), 0);
  el.style.setProperty('--len', String(Math.max(Math.ceil(width), 4)));
  return el;
}

function compareMiniPreview(card) {
  const blind = isBlindHidden(card);
  const openCompare = (event) => {
    event.stopPropagation();
    openSheet(card.id, 'approve');
  };
  if (compareHasImages(card)) {
    const cols = card.options.length === 2 || card.options.length === 4 ? 'cols-2' : 'cols-3';
    return [
      h('div', { class: `compare-mini-grid ${cols}` }, card.options.map((o) => {
        const thumb = h('div', { class: 'compare-mini-thumb' },
          isVisual(attachmentOf(card, o.attachment_id)) ? thumbOf(card, o.attachment_id, o.label) : h('span', { class: 'compare-mini-empty' }, parseEmbed(o.embed_url ?? '')?.service ?? (o.badge || '?')),
          h('span', { class: 'compare-badge' }, o.badge || ''),
          !blind && card.predicted.includes(o.value) && h('span', { class: 'compare-pred' }, t('compare.recommended')));
        if (isVisual(attachmentOf(card, o.attachment_id))) zoomable(thumb, () => openZoomModal(card, o, null));
        return h('div', { class: 'compare-mini-item' },
          thumb,
          h('span', { class: 'compare-mini-label' }, o.label));
      })),
      h('button', { class: 'button primary wide compare-open-btn', onclick: openCompare }, icon('zoom', 'inline'), t('compare.open')),
    ];
  }
  return [
    h('div', { class: 'compare-mini-list' }, card.options.map((o) => h('div', { class: 'compare-mini-row' },
      h('span', { class: 'compare-badge inline' }, o.badge || ''),
      h('div', { class: 'compare-mini-text' },
        h('strong', {}, o.label, !blind && card.predicted.includes(o.value) && h('span', { class: 'compare-rec' }, ` ${t('compare.recommended')}`)),
        o.desc && h('small', {}, o.desc))))),
    h('button', { class: 'button primary wide compare-open-btn', onclick: openCompare }, icon('zoom', 'inline'), t('compare.open')),
  ];
}

function cardFace(card, page) {
  const project = projectOf(card.project);
  const pages = 1 + card.attachments.length;
  const attachment = card.attachments[page - 1];
  const isCompare = card.kind === 'compare';
  const allowed = canApprove(card);
  const locked = needsSheet(card) || !allowed;
  const lockedLabel = !allowed ? t('auth.slack.cannotApprove') : t(isCompare ? 'compare.open' : 'stamp.locked');
  const stamps = {
    right: stamp(locked ? 'right locked' : 'right', isCompare && allowed ? 'zoom' : 'check',
      locked ? lockedLabel : yesLabel(card),
      t(locked ? 'stamp.lockedHint' : 'stamp.commitHint')),
    left: stamp(canAnswer(card) ? 'left' : 'left locked', 'cross', canAnswer(card) ? card.no_label : t('auth.slack.cannotApprove'),
      t(card.kind === 'choice' || isCompare || !canAnswer(card) ? 'stamp.lockedHint' : 'stamp.commitHint')),
    up: stamp('up', 'up', t('stamp.details'), t('stamp.openHint')),
  };
  const body = attachment
    ? [h('div', { class: 'media' }, media(card, attachment)), h('p', { class: 'caption' }, attachment.caption || attachment.name)]
    : [
      chips(card),
      h('h1', {}, titleText(card)),
      h('div', { class: 'question' }, card.question),
      card.kind === 'choice' && optionList(card, selectedOf(card), (values) => {
        state.choice.set(card.id, values);
        render();
      }, !canAnswer(card)),
      isCompare && compareMiniPreview(card),
      kindFace(card),
      (!allowed || (!isCompare && needsSheet(card)))
        && h('p', { class: 'guard' }, icon('lock', 'inline'), t(allowed ? guardKey(card) : deniedKey(card))),
    ];
  const el = h('article', { class: `card top${isCompare ? ' compare-card' : ''}`, accent: project.color, 'aria-label': titleText(card) },
    h('div', { class: 'bars' }, Array.from({ length: pages }, (_, i) => h('i', { class: i === page ? 'on' : '' }))),
    h('div', { class: 'card-head' }, h('span', { class: 'badge' }, `${project.emoji} ${project.name}`), h('span', { class: 'asker' }, askerText(card))),
    h('div', { class: 'card-body' }, body),
    !isPick(card) && h('div', { class: 'yes-box' }, h('strong', {}, t('yesArrow', { label: card.yes_label })), h('small', {}, t('yesReason', { reason: card.yes_reason }))),
    card.kind === 'choice' && !attachment && h('p', { class: 'reason' }, t('yesReason', { reason: card.yes_reason })),
    h('div', { class: 'card-foot' },
      h('span', {}, pages > 1 && [icon('clip', 'inline'), t('attachments', { count: card.attachments.length })]),
      h('span', { class: 'more' }, t('fullText')),
      h('button', { class: 'info', 'aria-label': t('openDetails'), onclick: () => openSheet(card.id, 'other') }, icon('info'))),
    Object.values(stamps),
  );
  attachSwipe(el, {
    stamps,
    onDragChange: (dragging) => { state.dragging = dragging; },
    onTap: (side, target, at) => {
      // 添付画像は、中央のタップで拡大。左右の端は、これまでどおりページ送り
      const image = target.closest('.media [data-zoom]');
      if (image && at > 0.25 && at < 0.75) {
        image.openZoom();
        return;
      }
      const next = Math.max(0, Math.min(pages - 1, page + (side === 'right' ? 1 : -1)));
      if (next !== page) {
        state.page = { id: card.id, rev: card.rev, n: next };
        render();
      }
    },
    onSwipe: (direction) => {
      if (direction === 'up') openSheet(card.id, 'other');
      else act(card, direction === 'right' ? 'approve' : 'reject', 'swipe');
    },
  });
  return el;
}

function roundButton(cls, iconName, label, onclick, extra = {}) {
  return h('div', { class: `action ${cls}` },
    h('button', { class: 'round', 'aria-label': label, onclick, ...extra }, icon(iconName)),
    h('span', {}, label));
}

// 承認できないカードは、押しても承認にならないボタンにする（詳細は「その他」から開ける）
function approveButton(card) {
  const allowed = !card || canApprove(card);
  const compare = card?.kind === 'compare';
  let label = t('decision.approve');
  if (!allowed) label = t('auth.slack.cannotApprove');
  else if (card) label = compare ? t('compare.open') : needsSheet(card) ? t('stamp.locked') : yesLabel(card);
  return roundButton(card && (needsSheet(card) || !allowed) ? 'locked' : 'approve', compare && allowed ? 'zoom' : 'check',
    label, () => act(card, 'approve', 'button'), { disabled: !card || !canAnswer(card) });
}

function deckView() {
  const list = queue();
  const card = list[0];
  state.topId = card?.id ?? null;
  // 版が変わったら、本文の1ページ目に戻す
  const page = card && state.page.id === card.id && state.page.rev === card.rev ? Math.min(state.page.n, card.attachments.length) : 0;
  const held = activeCards().filter((c) => c.status === 'hold').length;
  return [
    h('div', { class: 'stack' },
      list.length > 1 && h('div', { class: 'card under', 'aria-hidden': 'true' }),
      card ? cardFace(card, page) : h('div', { class: 'empty' },
        h('p', {}, t(state.loaded ? 'empty' : 'loading')),
        held > 0 && h('p', {}, t('heldCount', { count: held })),
        state.loaded && nudgePanel(),
        state.loaded && (() => {
          const svg = icon('refresh', 'inline');
          if (state.refreshing) svg.style.animationDelay = `${-((Date.now() - state.refreshStarted) % SPIN_MS)}ms`;
          return h('button', {
            class: `button refresh${state.refreshing ? ' spinning' : ''}`,
            'data-key': 'refresh',
            disabled: state.refreshing,
            onclick: manualRefresh,
          }, svg, h('span', {}, t(state.refreshing ? 'refreshing' : 'refresh')));
        })())),
    h('div', { class: 'actions deck-actions' },
      roundButton('undo', 'undo', t('undo'), () => undo(), { 'data-undo': true, disabled: !latestUndo() }),
      roundButton('reject', 'cross', card?.no_label ?? t('decision.reject'), () => act(card, 'reject', 'button'), { disabled: !card || !canAnswer(card) }),
      roundButton('other', 'up', t('decision.other'), () => openOther(card), { disabled: !card }),
      approveButton(card),
      // 左の「元に戻す」と同じ幅を右にも確保して、否認・その他・承認を画面の中央にそろえる
      h('div', { 'aria-hidden': 'true' })),
  ];
}

// ---- 未読の回答を AI に知らせる ----

// サーバーも同じ時間は再送しない
const NUDGE_COOLDOWN_MS = 10 * 60_000;

// 回答待ちがすべてなくなったときだけ、知らせる対象を返す。ready は今押して送れるもの。
// settling は、取り消せる回答が含まれていて、押すと確定すること
function nudgeState() {
  const none = { targets: [], ready: [], batch: [], next: 0, done: false, settling: false };
  if (!state.server.t3_notify_available || activeCards().some((c) => c.status === 'open')) return none;
  const now = Date.now() + state.clockSkew;
  const targets = activeCards().filter((c) => c.t3_thread && c.receipt?.unread);
  const cooling = (c) => (c.receipt.nudged_at ? c.receipt.nudged_at + NUDGE_COOLDOWN_MS : 0);
  const undoable = targets.filter((c) => c.receipt.ready_at > now);
  // 自分で確定できない回答（他の人の回答）が残る間は押せない（一部だけを送らないように、そろうまで待つ）
  const locked = undoable.some((c) => state.me && !state.me.admin && c.verdict?.by?.id !== state.me.id);
  const ready = locked ? [] : targets.filter((c) => cooling(c) <= now);
  const later = targets.flatMap((c) => [c.receipt.ready_at ?? 0, cooling(c)]).filter((at) => at > now);
  // 1回で送れるのは100件まで。文言は、実際に送る分で決める
  const batch = ready.slice(0, 100);
  return {
    targets,
    ready,
    batch,
    next: later.length ? Math.min(...later) : 0,
    done: !ready.length && !undoable.length && targets.length > 0 && targets.every((c) => c.receipt.nudged_at),
    settling: batch.some((c) => undoable.includes(c)),
  };
}

let nudgeTimer = 0;

function nudgePanel() {
  const { targets, batch, ready, next, done, settling } = nudgeState();
  clearTimeout(nudgeTimer);
  if (!targets.length) return null;
  // 取り消しの時間や再送の間隔が過ぎたら、押せる状態にする
  if (next) {
    nudgeTimer = setTimeout(() => {
      // ログイン画面や一覧に移った後は、作り直さない（入力中の内容が消えないように）
      if (state.view !== 'deck' || state.login) return;
      state.rendered = null;
      render();
    }, Math.max(0, next - Date.now() - state.clockSkew) + 200);
  }
  return h('div', { class: 'nudge' },
    h('button', {
      class: 'button primary',
      disabled: state.nudging || !ready.length,
      onclick: () => sendNudge(batch, settling),
    }, t(state.nudging ? 'nudge.sending' : done ? 'nudge.done' : settling ? 'nudge.settle' : 'nudge.button')),
    h('p', { class: 'note' }, t('nudge.count', { count: targets.length })));
}

// settle は、ボタンに「確定して」と出ているときだけ true にする
async function sendNudge(cards, settle) {
  if (state.nudging) return;
  state.nudging = true;
  render();
  try {
    const ids = cards.map((c) => c.id);
    const { sent, skipped } = await api('/api/notify-unread', { card_ids: ids, ...(settle ? { settle: true } : {}) });
    // 確定した回答は、もう元に戻せない
    if (settle) {
      state.undo = state.undo.filter((u) => !ids.includes(u.cardId));
      tickUndo();
    }
    const reasons = ['waiting', 'archived', 'failed', 'busy'].filter((r) => skipped.some((s) => s.reason === r));
    const lines = [sent.length ? t('nudge.sent', { count: sent.length }) : '', ...reasons.map((r) => t(`nudge.${r}`))].filter(Boolean);
    if (lines.length) notify(lines.join(' '));
    await refresh();
  } catch (error) {
    notify(error.message);
  } finally {
    state.nudging = false;
    render();
  }
}

// ---- 一覧 ----

const LIST_TABS = {
  waiting: ['status.open', (c) => c.status === 'open'],
  hold: ['status.hold', (c) => c.status === 'hold'],
  done: ['status.answered', (c) => ['answered', 'returned', 'closed'].includes(c.status)],
};

function select(label, value, options, onchange) {
  const el = h('select', { 'aria-label': label, onchange: (event) => onchange(event.target.value) },
    h('option', { value: '' }, t('filter.every', { label })),
    options.map((o) => h('option', { value: o }, t('filter.value', { label, value: o }))));
  el.value = value;
  return el;
}

function listView() {
  const scoped = activeCards().filter((c) =>
    (!state.project || c.project === state.project)
    && (!state.asker || c.asker === state.asker)
    && (!state.complexity || String(c.complexity) === state.complexity));
  const rows = scoped.filter(LIST_TABS[state.listTab][1]).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const askers = [...new Set(activeCards().map((c) => c.asker))].sort();
  return [
    h('div', { class: 'tabs', role: 'tablist' }, Object.entries(LIST_TABS).map(([key, [label, match]]) =>
      h('button', {
        role: 'tab',
        'aria-selected': String(state.listTab === key),
        onclick: () => { state.listTab = key; render(); },
      }, `${t(label)} ${scoped.filter(match).length}`))),
    h('div', { class: 'selects' },
      select(t('filter.asker'), state.asker, askers, (v) => { state.asker = v; render(); }),
      select(t('filter.complexity'), state.complexity, ['1', '2', '3'], (v) => { state.complexity = v; render(); })),
    h('ul', { class: 'rows' }, rows.map((c) => {
      const project = projectOf(c.project);
      const tone = verdictTone(c);
      const meta = [
        c.asker,
        c.status === 'open' && t(`urgency.${c.urgency}`),
        c.blocking && c.status === 'open' && t('blockedShort'),
        c.risk === 'high' && t('important'),
        c.status !== 'open' && c.verdict?.answered_at && dateText(c.verdict.answered_at),
        c.receipt?.unread && t('receipt.badge'),
      ].filter(Boolean).join(' · ');
      return h('li', {}, h('button', { accent: project.color, onclick: () => openSheet(c.id, c.verdict?.decision ?? 'other') },
        h('span', { class: 'dot', 'aria-label': project.name }, project.emoji),
        h('span', { class: 'row-main' }, h('strong', {}, titleText(c)), h('small', {}, meta)),
        // 保留のタブでは、どれも保留なので印を省いて、件名を広く出す
        tone && state.listTab !== 'hold' && h('span', { class: 'verdict-pill', 'data-verdict': tone },
          icon(verdictIcon(tone), 'inline'), verdictLabel(c))),
      canFinish(c) && finishButton(c, 'row-finish'));
    })),
    !rows.length && h('p', { class: 'empty' }, t('noCards')),
  ];
}

// ---- 設定 ----

const EMOJIS = ['🎲', '🌐', '📱', '🛠️', '📚', '🎨', '🧪', '📦', '🚀', '💰', '📝', '🎮', '🎵', '🛒', '🏠', '⚙️'];
// 回答の色（緑・赤・青・橙）と紛らわしくない色
const COLORS = ['#6d4ad9', '#9c36b5', '#c2378f', '#3f4a9e', '#0f8a8a', '#4a5568', '#8a5a2b', '#7a7d1f'];
const INTERVALS = [5, 10, 15, 30, 60, 120, 180, 360, 720, 1440];
const intervalText = (m) => (m < 60 || m % 60 ? t('interval.minutes', { n: m }) : m === 1440 ? t('interval.daily') : t('interval.hours', { n: m / 60 }));
const clock = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

// strict で確認が要る項目（サーバーも同じ判定をする）
const SAFETY = ['paused', 'notify_normal', 'notify_urgent', 'card_guidelines', 'allow_swipe_high_risk', 'quiet_start', 'quiet_end'];
const needsConfirm = (current, patch) => SAFETY.some((key) => key in patch && patch[key] !== current[key]);

async function saveSettings(url, body, current = state.settings) {
  try {
    if (!await send(url, body, needsConfirm(current, body))) state.rendered = '';
  } catch (error) {
    notify(error.message);
    state.rendered = ''; // 画面の表示を、保存されている値に戻す
  }
  await refresh();
}
const saveProject = (slug, patch) => saveSettings(`/api/projects/${slug}`, patch, projectOf(slug));

function toggle(key, label, checked, onchange, { note, disabled } = {}) {
  return h('div', { class: 'field' },
    h('div', { class: 'row' },
      h('span', {}, label),
      h('button', { class: 'switch', role: 'switch', 'data-key': key, 'aria-label': label, 'aria-checked': String(checked), disabled, onclick: () => onchange(!checked) }, h('i'))),
    note && h('small', {}, note));
}

function choose(key, label, value, options, onchange) {
  const el = h('select', { 'data-key': key, onchange: (event) => onchange(typeof value === 'number' ? Number(event.target.value) : event.target.value) },
    options.map(([v, text]) => h('option', { value: String(v) }, text)));
  el.value = String(value);
  return h('label', { class: 'field row pick' }, h('span', {}, label), el);
}

function timeField(key, label, value, onsave) {
  const el = h('input', { type: 'time', 'data-key': key, onblur: () => { if (el.value && el.value !== value) onsave(el.value); } });
  el.value = value;
  return h('label', { class: 'field row pick' }, h('span', {}, label), el);
}

const group = (title, ...content) => h('div', { class: 'group' }, h('h3', {}, title), content);

// 通知の設定は、ここに集める。manage は、全体の設定を変えられる人だけ
function notificationSettings(manage) {
  const { quiet_start: start, quiet_end: end, digest_minutes: minutes } = state.settings;
  const save = (patch) => saveSettings('/api/settings', patch);
  return h('div', { class: 'box notifications' },
    h('h2', {}, t('settings.notifications')),
    pushSettings(),
    manage && [
      group(t('settings.digest'),
        choose('interval', t('settings.interval'), minutes, intervalOptions(minutes), (v) => save({ digest_minutes: v })),
        digestTiming('', state.settings, save),
        h('small', {}, t('settings.digestNote'))),
      h('div', { class: 'group' },
        toggle('notify_idle', t('settings.notifyIdle'), state.settings.notify_idle, (on) => save({ notify_idle: on }),
          { note: t('settings.notifyIdleNote') })),
      h('div', { class: 'group' },
        toggle('quiet', t('settings.quiet'), Boolean(start), (on) => save(on ? { quiet_start: '23:00', quiet_end: '07:00' } : { quiet_start: '', quiet_end: '' }),
          { note: t('settings.quietNote') }),
        start && [
          timeField('quiet_start', t('settings.start'), start, (v) => save({ quiet_start: v })),
          timeField('quiet_end', t('settings.end'), end, (v) => save({ quiet_end: v })),
        ]),
      h('div', { class: 'group' },
        h('div', { class: 'field' },
          h('div', { class: 'row' },
            h('span', {}, t('settings.test')),
            h('button', {
              class: 'button', 'data-key': 'test', disabled: !state.server.notify_configured,
              onclick: async () => {
                try {
                  await api('/api/notifications/test', {});
                  notify(t('settings.testSent'));
                } catch (error) {
                  notify(error.message);
                }
              },
            }, t('settings.send'))),
          !state.server.notify_configured && h('small', {}, t('settings.noNtfy')))),
    ]);
}

function globalSettings() {
  const { language, project_order: order } = state.settings;
  const save = (patch) => saveSettings('/api/settings', patch);
  return h('div', { class: 'box' },
    group(t('settings.global'),
      choose('language', t('settings.language'), language,
        [['', t('settings.languageDefault', { name: LANGUAGES[state.server.default_language ?? state.lang] })], ...Object.entries(LANGUAGES)],
        (v) => save({ language: v })),
      choose('project_order', t('settings.projectOrder'), order,
        ['recent', 'manual', 'name'].map((v) => [v, t(`settings.order.${v}`)]), (v) => save({ project_order: v })),
      state.server.wait_command_available && toggle('wait_command', t('settings.waitCommand'), state.settings.wait_command, (on) => save({ wait_command: on }),
        { note: t('settings.waitCommandNote') })));
}

function reasonsText(project, key) {
  return state.drafts.get(`${project.slug}.${key}`) ?? project.reasons[key].join('\n');
}

function instructionForm(project) {
  const guidelinesKey = `${project.slug}.guidelines`;
  const save = h('button', { class: 'button primary', 'data-key': `${project.slug}.save` }, t('save'));
  const dirty = () => ['guidelines', 'approve', 'reject', 'other'].some((k) => state.drafts.has(`${project.slug}.${k}`));
  const area = (key, label, value, saved, rows) => {
    const el = h('textarea', {
      rows, 'data-key': `${project.slug}.${key}`,
      oninput: () => {
        if (el.value === saved) state.drafts.delete(`${project.slug}.${key}`);
        else state.drafts.set(`${project.slug}.${key}`, el.value);
        save.disabled = !dirty();
      },
    });
    el.value = value;
    return h('label', { class: 'field' }, h('span', {}, label), el);
  };
  save.disabled = !dirty();
  save.addEventListener('click', async () => {
    save.disabled = true;
    const lines = (key) => reasonsText(project, key).split('\n').map((v) => v.trim()).filter(Boolean);
    const keys = ['guidelines', 'approve', 'reject', 'other'].map((k) => `${project.slug}.${k}`);
    const sent = keys.map((k) => state.drafts.get(k));
    try {
      const patch = {
        card_guidelines: (state.drafts.get(guidelinesKey) ?? project.card_guidelines).trim(),
        reasons: { approve: lines('approve'), reject: lines('reject'), other: lines('other') },
      };
      if (!await send(`/api/projects/${project.slug}`, patch, needsConfirm(project, patch))) {
        save.disabled = false;
        return;
      }
      // 送信中に書き足した分は、入力途中として残す
      keys.forEach((k, i) => { if (state.drafts.get(k) === sent[i]) state.drafts.delete(k); });
      notify(t('saved'));
      await refresh();
    } catch (error) {
      notify(error.message);
      save.disabled = false;
    }
  });
  return group(t('project.instructions'),
    area('guidelines', t('project.guidelines'), state.drafts.get(guidelinesKey) ?? project.card_guidelines, project.card_guidelines, '4'),
    DECISIONS.map((key) =>
      area(key, t('project.reasons', { label: t(`decision.${key}`) }), reasonsText(project, key), project.reasons[key].join('\n'), '3')),
    save);
}

function projectPanel(p, index) {
  const set = (patch) => saveProject(p.slug, patch);
  const colors = COLORS.includes(p.color) ? COLORS : [p.color, ...COLORS];
  const name = h('input', { type: 'text', maxlength: '60', 'data-key': `${p.slug}.name`, onchange: () => { name.blur(); set({ name: name.value }); } });
  name.value = p.name;
  // maxlength は絵文字を数文字と数えるので付けない（1文字かどうかはサーバーが確かめる）
  const custom = h('input', {
    type: 'text', 'data-key': `${p.slug}.custom`, onfocus: () => custom.select(),
    onchange: () => { custom.blur(); if (custom.value.trim()) set({ emoji: custom.value }); else custom.value = p.emoji; },
  });
  custom.value = p.emoji;
  const body = h('div', { class: 'project-body' },
    group(t('project.visibility'),
      toggle(`${p.slug}.paused`, t('project.pause'), p.paused, (on) => set({ paused: on }), { note: t('project.pauseNote') }),
      h('div', { class: 'field row' },
        h('span', {}, t('project.order')),
        h('span', { class: 'buttons' },
          h('button', { class: 'button', 'data-key': `${p.slug}.up`, disabled: index === 0, onclick: () => set({ position: index }) }, icon('up', 'inline'), t('project.up')),
          h('button', { class: 'button', 'data-key': `${p.slug}.down`, disabled: index === state.projects.length - 1, onclick: () => set({ position: index + 2 }) }, icon('down', 'inline'), t('project.down'))))),
    group(t('project.look'),
      h('label', { class: 'field' }, h('span', {}, t('project.name')), name),
      h('div', { class: 'field' }, h('span', {}, t('project.icon')),
        h('div', { class: 'swatches' }, EMOJIS.map((e) => h('button', {
          class: 'emoji', 'data-key': `${p.slug}.emoji.${e}`, 'aria-pressed': String(e === p.emoji), 'aria-label': t('project.iconOption', { emoji: e }), onclick: () => set({ emoji: e }),
        }, e)))),
      h('label', { class: 'field row' }, h('span', {}, t('project.iconCustom')), custom),
      h('div', { class: 'field' }, h('span', {}, t('project.color')),
        h('div', { class: 'swatches' }, colors.map((c) => h('button', {
          class: 'color', accent: c, 'data-key': `${p.slug}.color.${c}`, 'aria-pressed': String(c === p.color), 'aria-label': t('project.colorOption', { color: c }), onclick: () => set({ color: c }),
        }))))),
    group(t('project.notifications'),
      toggle(`${p.slug}.normal`, t('project.notifyNormal'), p.notify_normal, (on) => set({ notify_normal: on })),
      toggle(`${p.slug}.urgent`, t('project.notifyUrgent'), p.notify_urgent, (on) => set({ notify_urgent: on })),
      // 0 は「全体と同じ」
      choose(`${p.slug}.interval`, t('project.interval'), p.digest_inherit ? 0 : p.digest_minutes,
        [[0, t('project.sameInterval', { interval: intervalText(state.settings.digest_minutes) })], ...intervalOptions(p.digest_minutes)],
        (v) => set({ digest_minutes: v })),
      !p.digest_inherit && digestTiming(`${p.slug}.`, p, set)),
    state.server.wait_command_available && group(t('project.agent'),
      toggle(`${p.slug}.wait`, t('settings.waitCommand'), state.settings.wait_command && p.wait_command, (on) => set({ wait_command: on }), {
        disabled: !state.settings.wait_command,
        note: state.settings.wait_command ? undefined : t('project.waitCommandOff'),
      })),
    group(t('project.safety'),
      toggle(`${p.slug}.risk`, t('project.risk'), p.allow_swipe_high_risk, (on) => set({ allow_swipe_high_risk: on }), {
        disabled: !state.server.high_risk_swipe_available,
        note: t(state.server.high_risk_swipe_available ? 'project.riskOff' : 'project.riskUnavailable'),
      })),
    instructionForm(p));
  const summary = h('summary', { 'data-key': `${p.slug}.summary` },
    h('span', { class: 'swatch' }),
    h('span', { class: 'title' }, `${p.emoji} ${p.name}`),
    p.paused && h('span', { class: 'chip warn' }, t('project.paused')),
    !p.paused && !(p.notify_normal && p.notify_urgent) && h('span', { class: 'chip' }, t(!p.notify_normal && !p.notify_urgent ? 'project.muted' : 'project.partlyMuted')),
    icon('down', 'chevron'));
  const details = h('details', { class: 'project', accent: p.color, open: state.open.has(p.slug) }, summary, body);
  // プロジェクトの開閉を高さ＋フェードで滑らかに動かす
  let anim = null;
  summary.addEventListener('click', (event) => {
    event.preventDefault();
    const opening = !details.open || details.classList.contains('closing');
    anim?.cancel();
    details.classList.remove('closing');
    if (reducedMotion()) {
      details.open = opening;
      opening ? state.open.add(p.slug) : state.open.delete(p.slug);
      return;
    }
    if (opening) {
      details.open = true;
      state.open.add(p.slug);
      const target = body.scrollHeight;
      body.style.overflow = 'hidden';
      anim = body.animate([{ height: '0px', opacity: 0 }, { height: `${target}px`, opacity: 1 }], { duration: 240, easing: EASE });
      anim.onfinish = () => { body.style.overflow = ''; anim = null; };
      anim.oncancel = () => { body.style.overflow = ''; };
    } else {
      const start = body.scrollHeight;
      details.classList.add('closing');
      state.open.delete(p.slug);
      body.style.overflow = 'hidden';
      anim = body.animate([{ height: `${start}px`, opacity: 1 }, { height: '0px', opacity: 0 }], { duration: 200, easing: EASE });
      anim.onfinish = () => {
        details.open = false;
        details.classList.remove('closing');
        body.style.overflow = '';
        anim = null;
      };
      anim.oncancel = () => {
        details.classList.remove('closing');
        body.style.overflow = '';
      };
    }
  });
  return details;
}

async function deviceAction(url, confirm, after, body = {}) {
  try {
    const res = await send(url, body, confirm);
    if (!res) return;
    after(res);
  } catch (error) {
    notify(error.message);
  }
  state.rendered = '';
  await refresh();
  render();
}

const codeActive = () => Boolean(state.code) && Date.parse(state.code.expires_at) > Date.now();

function qrImage(rows) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${rows.length} ${rows.length}`);
  svg.setAttribute('class', 'qr');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', t('auth.add.qr'));
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', rows.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join(''));
  svg.append(path);
  return svg;
}

// 共有の機能（AirDrop やメッセージ）がなければ、コピーする
async function shareLink(url) {
  try {
    if (navigator.share) await navigator.share({ url });
    else {
      await navigator.clipboard.writeText(url);
      notify(t('auth.add.copied'));
    }
  } catch (error) {
    if (error.name !== 'AbortError') notify(error.message);
  }
}

// 別の端末を追加する手順
function addDevicePanel() {
  const { code, url, qr, expires_at: expires } = state.code;
  const time = new Date(expires).toLocaleTimeString(state.lang, { hour: '2-digit', minute: '2-digit' });
  return h('div', { class: 'field add-device' },
    h('strong', {}, t('auth.add.title')),
    h('small', {}, t('auth.add.valid', { time })),
    url ? [
      h('p', {}, t('auth.add.open')),
      qrImage(qr),
      h('button', { class: 'button wide', 'data-key': 'shareLink', onclick: () => shareLink(url) },
        t(navigator.share ? 'auth.add.share' : 'auth.add.copy')),
      h('p', {}, t('auth.add.then')),
      h('ul', {}, h('li', {}, t('auth.add.sameAccount')), h('li', {}, t('auth.add.otherDevice'))),
      h('p', {}, t('auth.add.manual')),
    ] : h('p', {}, t('auth.add.codeOnly')),
    h('strong', { class: 'code' }, code),
    h('button', {
      class: 'button', 'data-key': 'cancelCode',
      onclick: () => deviceAction('/api/auth/code/cancel', false, () => { state.code = null; }),
    }, t('auth.add.cancel')));
}

function deviceSettings() {
  return h('div', { class: 'box' },
    group(t('auth.devices'),
      state.devices.map((d) => h('div', { class: 'field row' },
        h('span', {}, d.current ? t('auth.thisDevice', { name: d.name }) : d.name,
          h('small', { class: 'block' }, t('auth.deviceDates', { created: dateText(d.created_at), used: dateText(d.last_used_at) }))),
        h('button', {
          class: 'button', 'data-key': `device.${d.id}`, disabled: state.devices.length === 1,
          onclick: () => {
            if (confirm(t('auth.removeConfirm', { name: d.name }))) deviceAction(`/api/auth/devices/${d.id}/remove`, true, () => {});
          },
        }, t('auth.remove')))),
      codeActive() && addDevicePanel(),
      h('div', { class: 'field row' },
        h('button', { class: 'button', 'data-key': 'addDevice', onclick: async () => {
          await deviceAction('/api/auth/code', true, (res) => { state.code = res; });
          // 手順はボタンの上に出るので、先頭が見える位置へ動かす
          document.querySelector('.add-device')?.scrollIntoView({ block: 'start' });
        } }, t('auth.addDevice')),
        h('button', {
          class: 'button', 'data-key': 'logout',
          onclick: logOut,
        }, t('auth.logout')))));
}

// ---- 認証のお知らせと、設定の変更リクエスト ----

const changeValue = (field, value) => {
  if (field === 'quiet') return value || t('change.off');
  if (typeof value === 'boolean') return t(value ? 'change.on' : 'change.off');
  return value;
};

function alerts() {
  const latest = state.notices[0];
  return [
    latest && h('div', { class: 'alert' },
      h('ul', {}, state.notices.map((n) => h('li', {}, `${dateText(n.at)}　${t(`notice.${n.kind}`, n.params)}`))),
      h('button', {
        class: 'button', onclick: () => deviceAction('/api/auth/seen', false, () => {}, { id: latest.id }),
      }, t('auth.seen'))),
    state.requests.length > 0 && h('button', { class: 'alert requests', onclick: openRequests },
      icon('alert', 'inline'), t('change.pending', { count: state.requests.length })),
  ];
}

async function decide(request, decision) {
  try {
    const res = await send(`/api/requests/${request.id}`, { decision }, decision === 'approve');
    if (!res) return;
    notify(t(decision === 'approve' ? 'change.approved' : 'change.rejected'));
  } catch (error) {
    notify(error.message);
  }
  await refresh();
  render();
}

const requestKey = () => state.requests.map((r) => r.id).join();

function openRequests() {
  closeZoomModal();
  if (!state.requests.length) return closeSheet();
  const item = (request) => {
    const project = request.project && projectOf(request.project);
    return h('div', { class: 'box group' },
      h('div', { class: 'card-head' },
        h('strong', {}, t(`change.field.${request.field}`)),
        h('span', { class: 'asker' }, project ? `${project.emoji} ${project.name}（${project.slug}）` : t('settings.global'))),
      h('dl', { class: 'diff' },
        h('dt', {}, t('change.before')), h('dd', {}, changeValue(request.field, request.before)),
        h('dt', {}, t('change.after')), h('dd', {}, changeValue(request.field, request.after))),
      h('div', { class: 'buttons' },
        h('button', { class: 'button reject', onclick: () => decide(request, 'reject') }, t('change.reject')),
        h('button', { class: 'button approve', onclick: () => decide(request, 'approve') }, t('change.approve'))));
  };
  const still = $('sheet').querySelector('.dialog:not(.closing)') ? ' still' : '';
  const scroll = $('sheet').querySelector('.dialog-body')?.scrollTop ?? 0;
  const dialog = h('div', { class: `dialog${still}`, role: 'dialog', 'aria-modal': 'true', tabindex: '-1', 'aria-label': t('change.title') },
    h('div', { class: 'dialog-head' },
      h('h2', {}, t('change.title')),
      h('button', { class: 'close', 'aria-label': t('close'), onclick: closeSheet }, icon('cross'))),
    h('div', { class: 'dialog-body' }, h('p', { class: 'reason' }, t('change.note')), state.requests.map(item)));
  state.sheet = { requests: requestKey() };
  $('sheet').replaceChildren(h('div', { class: `backdrop${still}`, onclick: closeSheet }), dialog);
  $('app').inert = true;
  dialog.querySelector('.dialog-body').scrollTop = scroll;
  if (!still) dialog.focus();
  return undefined;
}

function themePreview(mode) {
  return h('div', { class: `theme-preview ${mode}`, 'aria-hidden': 'true' },
    h('div', { class: 'tp-bar' }),
    h('div', { class: 'tp-card' },
      h('span', { class: 'tp-pill' }),
      h('span', { class: 'tp-line long' }),
      h('span', { class: 'tp-line short' }),
      h('span', { class: 'tp-box' })),
    h('div', { class: 'tp-dots' },
      h('span', { class: 'tp-dot no' }),
      h('span', { class: 'tp-dot other' }),
      h('span', { class: 'tp-dot yes' })));
}

function appearanceSettings() {
  const active = effectiveTheme();
  const option = (mode) => h('button', {
    class: 'theme-option',
    role: 'radio',
    'data-key': `theme-${mode}`,
    'aria-checked': String(active === mode),
    onclick: () => setTheme(mode),
  },
  themePreview(mode),
  h('span', {}, t(`theme.${mode}`)),
  h('span', { class: 'theme-radio', 'aria-hidden': 'true' }, icon('check')));
  return h('div', { class: 'box' },
    group(t('settings.appearance'),
      h('div', { class: 'theme-cards', role: 'radiogroup', 'aria-label': t('settings.appearance') },
        option('light'),
        option('dark')),
      h('div', { class: 'theme-auto' },
        toggle('theme-auto', t('theme.auto'), state.theme === 'auto', () => setTheme(state.theme === 'auto' ? effectiveTheme() : 'auto')))),
    group(t('settings.textSize'),
      h('div', { class: 'compare-tabs text-sizes', role: 'radiogroup', 'aria-label': t('settings.textSize') },
        TEXT_SIZES.map((size) => h('button', {
          role: 'radio',
          type: 'button',
          'data-key': `text-${size}`,
          'data-size': size,
          'aria-checked': String(state.textSize === size),
          onclick: () => setTextSize(size),
        }, t(`textSize.${size}`))))));
}

// Slack ログインの自分の欄
function accountSettings() {
  return h('div', { class: 'box group' },
    h('div', { class: 'field row' },
      h('span', {}, t('auth.slack.account', { name: state.me.name }),
        state.me.admin && h('small', { class: 'block' }, t('auth.slack.admin'))),
      h('button', { class: 'button', 'data-key': 'logout', onclick: logOut }, t('auth.logout'))));
}

// サーバーで取り消せなかったときは、ログインしたままにする（取り消せたように見せない）
async function logOut() {
  // Slack ログインでは、共有の端末に件名が届き続けないように、先にこの端末の通知を解除する
  const warning = state.me ? await dropSubscription() : '';
  await deviceAction('/api/auth/logout', false, () => { forget(); });
  if (warning) notify(warning);
}

function settingsView() {
  // Slack ログインで管理者でなければ、自分の名前とログアウト、この端末の通知と表示だけ
  if (state.me && !state.me.admin) return [accountSettings(), notificationSettings(false), appearanceSettings()];
  return [
    h('p', { class: 'hint' }, t('settings.hint')),
    state.me ? accountSettings() : state.server.auth !== 'off' && deviceSettings(),
    notificationSettings(true),
    appearanceSettings(),
    globalSettings(),
    h('div', { class: 'box' }, h('small', {}, t('settings.fixedRuleTitle')), h('p', {}, t('settings.fixedRule'))),
    state.projects.map(projectPanel),
  ];
}

// ---- 描画 ----

function renderNav() {
  const item = (view, iconName, label) => h('button', {
    'aria-current': state.view === view ? 'page' : null,
    onclick: () => { state.view = view; render(); },
  }, icon(iconName), h('span', {}, label));
  $('nav').replaceChildren(item('deck', 'cards', t('nav.deck')), item('list', 'list', t('nav.list')), item('settings', 'settings', t('nav.settings')));
}

// 本文が入りきらないときは、質問の文字を段階的に小さくする。それでも切れる場合は続きがあると示す
function fitCard(body) {
  if (!body) return;
  const overflows = () => body.scrollHeight > body.clientHeight;
  for (const size of ['small', 'smaller']) {
    if (overflows()) body.querySelector('.question')?.classList.add(size);
  }
  body.classList.toggle('clipped', overflows());
  // 添付のページでは、本文を読んだかは変わらない
  const card = cardById(state.topId);
  if (!card || !body.querySelector('.question')) return;
  const key = commentKey(card);
  state.clipped[overflows() ? 'add' : 'delete'](key);
  state.read[overflows() ? 'delete' : 'add'](key);
}

// 見た目に関わる値が変わったときだけ作り直す（定期読み込みで操作を邪魔しない）
function renderKey() {
  const common = [state.login, state.login && [location.hash, state.slackError], state.me, state.linkedCode, state.notices.map((n) => n.id), state.requests.map((r) => r.id)];
  if (state.view === 'settings') {
    return JSON.stringify([common, state.view, state.loaded, state.lang, state.projects, state.settings, state.server, state.devices, state.code, codeActive(), state.push, state.pushId]);
  }
  const nudge = nudgeState();
  return JSON.stringify([
    common, state.nudging, nudge.targets.map((c) => c.id), nudge.ready.map((c) => c.id), nudge.next, nudge.done, nudge.settling, state.view, state.lang, state.project, state.asker, state.complexity, state.listTab, state.page, [...state.choice],
    [...state.pending], state.loaded, state.projects, state.cards.map((c) => [c.id, c.rev, c.status, c.verdict?.response_id, c.receipt?.unread]),
  ]);
}

let shown = { view: null, topId: null, page: 0 };

// 設定画面は、入力中と押している間は作り直さない（入力やタップが失われるため）
const editing = () => state.view === 'settings' && shown.view === 'settings'
  && (state.pressing || ($('main').contains(document.activeElement) && document.activeElement.matches('input, textarea')));

function render() {
  if (state.dragging || editing()) return;
  // カードのタブで、選んでいたプロジェクトの回答待ちがなくなったら「すべて」に戻す
  if (state.view === 'deck' && state.loaded && state.project
    && !activeCards().some((c) => c.status === 'open' && c.project === state.project)) state.project = null;
  const key = renderKey();
  if (key === state.rendered) return;
  state.rendered = key;
  const main = $('main');
  if (state.login) {
    $('header').replaceChildren();
    $('nav').replaceChildren();
    $('nav').hidden = true;
    main.className = 'settings login';
    main.replaceChildren(...loginView().filter(Boolean));
    return;
  }
  // どのプロジェクトにも役割がない人には、何も出さずに理由を伝える
  if (state.me && !state.me.admin && !Object.keys(state.me.roles).length) {
    $('header').replaceChildren();
    $('nav').hidden = true;
    main.className = 'settings login';
    main.replaceChildren(h('p', { class: 'guard' }, t('auth.slack.noAccess')), accountSettings());
    return;
  }
  $('nav').hidden = false;
  const title = state.view === 'deck' ? null : t(`title.${state.view}`);
  $('header').replaceChildren(...[
    ...alerts(),
    title && h('h1', {}, title),
    state.view !== 'settings' && projectFilters(),
  ].filter(Boolean));
  const focused = main.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  main.className = state.view;
  const views = { deck: deckView, list: listView, settings: settingsView };
  main.replaceChildren(...views[state.view]().flat().filter(Boolean));
  // 保存で作り直しても、操作していた場所にフォーカスを戻す
  if (focused) [...main.querySelectorAll('[data-key]')].find((el) => el.dataset.key === focused)?.focus({ preventScroll: true });
  fitCard(main.querySelector('.card.top .card-body'));
  // 本文が切れているカードは、右に引いても詳細が開く
  const hint = main.querySelector('.card.top .stamp.right small');
  const top = cardById(state.topId);
  if (hint && top && !state.read.has(commentKey(top))) hint.textContent = t('stamp.lockedHint');
  renderNav();
  // 切り替わったときだけ動かす（選択肢の操作や定期読み込みでは動かさない）
  const currentPage = state.topId && state.page.id === state.topId ? state.page.n : 0;
  if (shown.view && shown.view !== state.view) enter(main, { opacity: 0, transform: 'translateY(8px)' }, 180);
  else if (state.view === 'deck' && shown.topId && shown.topId !== state.topId) {
    enter(main.querySelector('.card.top'), { opacity: .85, transform: 'translateY(4px) scale(.985)' }, 160);
  } else if (state.view === 'deck' && shown.topId && shown.topId === state.topId && shown.page !== currentPage) {
    const dir = currentPage > shown.page ? 1 : -1;
    enter(main.querySelector('.card.top .card-body'), { opacity: .25, transform: `translateX(${dir * 16}px)` }, 180);
  }
  shown = { view: state.view, topId: state.topId, page: currentPage };
}

// ---- 詳細シート ----

function closeZoomModal() {
  if (state.zoomClose) {
    const close = state.zoomClose;
    state.zoomClose = null;
    close();
  }
}

function closeSheet() {
  closeZoomModal();
  state.sheet = null;
  $('app').inert = false;
  const nodes = [...$('sheet').children];
  if (!nodes.length || nodes[0].classList.contains('closing')) return;
  for (const node of nodes) node.classList.add('closing');
  setTimeout(() => nodes.forEach((node) => node.remove()), reducedMotion() ? 0 : 200);
}

// 行ベースの LCS 差分（200×200 行を超えたら単純置換にフォールバック）
function diffLines(baseText, nextText) {
  const a = String(baseText ?? '').split('\n');
  const b = String(nextText ?? '').split('\n');
  const m = a.length;
  const n = b.length;
  if (m * n > 40_000) {
    return [
      ...a.map((line) => ({ kind: 'del', text: line })),
      ...b.map((line) => ({ kind: 'add', text: line })),
    ];
  }
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: 'eq', text: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: 'del', text: a[i] });
      i += 1;
    } else {
      out.push({ kind: 'add', text: b[j] });
      j += 1;
    }
  }
  while (i < m) out.push({ kind: 'del', text: a[i++] });
  while (j < n) out.push({ kind: 'add', text: b[j++] });
  return out;
}

function focusCrop(url, box, label, badgeText, onclick) {
  const inner = h('div', { class: 'focus-crop-img' });
  inner.style.aspectRatio = `${box.w} / ${box.h}`;
  const img = h('img', {
    src: url,
    alt: label,
    draggable: 'false',
    onload: () => {
      if (img.naturalWidth && img.naturalHeight) {
        inner.style.aspectRatio = String((img.naturalWidth * box.w) / (img.naturalHeight * box.h));
      }
    },
  });
  img.style.width = `${(1 / box.w) * 100}%`;
  img.style.height = `${(1 / box.h) * 100}%`;
  img.style.left = `${-(box.x / box.w) * 100}%`;
  img.style.top = `${-(box.y / box.h) * 100}%`;
  inner.append(img);
  return h('button', { class: 'focus-crop', type: 'button', onclick },
    inner,
    h('span', { class: 'focus-crop-label' }, badgeText ? `${badgeText} ` : '', label));
}

function showViewer(options) {
  closeZoomModal();
  state.zoomClose = openViewer({ h, icon, t, ...options, onClose: () => { state.zoomClose = null; } });
}

function openZoomModal(card, opt, sheet, onSelect) {
  const media = (id) => ({ url: attachmentUrl(card, id), video: attachmentOf(card, id).kind === 'video' });
  // 左右に出せるもの：画像か動画のある候補と、参照（基準）。左右とも、ドロップダウンで切り替える
  const items = [
    ...card.options.filter((o) => isVisual(attachmentOf(card, o.attachment_id)))
      .map((o) => ({ label: `${o.badge} ${o.label}`.trim(), ...media(o.attachment_id), value: o.value, badge: o.badge })),
    ...(card.references ?? []).filter((r) => isVisual(attachmentOf(card, r.attachment_id)))
      .map((r) => ({ label: r.label, ...media(r.attachment_id) })),
  ];
  const left = items.findIndex((item) => item.value === opt.value);
  if (left < 0) return;
  // 右の初期値は、基準の参照があればその先頭、なければ別の候補
  let right = items.findIndex((item) => item.value === undefined);
  if (right < 0) right = items.findIndex((item, i) => i !== left);
  // 候補どうしは、押したほうに関係なく、カードに並んでいる順に置く（A が左・上、B が右・下）
  const [first, second] = right >= 0 && items[right].value !== undefined && right < left ? [right, left] : [left, right];
  const canPick = card.status !== 'closed' && sheet?.editing;
  showViewer({ items, left: first, right: second, onPick: canPick ? onSelect : undefined });
}

// 添付や送った画像の拡大。同じカードの画像どうしは、ドロップダウンで切り替える
function openImages(items, url) {
  showViewer({ items, left: Math.max(0, items.findIndex((item) => item.url === url)) });
}

function openEmbeds(items, active, onPick) {
  closeZoomModal();
  const shown = items.filter((item) => item.src);
  state.zoomClose = openEmbedViewer({ h, icon, t, items: shown, active: shown.indexOf(items[active]), onPick, onClose: () => { state.zoomClose = null; } });
}

// タップやピンチアウトで拡大できるようにする
function zoomable(el, open) {
  el.dataset.zoom = '';
  el.openZoom = open;
  return el;
}

function openAudio(card, sheet, onSelect) {
  closeZoomModal();
  const tracks = audioTracks(card);
  const active = tracks.findIndex((track) => sheet.selected.includes(track.value));
  const canPick = card.status !== 'closed' && sheet.editing;
  state.zoomClose = openCompareAudio({
    h, icon, t, tracks, active, matched: card.match_loudness !== false, onPick: canPick ? onSelect : undefined, onClose: () => { state.zoomClose = null; },
  });
}

const imageItems = (card) => card.attachments.filter((a) => a.kind === 'image')
  .map((a) => ({ label: a.caption || a.name, url: fileUrl(card, a) }));

function compareView(card, sheet, onChange) {
  const blind = isBlindHidden(card);
  const hasImages = compareHasImages(card);
  const textRef = (card.references ?? []).find((r) => r.text);
  const textRefs = (card.references ?? []).filter((r) => r.text);
  const hasDiff = textRefs.length > 0 && card.options.some((o) => o.detail);
  const imgRefs = (card.references ?? []).filter((r) => isVisual(attachmentOf(card, r.attachment_id)));
  const box = h('div', { class: `compare-view${sheet.editing ? '' : ' readonly'}` });

  const toggleValue = (value) => {
    if (!sheet.editing) return;
    sheet.selected = card.multi
      ? (sheet.selected.includes(value) ? sheet.selected.filter((v) => v !== value) : [...sheet.selected, value])
      : [value];
    onChange();
    draw();
  };
  const pickValue = (value) => {
    if (!sheet.editing) return;
    sheet.selected = card.multi
      ? (sheet.selected.includes(value) ? sheet.selected : [...sheet.selected, value])
      : [value];
    onChange();
    draw();
  };

  const renderCriteriaGrid = (optFilter) => {
    if (!card.criteria?.length) return null;
    const opts = optFilter ? card.options.filter((o) => o.value === optFilter) : card.options;
    return h('div', { class: 'criteria-grid' },
      card.criteria.map((c) => h('div', { class: 'criteria-row' },
        h('div', { class: 'criteria-name' }, c),
        h('div', { class: 'criteria-vals' }, opts.map((o) => h('div', { class: 'criteria-cell' },
          h('span', { class: 'compare-badge inline' }, o.badge || ''),
          h('span', {}, o.metrics?.[c] || '—')))))));
  };

  const draw = () => {
    const parts = [];
    if (card.blind) {
      parts.push(h('div', { class: `compare-banner${blind ? '' : ' revealed'}` },
        h('strong', {}, t(blind ? 'compare.blind' : 'compare.revealed')),
        blind && h('span', {}, t('compare.blindNote'))));
    }

    if (audioTracks(card).length) {
      parts.push(h('button', { class: 'button primary wide', type: 'button', onclick: () => openAudio(card, sheet, pickValue) },
        icon('play', 'inline'), t('audio.open')));
    }

    const embeds = embedItems(card);
    const openRefs = (id) => {
      const items = imgRefs.map((r) => ({
        label: r.label, url: attachmentUrl(card, r.attachment_id), video: attachmentOf(card, r.attachment_id).kind === 'video',
      }));
      openImages(items, items.find((item) => item.url === attachmentUrl(card, id))?.url);
    };
    const canPick = card.status !== 'closed' && sheet.editing;
    const showEmbed = (i) => openEmbeds(embeds, i, canPick ? pickValue : undefined);

    if (hasImages) {
      const cols = card.options.length === 2 || card.options.length === 4 ? 'cols-2' : 'cols-3';
      parts.push(h('div', { class: `compare-grid ${cols}`, role: card.multi ? 'group' : 'radiogroup' },
        card.options.map((o) => {
          const url = isVisual(attachmentOf(card, o.attachment_id)) ? attachmentUrl(card, o.attachment_id) : null;
          const selected = sheet.selected.includes(o.value);
          return h('div', { class: `compare-opt${selected ? ' selected' : ''}` },
            h('button', {
              class: 'compare-opt-main',
              type: 'button',
              role: card.multi ? 'checkbox' : 'radio',
              'aria-checked': String(selected),
              onclick: () => toggleValue(o.value),
            },
            h('div', { class: 'compare-thumb' },
              url ? zoomable(thumbOf(card, o.attachment_id, o.label), () => openZoomModal(card, o, sheet, pickValue))
                : h('span', { class: 'compare-mini-empty' }, parseEmbed(o.embed_url ?? '')?.service ?? (o.badge || '?')),
              h('span', { class: 'compare-badge' }, o.badge || ''),
              !blind && card.predicted.includes(o.value) && h('span', { class: 'compare-pred' }, t('compare.recommended'))),
            h('strong', { class: 'compare-opt-label' }, o.label),
            !blind && o.meta && h('small', { class: 'compare-meta' }, o.meta),
            o.desc && h('small', { class: 'compare-desc' }, o.desc)),
            url && h('button', {
              class: 'compare-zoom-btn',
              type: 'button',
              onclick: () => openZoomModal(card, o, sheet, pickValue),
            }, icon('zoom', 'inline'), t('compare.zoom')),
            o.embed_url && embedLinks(embeds.filter((item) => item.value === o.value)
              .map((item) => ({ ...item, label: '' })), () => showEmbed(embeds.findIndex((item) => item.value === o.value))));
        })));

      if (card.focus_box) {
        const items = [
          ...imgRefs.map((r) => ({ id: r.attachment_id, label: r.label, badge: '', opt: null })),
          ...card.options.map((o) => ({ id: o.attachment_id, label: o.label, badge: o.badge, opt: o })),
        ].filter((x) => attachmentOf(card, x.id)?.kind === 'image').map((x) => ({ ...x, url: attachmentUrl(card, x.id) }));
        if (items.length) {
          parts.push(h('div', { class: 'focus-section' },
            h('div', { class: 'focus-head' },
              h('strong', {}, card.focus_box.label || t('compare.focusDefault')),
              h('span', { class: 'chip' }, t('compare.sameScale'))),
            h('div', { class: 'focus-strip' }, items.map((item) =>
              focusCrop(item.url, card.focus_box, item.label, item.badge, () => {
                const target = item.opt ?? card.options.find((o) => isVisual(attachmentOf(card, o.attachment_id)));
                if (target) openZoomModal(card, target, sheet, pickValue);
                else openRefs(item.id);
              })))));
        }
      }

      if (card.criteria?.length) parts.push(renderCriteriaGrid());

      if (imgRefs.length) {
        const visual = (o) => isVisual(attachmentOf(card, o.attachment_id));
        const target = card.options.find((o) => sheet.selected.includes(o.value) && visual(o)) ?? card.options.find(visual);
        parts.push(h('div', { class: 'compare-refs' }, imgRefs.map((r) => h('button', {
          class: 'compare-ref-btn',
          type: 'button',
          onclick: () => { if (target) openZoomModal(card, target, sheet, pickValue); else openRefs(r.attachment_id); },
        },
        thumbOf(card, r.attachment_id, r.label),
        h('span', {}, r.label)))));
      }

      const chosen = card.options.filter((o) => sheet.selected.includes(o.value));
      if (chosen.length) {
        parts.push(h('div', { class: 'compare-detail-box' }, chosen.map((o) => h('div', { class: 'compare-detail-item' },
          h('strong', {}, `${o.badge} ${o.label}`, !blind && o.meta && h('span', { class: 'compare-meta inline' }, ` · ${o.meta}`)),
          o.desc && h('p', {}, o.desc),
          o.detail && h('p', { class: 'supplement' }, o.detail)))));
      }
    }
    // 参照の埋め込み。文章の比較では、候補のものもここに出す
    const listed = embedLinks(embeds, showEmbed).filter((_, i) => !hasImages || embeds[i].value === undefined);
    if (listed.length) parts.push(h('div', { class: 'embed-list' }, listed));
    if (!hasImages) {
      // 候補が画像でも動画でもないカードの、参照の画像と動画
      if (imgRefs.length) {
        parts.push(h('div', { class: 'compare-refs' }, imgRefs.map((r) => h('button', {
          class: 'compare-ref-btn',
          type: 'button',
          onclick: () => openRefs(r.attachment_id),
        },
        thumbOf(card, r.attachment_id, r.label),
        h('span', {}, r.label)))));
      }

      if (hasDiff) {
        const tabs = h('div', { class: 'compare-tabs', role: 'tablist' },
          [['criteria', t('compare.tabCriteria')], ['diff', t('compare.tabDiff')]].map(([key, label]) =>
            h('button', {
              role: 'tab',
              'aria-selected': String(sheet.tab === key),
              onclick: () => { sheet.tab = key; draw(); },
            }, label)));
        parts.push(tabs);
      }
      if (sheet.tab === 'diff' && hasDiff) {
        const ref = textRefs[sheet.refIdx ?? 0] ?? textRef;
        if (textRefs.length > 1) {
          parts.push(h('div', { class: 'zoom-base-switch' }, textRefs.map((r, i) => h('button', {
            class: 'chip-btn',
            'aria-pressed': String(i === (sheet.refIdx ?? 0)),
            onclick: () => { sheet.refIdx = i; draw(); },
          }, r.label))));
        }
        parts.push(h('div', { class: 'compare-diff-list' },
          h('p', { class: 'reason' }, `${t('compare.diffTitle')} · ${ref.label}`),
          card.options.map((o) => {
            const selected = sheet.selected.includes(o.value);
            return h('div', { class: `diff-card${selected ? ' selected' : ''}` },
              h('button', {
                class: 'diff-card-head',
                type: 'button',
                onclick: () => toggleValue(o.value),
              },
              h('span', { class: 'compare-badge inline' }, o.badge || ''),
              h('strong', {}, o.label),
              !blind && o.meta && h('small', { class: 'compare-meta' }, o.meta)),
              h('pre', { class: 'diff-body' }, diffLines(ref.text, o.detail ?? '').map((line) =>
                h('span', { class: `diff-line ${line.kind}` },
                  `${line.kind === 'add' ? '+ ' : line.kind === 'del' ? '- ' : '  '}${line.text}\n`))));
          })));
      } else {
        parts.push(h('div', { class: 'compare-text-list', role: card.multi ? 'group' : 'radiogroup' },
          card.options.map((o) => {
            const selected = sheet.selected.includes(o.value);
            return h('button', {
              class: `compare-text-card${selected ? ' selected' : ''}`,
              type: 'button',
              role: card.multi ? 'checkbox' : 'radio',
              'aria-checked': String(selected),
              onclick: () => toggleValue(o.value),
            },
            h('div', { class: 'compare-text-head' },
              h('span', { class: 'compare-badge inline' }, o.badge || ''),
              h('strong', {}, o.label),
              !blind && card.predicted.includes(o.value) && h('span', { class: 'compare-pred inline' }, t('compare.recommended')),
              !blind && o.meta && h('small', { class: 'compare-meta' }, o.meta)),
            o.desc && h('p', { class: 'compare-desc' }, o.desc),
            o.detail && h('p', { class: 'compare-detail-text' }, o.detail),
            card.criteria?.length > 0 && h('div', { class: 'criteria-inline' }, card.criteria.map((c) => h('div', { class: 'criteria-chip' },
              h('span', {}, c), h('strong', {}, o.metrics?.[c] || '—')))));
          })));
        if (card.criteria?.length) parts.push(renderCriteriaGrid());
      }
    }

    box.replaceChildren(...parts.filter(Boolean));
  };

  draw();
  return box;
}

// 回答した人。Web の回答に by が付くのは、Slack でログインしているとき
const answeredBy = ({ via, by }) => `${via === 'minatto' ? 'Minatto' : 'Slack'}: ${by.name}`;

function verdictText(card, response) {
  const parts = [t('sheet.version', { rev: response.rev, decision: t(`decision.${response.decision}`) })];
  if (response.selected.length) parts.push(pickedText(card, response.selected));
  for (const c of response.comments ?? []) parts.push(`${visible(c.file)}:${c.line} ${c.text}`);
  if (response.reasons.length) parts.push(response.reasons.join(t('listSeparator')));
  if (response.note) parts.push(t('sheet.quote', { text: response.note }));
  if (response.by) parts.push(answeredBy(response));
  return parts.join(' ／ ');
}

// 入力した行に合わせて高くする。上限は CSS の max-height で、超えた分は欄の中でスクロールする
function autoGrow(area) {
  const fit = () => {
    area.style.height = 'auto';
    if (area.scrollHeight) area.style.height = `${area.scrollHeight + 2}px`;
  };
  area.addEventListener('input', fit);
  // 閉じたファイルの中の欄は、作った時点では高さを測れない
  area.addEventListener('focus', fit);
  area.fit = fit;
  requestAnimationFrame(fit);
  return area;
}

function answerPanel(card, sheet) {
  const project = projectOf(card.project);
  const decisions = h('div', { class: 'actions' });
  const reasons = h('div', { class: 'options', role: 'group', 'aria-label': t('sheet.reasons') });
  const note = h('textarea', { rows: card.kind === 'compare' ? '1' : '2', maxlength: '2000', placeholder: t('sheet.note'), 'aria-label': t('sheet.note') });
  note.value = sheet.note;
  autoGrow(note);
  const send = h('button', { class: 'send' });
  const picker = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
  const attach = h('button', { class: 'attach', type: 'button', 'aria-label': t('sheet.attach'), onclick: () => { if (!state.pending.has(card.id)) picker.click(); } }, icon('clip', 'inline'));
  const thumbs = h('div', { class: 'thumbs' });
  const uploading = () => state.uploading.get(card.id) ?? 0;
  const count = (n) => {
    if (uploading() + n > 0) state.uploading.set(card.id, uploading() + n);
    else state.uploading.delete(card.id);
  };
  const drawThumbs = () => {
    const list = imagesOf(card.id);
    thumbs.hidden = !list.length && !uploading();
    list.forEach((image, i) => {
      image.thumb?.setAttribute('role', 'img');
      image.thumb?.setAttribute('aria-label', t('sheet.imageAlt', { n: i + 1 }));
    });
    thumbs.replaceChildren(...list.map((image, i) => h('div', { class: 'thumb' },
      image.thumb ?? zoomable(h('img', { src: image.url, alt: t('sheet.imageAlt', { n: i + 1 }) }), () => openImages([{ label: t('sheet.imageAlt', { n: i + 1 }), url: image.url }], image.url)),
      h('button', {
        class: 'remove',
        type: 'button',
        'aria-label': t('sheet.removeImage'),
        onclick: () => {
          if (state.pending.has(card.id)) return; // 送っている間は変えない
          setImages(card, imagesOf(card.id).filter((other) => other !== image));
          drawThumbs();
          updateSend();
        },
      }, icon('cross')))), uploading() ? h('span', { class: 'note' }, t('sheet.uploading')) : '');
    attach.disabled = list.length + uploading() >= IMAGE_MAX;
  };
  picker.addEventListener('change', async () => {
    if (state.pending.has(card.id)) return;
    const files = [...picker.files].slice(0, IMAGE_MAX - imagesOf(card.id).length - uploading());
    if (files.length < picker.files.length) notify(t('error.answerImages', { max: IMAGE_MAX }));
    picker.value = '';
    count(files.length);
    drawThumbs();
    updateSend();
    const session = localStorage.getItem(TOKEN);
    for (const file of files) {
      try {
        const image = await uploadImage(card.id, file);
        // 送っている間に版が変わったら、新しい版には付けない
        if (session === localStorage.getItem(TOKEN) && cardById(card.id)?.rev === card.rev) setImages(card, [...imagesOf(card.id), image]);
      } catch (error) {
        notify(error.message);
      }
      count(-1);
      // 閉じて開き直していても、今のシートを描き直す
      if (state.sheet?.cardId === card.id) {
        state.sheet.drawThumbs?.();
        state.sheet.updatePanel?.();
      }
    }
  });
  sheet.drawThumbs = drawThumbs;

  const unopened = h('p', { class: 'note unopened' });
  const panel = h('div', { class: 'panel' }, decisions, reasons, thumbs, note, unopened, h('div', { class: 'send-row' }, attach, send), picker);
  // ボタンを毎回作り直さず属性だけ変えることで、色の変化を滑らかにする
  const keys = [['reject', 'cross'], ['other', 'up'], ['approve', 'check']].filter(([key]) => key !== 'approve' || canApprove(card));
  const choiceButtons = keys.map(([key, iconName]) => {
    const item = roundButton(key, iconName, t(`decision.${key}`), () => {
      if (sheet.decision === key) return;
      sheet.decision = key;
      sheet.reason = null;
      update();
    });
    return { key, item, button: item.querySelector('button') };
  });
  decisions.append(...choiceButtons.map((c) => c.item));
  let shownDecision = null;
  const update = () => {
    panel.dataset.decision = sheet.decision; // 理由と送信ボタンを、選んでいる回答の色にする
    for (const { key, item, button } of choiceButtons) {
      const on = sheet.decision === key;
      item.classList.toggle('selected', on);
      button.setAttribute('aria-pressed', String(on));
    }
    if (shownDecision !== sheet.decision) {
      shownDecision = sheet.decision;
      const candidates = [...project.reasons[sheet.decision], ...card.extra_reasons[sheet.decision]];
      reasons.replaceChildren(...candidates.map((reason) => h('button', {
        class: 'option',
        role: 'radio',
        'aria-checked': String(sheet.reason === reason),
        onclick: () => {
          sheet.reason = sheet.reason === reason ? null : reason;
          for (const el of reasons.children) el.setAttribute('aria-checked', String(el.textContent === sheet.reason));
          updateSend();
        },
      }, reason)));
    }
    updateSend();
  };
  const updateSend = () => {
    const commented = card.kind === 'diff' ? draftComments(card).length : 0;
    const filled = Boolean(sheet.reason || sheet.note.trim() || commented || imagesOf(card.id).length);
    send.textContent = t({
      approve: filled ? 'sheet.approveWith' : 'sheet.approve',
      reject: 'sheet.reject',
      other: 'sheet.other',
    }[sheet.decision]);
    if (card.kind === 'diff') {
      const rest = (parseDiff(card.diff)?.length ?? 0) - sheet.opened.size;
      unopened.textContent = sheet.decision === 'approve' && rest > 0 ? t('diff.unopened', { count: rest }) : '';
    }
    if (commented > 20) send.textContent = t('diff.commentsMax');
    send.disabled = uploading() > 0
      || (sheet.decision === 'other' && !filled)
      || commented > 20
      || (card.kind === 'compare' && sheet.decision === 'approve' && !sheet.selected.length)
      || (sheet.decision === 'approve' && Boolean(valueError(card, sheet.selected)));
    // 長いコマンドは、末尾まで表示してから承認する
    if (card.kind === 'command' && sheetOnly(card) && sheet.decision === 'approve' && !sheet.seenEnd) {
      send.textContent = t('command.readToEnd');
      send.disabled = true;
      requestAnimationFrame(() => sheet.checkEnd?.());
    }
  };
  sheet.updatePanel = updateSend;
  // 入力中は判定ボタンと理由の選択肢を畳んで、書く場所を広げる
  let collapse;
  note.addEventListener('focus', () => {
    clearTimeout(collapse);
    panel.classList.add('writing');
  });
  // すぐ戻すと、押そうとしたボタンの位置がずれて押せなくなる
  note.addEventListener('blur', () => {
    collapse = setTimeout(() => {
      panel.classList.remove('writing');
      note.fit(); // 入力中の高さが残らないように、測り直す
    }, 250);
  });
  note.addEventListener('input', () => {
    sheet.note = note.value;
    updateSend();
  });
  send.addEventListener('click', async () => {
    send.disabled = true;
    const body = {
      decision: sheet.decision,
      method: 'sheet',
      reasons: sheet.reason ? [sheet.reason] : [],
      note: sheet.note.trim(),
      shown: card.kind,
    };
    const images = imagesOf(card.id);
    if (images.length) body.attachments = images.map((image) => image.id);
    if (hasSelected(card) && sheet.decision === 'approve') body.selected = sheet.selected;
    if (card.kind === 'diff') body.comments = draftComments(card);
    const label = sheet.decision === 'approve'
      ? pickedText(card, sheet.selected)
      : sheet.decision === 'reject' ? card.no_label : (sheet.reason ?? t('decision.other'));
    // rev はシートを開いた時点の値を送る（読んでいない内容には回答しない）
    if (await submit(card, body, label)) {
      state.comments.delete(commentKey(card));
      state.images.delete(card.id);
      closeSheet();
    } else if (state.sheet === sheet) {
      if (cardById(card.id)?.rev !== card.rev) openSheet(card.id, sheet.decision, sheet.note, true);
      else updateSend();
    }
  });
  drawThumbs();
  update();
  return panel;
}

function verdictBanner(card, tone) {
  if (!tone) return null;
  const picked = card.verdict
    ? (hasSelected(card) && card.verdict.decision === 'approve'
      ? pickedText(card, card.verdict.selected)
      : { approve: card.yes_label, reject: card.no_label }[card.verdict.decision])
    : '';
  const headline = card.status === 'answered' && card.verdict
    ? `${t('status.answered')} · ${t(`decision.${card.verdict.decision}`)}${picked ? ` — ${picked}` : ''}`
    : card.status === 'hold' || card.status === 'returned'
      ? t(`status.${card.status}`)
      : card.closed_from ? verdictLabel(card)
      : `${t('status.closed')}${card.verdict ? ` · ${t(`decision.${card.verdict.decision}`)}${picked ? ` — ${picked}` : ''}` : ''}`;
  const details = [
    card.verdict?.reasons?.length ? card.verdict.reasons.join(t('listSeparator')) : '',
    card.verdict?.note ? t('sheet.quote', { text: card.verdict.note }) : '',
    card.verdict?.by ? answeredBy(card.verdict) : '',
    card.status === 'closed' && card.closed_reason ? card.closed_reason : '',
    card.verdict?.answered_at ? dateText(card.verdict.answered_at) : '',
    receiptText(card),
  ].filter(Boolean).join(' ／ ');
  return h('div', { class: 'verdict-banner', 'data-verdict': tone },
    h('span', { class: 'verdict-icon' }, icon(verdictIcon(tone))),
    h('div', { class: 'verdict-info' },
      h('strong', {}, headline),
      details && h('small', {}, details)));
}

// 回答を AI が読んだかどうか。読む前なら、変えた回答がそのまま伝わる
function receiptText({ receipt }) {
  if (!receipt) return '';
  if (receipt.unread) return t(receipt.read_previous ? 'receipt.previous' : 'receipt.unread');
  return receipt.read_at ? t('receipt.read', { at: dateText(receipt.read_at) }) : '';
}

function openSheet(cardId, decision, draft = '', forceEdit = false) {
  const card = cardById(cardId);
  if (!card) return;
  closeZoomModal();
  const project = projectOf(card.project);
  const sheet = {
    cardId,
    decision: decision === 'approve' && !canApprove(card) ? 'other' : decision,
    reason: null,
    note: draft,
    editing: canAnswer(card) && (card.status === 'open' || Boolean(forceEdit)),
    selected: card.kind === 'compare'
      ? (card.status === 'open' ? [] : [...(card.verdict?.selected ?? [])])
      : VALUE_KINDS.includes(card.kind) && card.verdict?.approved
        ? [...card.verdict.selected]
        : [...selectedOf(card)],
    opened: new Set([0]), // 差分で一度でも開いたファイル
    tab: 'criteria',
    refIdx: 0,
    updatePanel: null,
  };
  state.sheet = sheet;
  if (sheet.editing && card.status !== 'open') {
    restoreComments(card, card.verdict?.comments);
    restoreImages(card);
  }

  const options = h('div');
  const drawOptions = () => options.replaceChildren(...(
    card.kind === 'choice'
      ? [optionList(card, sheet.selected, (values) => { sheet.selected = values; drawOptions(); }, !sheet.editing)]
      : card.kind === 'compare'
        ? [compareView(card, sheet, () => sheet.updatePanel?.())]
        : [kindSheet(card, sheet, drawOptions)].filter(Boolean)
  ));
  drawOptions();

  const grab = h('div', { class: 'grab', 'aria-hidden': 'true' }, h('i'));
  let grabY = null;
  // つまみを下に引くと、シートが指についてくる。離した位置で閉じるか戻すかを決める
  const release = (closing) => {
    grabY = null;
    if (closing) return closeSheet();
    dialog.style.transition = `transform .2s ${EASE}`;
    dialog.style.transform = '';
    return undefined;
  };
  grab.addEventListener('pointerdown', (event) => {
    grabY = event.clientY;
    dialog.style.transition = 'none';
    grab.setPointerCapture(event.pointerId);
  });
  grab.addEventListener('pointermove', (event) => {
    if (grabY !== null) dialog.style.transform = `translateY(${Math.max(0, event.clientY - grabY)}px)`;
  });
  grab.addEventListener('pointerup', (event) => {
    if (grabY !== null) release(event.clientY - grabY > 60);
  });
  grab.addEventListener('pointercancel', () => release(false));

  const tone = verdictTone(card);
  const usedAttachments = card.kind === 'compare'
    ? new Set([...card.options, ...(card.references ?? [])].map((o) => o.attachment_id)
      .filter((id) => ['image', 'video', 'audio'].includes(attachmentOf(card, id)?.kind)))
    : null;
  const extraAttachments = usedAttachments ? card.attachments.filter((a) => !usedAttachments.has(a.id)) : card.attachments;
  const cardEmbeds = (card.embeds ?? []).flatMap((e) => {
    const found = parseEmbed(e.url);
    return found ? [{ ...found, label: e.label || found.service }] : [];
  });
  const past = card.history.filter((r) => (r.rev !== card.rev || card.status !== 'open') && r.id !== card.verdict?.response_id);
  let footEl = null;
  if (card.status !== 'closed' && canAnswer(card)) {
    if (sheet.editing) {
      footEl = answerPanel(card, sheet);
    } else {
      footEl = h('div', { class: 'panel answered-foot' },
        h('button', {
          class: 'button wide change-answer',
          onclick: () => {
            sheet.editing = true;
            restoreComments(card, card.verdict?.comments);
            restoreImages(card);
            drawOptions();
            const next = answerPanel(card, sheet);
            footEl.replaceWith(next);
            footEl = next;
          },
        }, t('sheet.changeAnswer')),
        canFinish(card) && finishButton(card, 'wide'));
    }
  } else if (card.can_reopen && canAnswer(card)) {
    footEl = h('div', { class: 'panel answered-foot' },
      h('button', { class: 'button wide', onclick: () => setFinished(card, 'reopen') }, t('reopen', { status: t(`status.${card.closed_from}`) })));
  }
  const dialog = h('div', {
    class: `dialog${card.kind === 'compare' ? ' compare-dialog' : ''}`,
    role: 'dialog',
    'aria-modal': 'true',
    tabindex: '-1',
    'aria-label': titleText(card),
    accent: project.color,
    'data-verdict': tone,
  },
  grab,
  h('div', { class: 'dialog-head' },
    h('h2', {}, titleText(card)),
    h('button', { class: 'close', 'aria-label': t('close'), onclick: closeSheet }, icon('cross'))),
  h('div', { class: 'dialog-body' },
    verdictBanner(card, tone),
    tone && sentImages(card, card.verdict?.attachments),
    h('div', { class: 'card-head' }, h('span', { class: 'badge' }, `${project.emoji} ${project.name}`), h('span', { class: 'asker' }, askerText(card))),
    chips(card),
    h('p', { class: 'question' }, card.question),
    !canApprove(card) && card.status !== 'closed' && h('p', { class: 'guard' }, icon('lock', 'inline'), t(deniedKey(card))),
    options,
    card.supplement && h('p', { class: 'supplement' }, card.supplement),
    cardEmbeds.length > 0 && h('div', { class: 'embed-list' }, embedLinks(cardEmbeds, (i) => openEmbeds(cardEmbeds, i))),
    extraAttachments.length > 0 && h('div', { class: 'grid' }, extraAttachments.map((a) => h('figure', { class: a.kind },
      a.kind === 'image'
        ? h('button', { class: 'media-zoom', type: 'button', onclick: () => openImages(imageItems(card), fileUrl(card, a)) }, media(card, a))
        : media(card, a),
      h('figcaption', {}, a.caption || a.name)))),
    card.kind !== 'compare' && h('p', { class: 'reason' }, `${t('yesArrow', { label: card.yes_label })} ／ ${t('yesReason', { reason: card.yes_reason })}`),
    card.messages.map((m) => h('p', { class: 'message' }, t('sheet.message', { date: dateText(m.created_at), text: m.text }))),
    past.map((r) => [h('p', { class: 'history' }, t('sheet.history', { text: verdictText(card, r) })), sentImages(card, r.attachments)])),
  footEl);
  const backdrop = h('div', { class: 'backdrop', onclick: closeSheet });
  // 開いたまま作り直すときは、出現の動きを繰り返さない
  if ($('sheet').querySelector('.dialog:not(.closing)')) for (const node of [dialog, backdrop]) node.classList.add('still');
  $('sheet').replaceChildren(backdrop, dialog);
  $('app').inert = true;
  dialog.focus();
  const body = dialog.querySelector('.dialog-body');
  sheet.checkEnd = () => {
    if (sheet.seenEnd || !body.clientHeight || body.scrollTop + body.clientHeight < body.scrollHeight - 4) return;
    sheet.seenEnd = true;
    sheet.updatePanel?.();
  };
  body.addEventListener('scroll', sheet.checkEnd, { passive: true });
  // 監視を始めた直後と、画面の回転などで大きさが変わったときに呼ばれる
  new ResizeObserver(sheet.checkEnd).observe(body);
}

// ---- 起動 ----

function openLinkedCard() {
  if (location.hash === '#requests') {
    render();
    openRequests();
    return;
  }
  const id = /^#card=(c_[a-f0-9]+)$/.exec(location.hash)?.[1];
  if (!id) return;
  const card = cardById(id);
  if (!card) return;
  closeSheet();
  state.view = 'deck';
  state.project = null;
  state.focusId = id;
  render();
  if (card.status !== 'open' || projectOf(card.project)?.paused) openSheet(id, card.verdict?.decision ?? 'other');
}

window.addEventListener('hashchange', async () => {
  takeLinkedCode();
  await exchangeTicket();
  await refresh();
  openLinkedCard();
});

document.addEventListener('keydown', (event) => {
  if (state.zoomClose) return event.key === 'Escape' ? closeZoomModal() : undefined;
  if (event.key === 'Escape' && state.sheet) return closeSheet();
  if (state.login || state.sheet || state.view !== 'deck' || event.repeat) return undefined;
  if ((event.metaKey || event.ctrlKey) && event.key === 'z') {
    undo();
    return undefined;
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return undefined;
  const card = cardById(state.topId);
  if (!card) return undefined;
  if (event.key === 'ArrowRight') act(card, 'approve', 'button');
  else if (event.key === 'ArrowLeft') act(card, 'reject', 'button');
  else if (event.key === 'ArrowUp') openOther(card);
  else return undefined;
  return event.preventDefault();
});

// 押し終わりや入力欄を離れた後（click の後）に、待たせていた描画をする
const release = () => { state.pressing = false; setTimeout(render, 0); };
document.addEventListener('pointerdown', () => { state.pressing = true; }, true);
document.addEventListener('pointerup', release, true);
document.addEventListener('pointercancel', release, true);
$('main').addEventListener('focusout', () => setTimeout(render, 0));

setInterval(tickUndo, 250);
setInterval(() => { if (!document.hidden) refresh(); }, 15_000);
window.addEventListener('resize', () => { if (state.view === 'deck' && !state.login) { state.rendered = ''; render(); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
darkMedia.addEventListener('change', () => {
  if (state.theme !== 'auto') return;
  applyTheme(true);
  syncAppearanceUi();
});
setLanguage(matchLanguage(navigator.language) ?? 'en');
if ('serviceWorker' in navigator) {
  // サーバーの更新で新しいサービスワーカーに替わったら、画面を読み込み直す（古い画面と新しいファイルが混ざらないように）。
  // 操作中は待って、落ち着いたときに読み込み直す
  const hadController = Boolean(navigator.serviceWorker.controller);
  let updated = false;
  // 回答し直すために戻しただけで、直していない行コメントは、下書きとして数えない
  const unsentComments = () => [...state.comments].some(([key, drafts]) => {
    const sent = state.cards.find((c) => commentKey(c) === key)?.verdict?.comments ?? [];
    return [...drafts.values()].some((d) => d.text.trim()
      && !sent.some((s) => s.file === d.file && s.line === d.line && s.side === d.side && s.text === d.text));
  });
  const busy = () => state.zoomClose || state.sheet || state.dragging || state.pressing || state.login
    || state.drafts.size || state.uploading.size || unsentComments() || [...state.images.values()].some((draft) => draft.list.some((i) => !i.sent)) || state.undo.length || codeActive() || editing();
  const applyUpdate = () => {
    if (updated && !busy()) location.reload();
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    updated = true;
    applyUpdate();
  });
  setInterval(applyUpdate, 5000);
  // 通知をタップしたとき、開いている画面でそのカードを開く
  navigator.serviceWorker.addEventListener('message', async (event) => {
    if (event.data?.type !== 'open') return;
    const hash = event.data.hash || '';
    if (!hash) {
      state.view = 'deck';
      state.project = null;
      closeSheet();
      if (location.hash) history.replaceState(null, '', location.pathname + location.search);
      await refresh();
      render();
    } else if (location.hash === hash) {
      await refresh();
      openLinkedCard();
    } else {
      location.hash = hash;
    }
  });
  navigator.serviceWorker.register('/sw.js').then(syncPushState).catch(() => {});
}
guardPageZoom(document);
takeLinkedCode();
render();
void exchangeTicket().then(refresh);
