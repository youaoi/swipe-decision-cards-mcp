// 回答画面。カードの内容は AI が書くので、すべて textContent で描く（innerHTML は使わない）。
import { attachSwipe, playSwipe, settle } from '/swipe.js';

const $ = (id) => document.getElementById(id);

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
  page: { id: null, n: 0 },
  choice: new Map(),
  pending: new Set(),
  clipped: new Set(),
  undo: [],
  dragging: false,
  sheet: null,
  rendered: '',
  loaded: false,
};

const URGENCY = { urgent: '急ぎ', normal: 'まとめて通知', low: '通知なし' };
const DECISION = { approve: '承認', reject: '否認', other: 'その他' };
const STATUS = { open: '待ち', hold: '保留', returned: '差し戻し', answered: '回答済み', closed: '終了' };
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
  settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2',
  info: 'M12 11v6M12 7h.01M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20',
};

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

const chip = (label, cls = '') => h('span', { class: `chip ${cls}` }, label);
const fileUrl = (card, attachment) => `/files/${card.project}/${attachment.id}`;
const projectOf = (slug) => state.projects.find((p) => p.slug === slug);
const cardById = (id) => state.cards.find((c) => c.id === id);
const askerText = (card) => (card.source ? `${card.asker}（${card.source}の報告）` : card.asker);
const needsSheet = (card) => card.risk === 'high' && !projectOf(card.project).allow_swipe_high_risk;
const selectedOf = (card) => state.choice.get(card.id) ?? card.predicted;
const optionLabels = (card, values) => values.map((v) => card.options.find((o) => o.value === v)?.label ?? v).join('、');
const yesLabel = (card) => (card.kind === 'choice' ? optionLabels(card, selectedOf(card)) || card.yes_label : card.yes_label);
const dateText = (iso) => new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function chips(card) {
  return h('div', { class: 'chips' },
    card.risk === 'high' && chip('重要', 'danger'),
    chip(URGENCY[card.urgency], card.urgency === 'urgent' ? 'urgent' : ''),
    chip(`複雑さ ${'●'.repeat(card.complexity)}${'○'.repeat(3 - card.complexity)}`),
    card.blocking && chip('作業が停止中', 'warn'),
    card.due_at && chip(`期限 ${dateText(card.due_at)}`, 'warn'),
    card.tag && chip(card.tag),
  );
}

// ---- 通信 ----

async function api(url, body) {
  const res = await fetch(url, body === undefined ? {} : {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-cards-client': 'web' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `エラー ${res.status}`);
  return data;
}

async function refresh() {
  try {
    const data = await api('/api/state');
    state.projects = data.projects;
    state.cards = data.cards;
    if (!state.loaded) {
      state.loaded = true;
      openLinkedCard();
    }
    render();
  } catch (error) {
    notify(`読み込めませんでした：${error.message}`);
  }
}

function replaceCard(card) {
  state.cards = state.cards.map((c) => (c.id === card.id ? card : c));
}

// ---- お知らせ ----

let noticeTimer;
function notify(message) {
  $('toast').querySelector('.notice')?.remove();
  const box = h('div', { class: 'toast notice' }, message);
  $('toast').append(box);
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => box.remove(), 4000);
}

const latestUndo = () => state.undo.filter((u) => u.until > Date.now()).at(-1);

// 秒数の表示だけを書き換える（作り直すと、押している最中のボタンが消える）
function tickUndo() {
  state.undo = state.undo.filter((u) => u.until > Date.now());
  const entry = latestUndo();
  let box = $('toast').querySelector('.answered');
  if (box && box.dataset.id !== String(entry?.responseId)) {
    box.remove();
    box = null;
  }
  if (entry && !box) {
    box = h('div', { class: 'toast answered', 'data-id': String(entry.responseId) },
      h('span', { class: 'grow' }, `「${entry.label}」で回答しました`),
      entry.decision === 'reject' && h('button', { onclick: () => openSheet(entry.cardId, 'reject') }, '理由を追加'),
      h('button', { onclick: () => undo(entry) }, '元に戻す ', h('span', { class: 'count' })),
    );
    $('toast').append(box);
  }
  if (box) box.querySelector('.count').textContent = String(Math.ceil((entry.until - Date.now()) / 1000));
  document.querySelectorAll('[data-undo]').forEach((button) => { button.disabled = !entry; });
}

// ---- 回答 ----

async function submit(card, body, label) {
  if (state.pending.has(card.id)) return false;
  state.pending.add(card.id);
  render();
  try {
    const res = await api(`/api/cards/${card.id}/answer`, { rev: card.rev, ...body });
    replaceCard(res.card);
    state.undo.push({ cardId: card.id, responseId: res.response_id, until: Date.now() + res.undo_seconds * 1000, label, decision: body.decision });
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
  if (decision === 'reject' && card.kind === 'choice') {
    openSheet(card.id, 'approve');
    return;
  }
  if (decision === 'approve' && needsSheet(card)) {
    notify('重要カードは、詳細を開いて承認してください');
    openSheet(card.id, 'approve');
    return;
  }
  if (decision === 'approve' && state.clipped.has(card.id)) {
    notify('全文を確認してから承認してください');
    openSheet(card.id, 'approve');
    return;
  }
  const body = { decision, method };
  if (card.kind === 'choice') {
    body.selected = selectedOf(card);
    if (!body.selected.length) {
      notify('選択肢を選んでください');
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
  const list = state.cards.filter((c) =>
    c.status === 'open' && !state.pending.has(c.id) && (!state.project || c.project === state.project));
  const due = (c) => (c.due_at ? Date.parse(c.due_at) : Infinity);
  return list.sort((a, b) =>
    (b.id === state.focusId) - (a.id === state.focusId)
    || (b.id === state.topId) - (a.id === state.topId)
    || RANK[a.urgency] - RANK[b.urgency]
    || Number(b.blocking) - Number(a.blocking)
    || due(a) - due(b)
    || a.created_at.localeCompare(b.created_at));
}

function projectFilters() {
  const open = state.cards.filter((c) => c.status === 'open');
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
  return h('div', { class: 'filters' },
    item(null, 'すべて', open.length),
    state.projects.map((p) => item(p.slug, `${p.emoji} ${p.name}`, open.filter((c) => c.project === p.slug).length, p.color)),
  );
}

function optionList(card, selected, onToggle) {
  return h('div', { class: 'options', role: card.multi ? 'group' : 'radiogroup' },
    card.options.map((o) => h('button', {
      class: 'option',
      role: card.multi ? 'checkbox' : 'radio',
      'aria-checked': String(selected.includes(o.value)),
      onclick: () => onToggle(card.multi
        ? (selected.includes(o.value) ? selected.filter((v) => v !== o.value) : [...selected, o.value])
        : [o.value]),
    },
    h('span', {}, o.label, card.predicted.includes(o.value) && '（予想）'),
    o.desc && h('small', {}, o.desc))),
  );
}

function media(card, attachment) {
  const url = fileUrl(card, attachment);
  if (attachment.kind === 'image') return h('img', { src: url, alt: attachment.caption || attachment.name, draggable: 'false' });
  if (attachment.kind === 'video') return h('video', { src: url, controls: true, playsinline: true, preload: 'metadata' });
  return h('a', { class: 'file', href: url, download: attachment.name }, `📄 ${attachment.name}`);
}

// スワイプ中にカードを覆う表示。アイコンは下のボタンと同じものを使う
function stamp(cls, iconName, label, hint) {
  const el = h('div', { class: `stamp ${cls}`, 'aria-hidden': 'true' },
    h('div', { class: 'stamp-body' }, h('span', { class: 'stamp-icon' }, icon(iconName)), h('strong', {}, label), h('small', {}, hint)));
  el.style.setProperty('--len', String(Math.max([...label].length, 4))); // 長いラベルは文字を小さくする
  return el;
}

function cardFace(card, page) {
  const project = projectOf(card.project);
  const pages = 1 + card.attachments.length;
  const attachment = card.attachments[page - 1];
  const locked = needsSheet(card);
  const stamps = {
    right: stamp(locked ? 'right locked' : 'right', 'check', locked ? '詳細で承認' : yesLabel(card), locked ? '指を離すと詳細を開く' : '指を離すと確定'),
    left: stamp('left', 'cross', card.no_label, card.kind === 'choice' ? '指を離すと詳細を開く' : '指を離すと確定'),
    up: stamp('up', 'up', '詳細', '指を離すと開く'),
  };
  const body = attachment
    ? [h('div', { class: 'media' }, media(card, attachment)), h('p', { class: 'caption' }, attachment.caption || attachment.name)]
    : [
      chips(card),
      h('h1', {}, card.title),
      h('div', { class: 'question' }, card.question),
      card.kind === 'choice' && optionList(card, selectedOf(card), (values) => {
        state.choice.set(card.id, values);
        render();
      }),
      needsSheet(card) && h('p', { class: 'guard' }, '🔒 重要カードはスワイプで承認できません。詳細を開いて承認してください。'),
    ];
  const el = h('article', { class: 'card top', accent: project.color, 'aria-label': card.title },
    h('div', { class: 'bars' }, Array.from({ length: pages }, (_, i) => h('i', { class: i === page ? 'on' : '' }))),
    h('div', { class: 'card-head' }, h('span', { class: 'badge' }, `${project.emoji} ${project.name}`), h('span', { class: 'asker' }, askerText(card))),
    h('div', { class: 'card-body' }, body),
    card.kind === 'yesno' && h('div', { class: 'yes-box' }, h('strong', {}, `Yes → ${card.yes_label}`), h('small', {}, `予想の理由：${card.yes_reason}`)),
    card.kind === 'choice' && !attachment && h('p', { class: 'reason' }, `予想の理由：${card.yes_reason}`),
    h('div', { class: 'card-foot' },
      h('span', {}, pages > 1 ? `📎 ${card.attachments.length}件 ・ 左右のタップで切り替え` : ''),
      h('span', { class: 'more' }, '全文は →'),
      h('button', { class: 'info', 'aria-label': '詳細を開く', onclick: () => openSheet(card.id, 'other') }, icon('info'))),
    Object.values(stamps),
  );
  attachSwipe(el, {
    stamps,
    onDragChange: (dragging) => { state.dragging = dragging; },
    onTap: (side) => {
      const next = Math.max(0, Math.min(pages - 1, page + (side === 'right' ? 1 : -1)));
      if (next !== page) {
        state.page = { id: card.id, n: next };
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

function deckView() {
  const list = queue();
  const card = list[0];
  state.topId = card?.id ?? null;
  const page = card && state.page.id === card.id ? Math.min(state.page.n, card.attachments.length) : 0;
  const held = state.cards.filter((c) => c.status === 'hold').length;
  return [
    h('div', { class: 'stack' },
      list.length > 1 && h('div', { class: 'card under', 'aria-hidden': 'true' }),
      card ? cardFace(card, page) : h('div', { class: 'empty' },
        h('p', {}, state.loaded ? '回答待ちのカードはありません' : '読み込み中…'),
        held > 0 && h('p', {}, `保留が ${held} 件あります（一覧）`))),
    h('div', { class: 'actions deck-actions' },
      roundButton('undo', 'undo', '元に戻す', () => undo(), { 'data-undo': true, disabled: !latestUndo() }),
      roundButton('reject', 'cross', card?.no_label ?? '否認', () => act(card, 'reject', 'button'), { disabled: !card }),
      roundButton('other', 'up', 'その他', () => openOther(card), { disabled: !card }),
      roundButton(card && needsSheet(card) ? 'locked' : 'approve', 'check',
        card ? (needsSheet(card) ? '詳細で承認' : yesLabel(card)) : '承認',
        () => act(card, 'approve', 'button'), { disabled: !card }),
      // 左の「元に戻す」と同じ幅を右にも確保して、否認・その他・承認を画面の中央にそろえる
      h('div', { 'aria-hidden': 'true' })),
  ];
}

// ---- 一覧 ----

const LIST_TABS = {
  waiting: ['待ち', (c) => c.status === 'open'],
  hold: ['保留', (c) => c.status === 'hold'],
  done: ['回答済み', (c) => ['answered', 'returned', 'closed'].includes(c.status)],
};

function select(label, value, options, onchange) {
  const el = h('select', { 'aria-label': label, onchange: (event) => onchange(event.target.value) },
    h('option', { value: '' }, `${label}：すべて`),
    options.map((o) => h('option', { value: o }, `${label}：${o}`)));
  el.value = value;
  return el;
}

function listView() {
  const scoped = state.cards.filter((c) =>
    (!state.project || c.project === state.project)
    && (!state.asker || c.asker === state.asker)
    && (!state.complexity || String(c.complexity) === state.complexity));
  const rows = scoped.filter(LIST_TABS[state.listTab][1]).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const askers = [...new Set(state.cards.map((c) => c.asker))].sort();
  return [
    h('div', { class: 'tabs', role: 'tablist' }, Object.entries(LIST_TABS).map(([key, [label, match]]) =>
      h('button', {
        role: 'tab',
        'aria-selected': String(state.listTab === key),
        onclick: () => { state.listTab = key; render(); },
      }, `${label} ${scoped.filter(match).length}`))),
    h('div', { class: 'selects' },
      select('質問者', state.asker, askers, (v) => { state.asker = v; render(); }),
      select('複雑さ', state.complexity, ['1', '2', '3'], (v) => { state.complexity = v; render(); })),
    h('ul', { class: 'rows' }, rows.map((c) => {
      const project = projectOf(c.project);
      const meta = [
        c.asker,
        c.status === 'open' ? URGENCY[c.urgency] : STATUS[c.status],
        c.verdict && c.status === 'answered' && DECISION[c.verdict.decision],
        c.blocking && c.status === 'open' && '停止中',
        c.risk === 'high' && '重要',
      ].filter(Boolean).join(' ・ ');
      return h('li', {}, h('button', { accent: project.color, onclick: () => openSheet(c.id, 'other') },
        h('span', { class: 'dot', 'aria-label': project.name }, project.emoji),
        h('span', {}, h('strong', {}, c.title), h('small', {}, meta))));
    })),
    !rows.length && h('p', { class: 'empty' }, 'カードはありません'),
  ];
}

// ---- 設定（表示だけ。変更は MCP の update_project） ----

function settingsView() {
  const box = (title, ...content) => h('div', { class: 'box' }, h('small', {}, title), content);
  return [
    h('p', { class: 'hint' }, '設定の変更は、AI に依頼してください（MCP の update_project）。'),
    box('固定ルール（全プロジェクト共通）', h('p', {}, 'AI は、予想する回答が Yes になる形で質問を書く')),
    state.projects.map((p) => h('section', { accent: p.color },
      h('h2', {}, h('span', { class: 'swatch' }), `${p.emoji} ${p.name}`),
      box('作成方針（AI が作成前に読む）', h('p', {}, p.card_guidelines)),
      box('理由の候補', Object.entries(DECISION).map(([key, label]) => h('p', {}, `${label}：${p.reasons[key].join('／') || 'なし'}`))),
      box('通知', h('p', {}, `通常のカードは ${p.digest_minutes}分ごとにまとめて送る`)),
      box('安全', h('p', {}, `重要カードをスワイプ／ボタンで承認する：${p.allow_swipe_high_risk ? 'オン' : 'オフ'}`)))),
  ];
}

// ---- 描画 ----

function renderNav() {
  const item = (view, iconName, label) => h('button', {
    'aria-current': state.view === view ? 'page' : null,
    onclick: () => { state.view = view; render(); },
  }, icon(iconName), h('span', {}, label));
  $('nav').replaceChildren(item('deck', 'cards', 'カード'), item('list', 'list', '一覧'), item('settings', 'settings', '設定'));
}

// 本文が入りきらないときは、質問の文字を段階的に小さくする。それでも切れる場合は続きがあると示す
function fitCard(body) {
  if (!body) return;
  const overflows = () => body.scrollHeight > body.clientHeight;
  for (const size of ['small', 'smaller']) {
    if (overflows()) body.querySelector('.question')?.classList.add(size);
  }
  body.classList.toggle('clipped', overflows());
  if (overflows()) state.clipped.add(state.topId);
  else if (body.querySelector('.question')) state.clipped.delete(state.topId);
}

// 見た目に関わる値が変わったときだけ作り直す（定期読み込みで操作を邪魔しない）
function renderKey() {
  return JSON.stringify([
    state.view, state.project, state.asker, state.complexity, state.listTab, state.page, [...state.choice],
    [...state.pending], state.loaded, state.projects, state.cards.map((c) => [c.id, c.rev, c.status, c.verdict?.response_id]),
  ]);
}

function render() {
  if (state.dragging) return;
  const key = renderKey();
  if (key === state.rendered) return;
  state.rendered = key;
  const title = { list: '一覧', settings: 'プロジェクト設定' }[state.view];
  $('header').replaceChildren(...[
    title && h('h1', {}, title),
    state.view !== 'settings' && projectFilters(),
  ].filter(Boolean));
  const main = $('main');
  main.className = state.view;
  const views = { deck: deckView, list: listView, settings: settingsView };
  main.replaceChildren(...views[state.view]().flat().filter(Boolean));
  fitCard(main.querySelector('.card.top .card-body'));
  // 本文が切れているカードは、右に引いても詳細が開く
  const hint = main.querySelector('.card.top .stamp.right small');
  if (hint && state.clipped.has(state.topId)) hint.textContent = '指を離すと詳細を開く';
  renderNav();
}

// ---- 詳細シート ----

function closeSheet() {
  state.sheet = null;
  $('sheet').replaceChildren();
  $('app').inert = false;
}

function verdictText(card, response) {
  const parts = [`第${response.rev}版：${DECISION[response.decision]}`];
  if (response.selected.length) parts.push(optionLabels(card, response.selected));
  if (response.reasons.length) parts.push(response.reasons.join('、'));
  if (response.note) parts.push(`「${response.note}」`);
  return parts.join(' ／ ');
}

function answerPanel(card, sheet) {
  const project = projectOf(card.project);
  const decisions = h('div', { class: 'actions' });
  const reasons = h('div', { class: 'options', role: 'group', 'aria-label': '理由' });
  const note = h('textarea', { rows: '2', maxlength: '2000', placeholder: '自由入力', 'aria-label': '自由入力' });
  note.value = sheet.note;
  const send = h('button', { class: 'send' });

  const update = () => {
    decisions.replaceChildren(...[['reject', 'cross'], ['other', 'up'], ['approve', 'check']].map(([key, iconName]) =>
      roundButton(`${key} ${sheet.decision === key ? 'selected' : ''}`, iconName, DECISION[key], () => {
        sheet.decision = key;
        sheet.reason = null;
        update();
      }, { 'aria-pressed': String(sheet.decision === key) })));
    const candidates = [...project.reasons[sheet.decision], ...card.extra_reasons[sheet.decision]];
    reasons.replaceChildren(...candidates.map((reason) => h('button', {
      class: 'option',
      role: 'radio',
      'aria-checked': String(sheet.reason === reason),
      onclick: () => {
        sheet.reason = sheet.reason === reason ? null : reason;
        update();
      },
    }, reason)));
    updateSend();
  };
  const updateSend = () => {
    const filled = Boolean(sheet.reason || sheet.note.trim());
    send.textContent = {
      approve: filled ? '条件つきで承認して送信' : '承認して送信',
      reject: '否認して送信',
      other: '送信',
    }[sheet.decision];
    send.disabled = sheet.decision === 'other' && !filled;
  };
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
    };
    if (card.kind === 'choice' && sheet.decision === 'approve') body.selected = sheet.selected;
    const label = sheet.decision === 'approve'
      ? (card.kind === 'choice' ? optionLabels(card, sheet.selected) : card.yes_label)
      : sheet.decision === 'reject' ? card.no_label : (sheet.reason ?? 'その他');
    // rev はシートを開いた時点の値を送る（読んでいない内容には回答しない）
    if (await submit(card, body, label)) {
      closeSheet();
    } else if (state.sheet === sheet) {
      if (cardById(card.id)?.rev !== card.rev) openSheet(card.id, sheet.decision, sheet.note);
      else updateSend();
    }
  });
  update();
  return h('div', { class: 'panel' }, decisions, reasons, note, send);
}

function openSheet(cardId, decision, draft = '') {
  const card = cardById(cardId);
  if (!card) return;
  const project = projectOf(card.project);
  const sheet = {
    cardId,
    decision,
    reason: null,
    note: draft,
    selected: [...selectedOf(card)],
  };
  state.sheet = sheet;

  const options = h('div');
  const drawOptions = () => options.replaceChildren(...(card.kind === 'choice' ? [optionList(card, sheet.selected, (values) => {
    sheet.selected = values;
    drawOptions();
  })] : []));
  drawOptions();

  const grab = h('div', { class: 'grab', 'aria-hidden': 'true' }, h('i'));
  let grabY = null;
  grab.addEventListener('pointerdown', (event) => {
    grabY = event.clientY;
    grab.setPointerCapture(event.pointerId);
  });
  grab.addEventListener('pointerup', (event) => {
    if (grabY !== null && event.clientY - grabY > 60) closeSheet();
    grabY = null;
  });

  const past = card.history.filter((r) => r.rev !== card.rev || card.status !== 'open');
  const dialog = h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', tabindex: '-1', 'aria-label': card.title, accent: project.color },
    grab,
    h('div', { class: 'dialog-head' },
      h('h2', {}, card.title),
      h('button', { class: 'close', onclick: closeSheet }, '× 閉じる')),
    h('div', { class: 'dialog-body' },
      h('div', { class: 'card-head' }, h('span', { class: 'badge' }, `${project.emoji} ${project.name}`), h('span', { class: 'asker' }, askerText(card))),
      chips(card),
      h('p', { class: 'question' }, card.question),
      options,
      card.supplement && h('p', { class: 'supplement' }, card.supplement),
      card.attachments.length > 0 && h('div', { class: 'grid' }, card.attachments.map((a) => h('figure', { class: a.kind },
        a.kind === 'image'
          ? h('a', { href: fileUrl(card, a), target: '_blank', rel: 'noopener' }, media(card, a))
          : media(card, a),
        h('figcaption', {}, a.caption || a.name)))),
      h('p', { class: 'reason' }, `Yes → ${card.yes_label} ／ 予想の理由：${card.yes_reason}`),
      card.messages.map((m) => h('p', { class: 'message' }, `AI（${dateText(m.created_at)}）：${m.text}`)),
      past.map((r) => h('p', { class: 'history' }, `履歴　${verdictText(card, r)}`)),
      card.status === 'closed' && h('p', { class: 'guard' }, `このカードは終了しました：${card.closed_reason}`)),
    card.status !== 'closed' && answerPanel(card, sheet));
  $('sheet').replaceChildren(h('div', { class: 'backdrop', onclick: closeSheet }), dialog);
  $('app').inert = true;
  dialog.focus();
}

// ---- 起動 ----

function openLinkedCard() {
  const id = /^#card=(c_[a-f0-9]+)$/.exec(location.hash)?.[1];
  if (!id) return;
  const card = cardById(id);
  if (!card) return;
  closeSheet();
  state.view = 'deck';
  state.project = null;
  state.focusId = id;
  render();
  if (card.status !== 'open') openSheet(id, 'other');
}

window.addEventListener('hashchange', async () => {
  await refresh();
  openLinkedCard();
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.sheet) return closeSheet();
  if (state.sheet || state.view !== 'deck' || event.repeat) return undefined;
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

setInterval(tickUndo, 250);
setInterval(() => { if (!document.hidden) refresh(); }, 15_000);
window.addEventListener('resize', () => { state.rendered = ''; render(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
render();
refresh();
