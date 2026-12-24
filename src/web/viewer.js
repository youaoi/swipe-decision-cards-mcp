// 画像と動画の全画面ビューア。1つの表示と、2つの並列・ワイプ比較。動画は再生位置をそろえる
import { createZoom } from '/zoom.js';
import { createTransport } from '/transport.js';

// items: [{ label, url, video?, value?, badge? }]。right があれば2枚の比較。onPick があれば「選ぶ」ボタンを出す
export function openViewer({ h, icon, t, items, left, right = -1, onPick, onClose }) {
  const paired = right >= 0;
  const index = { left, right };
  let mode = 'sync';
  let wipe = 50;

  const level = h('button', { class: 'viewer-level', type: 'button', 'aria-label': t('viewer.reset') });
  const zoom = createZoom({ onChange: (view) => { level.textContent = `${view.scale.toFixed(1)}×`; } });
  const stage = h('div', { class: 'viewer-stage' });

  const select = (side) => {
    if (items.length < 2) return h('span', { class: `viewer-name ${side}` }, items[index[side]].label);
    const el = h('select', {
      class: `viewer-name ${side}`, 'aria-label': paired ? t(`compare.${side}`) : t('viewer.image'),
      onchange: (event) => {
        index[side] = Number(event.target.value);
        draw();
        stage.querySelector(`select.${side}`)?.focus();
      },
    }, items.map((item, i) => h('option', { value: String(i) }, item.label)));
    el.value = String(index[side]);
    return el;
  };

  const transport = items.some((item) => item.video) ? createTransport({ h, icon, t }) : null;

  // 同じ動画は作り直さない（並列とワイプを切り替えても、読み込み直さない）
  const videos = new Map();
  const image = (side) => {
    const item = items[index[side]];
    if (!item.video) return h('img', { src: item.url, alt: item.label, draggable: 'false' });
    const key = `${side}:${index[side]}`;
    if (!videos.has(key)) {
      videos.set(key, h('video', { src: `${item.url}#t=0.001`, 'aria-label': item.label, preload: 'auto', playsinline: true, muted: true }));
      videos.get(key).muted = true;
    }
    return videos.get(key);
  };
  // 見えている動画を、再生の操作に渡す
  const follow = (shown) => transport?.use(shown.filter(([, el]) => el.tagName === 'VIDEO')
    .map(([side, el]) => ({ el, label: items[index[side]].badge || items[index[side]].label })));

  const drawWipe = () => {
    const pane = h('div', { class: 'viewer-pane wipe' });
    const base = image('right');
    const top = image('left');
    const handle = h('div', {
      class: 'wipe-handle', role: 'slider', tabindex: '0', 'aria-label': t('viewer.divider'),
      'aria-valuemin': '0', 'aria-valuemax': '100',
    }, h('span', {}, '⇄'));
    const move = (value) => {
      wipe = Math.max(0, Math.min(100, value));
      pane.style.setProperty('--pos', `${wipe}%`);
      handle.setAttribute('aria-valuenow', String(Math.round(wipe)));
    };
    let dragging = false;
    handle.addEventListener('pointerdown', (event) => {
      dragging = true;
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener('pointermove', (event) => {
      const rect = pane.getBoundingClientRect();
      if (dragging && rect.width) move(((event.clientX - rect.left) / rect.width) * 100);
    });
    for (const type of ['pointerup', 'pointercancel']) handle.addEventListener(type, () => { dragging = false; });
    handle.addEventListener('keydown', (event) => {
      const step = { ArrowLeft: -2, ArrowRight: 2, Home: -100, End: 100 }[event.key];
      if (step === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      move(wipe + step);
    });
    pane.append(base, h('div', { class: 'wipe-overlay' }, top), handle, select('left'), select('right'));
    move(wipe);
    stage.replaceChildren(pane);
    zoom.attach(pane, base);
    zoom.follow(pane, top);
    follow([['left', top], ['right', base]]);
  };

  function draw() {
    zoom.clear();
    stage.className = `viewer-stage ${mode}`;
    if (paired && mode === 'wipe') drawWipe();
    else {
      const sides = paired ? ['left', 'right'] : ['left'];
      const panes = sides.map((side) => {
        const img = image(side);
        return { img, el: h('div', { class: 'viewer-pane' }, img, select(side)) };
      });
      stage.replaceChildren(...panes.map((p) => p.el));
      for (const { el, img } of panes) zoom.attach(el, img);
      follow(panes.map((p, i) => [sides[i], p.img]));
    }
    updatePick();
  }

  const picks = onPick ? (paired ? ['left', 'right'] : ['left']).map((side) => [side, h('button', {
    class: `button primary pick ${side}`,
    type: 'button',
    onclick: () => {
      const item = items[index[side]];
      if (item.value === undefined) return;
      onPick(item.value);
      close();
    },
  })]) : [];
  function updatePick() {
    for (const [side, button] of picks) {
      const item = items[index[side]];
      button.hidden = item.value === undefined;
      button.textContent = t('compare.pickOption', { label: item.badge || item.label });
    }
  }

  const tabs = paired && h('div', { class: 'compare-tabs', role: 'tablist' },
    [['sync', t('compare.modeSync')], ['wipe', t('compare.modeWipe')]].map(([key, label]) => h('button', {
      role: 'tab',
      type: 'button',
      'aria-selected': String(mode === key),
      onclick: (event) => {
        mode = key;
        for (const el of tabs.children) el.setAttribute('aria-selected', String(el === event.currentTarget));
        draw();
      },
    }, label)));

  level.addEventListener('click', () => zoom.reset());
  const viewer = h('div', { class: 'viewer', role: 'dialog', 'aria-modal': 'true', tabindex: '-1', 'aria-label': t('compare.zoom') },
    h('div', { class: 'viewer-bar' },
      h('button', { class: 'close', type: 'button', 'aria-label': t('close'), onclick: () => close() }, icon('cross')),
      tabs),
    stage,
    transport?.el,
    h('div', { class: 'viewer-bar foot' },
      h('div', { class: 'viewer-side' }, picks[0]?.[1]),
      level,
      h('div', { class: 'viewer-side end' }, picks[1]?.[1])));

  viewer.addEventListener('keydown', (event) => {
    if (event.target.tagName === 'SELECT' || event.metaKey || event.ctrlKey || event.altKey) return;
    if (transport?.key(event) || event.target.tagName === 'INPUT') return;
    const pan = { ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40] }[event.key];
    if (pan) zoom.panBy(...pan);
    else if (event.key === '+' || event.key === '=') zoom.zoomBy(1.4);
    else if (event.key === '-') zoom.zoomBy(1 / 1.4);
    else if (event.key === '0') zoom.reset();
    else return;
    event.preventDefault();
  });

  // 後ろの画面は操作させない
  const behind = [...document.body.children].map((el) => [el, el.inert]);
  const focused = document.activeElement;
  const resize = () => zoom.refresh();
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    transport?.close();
    for (const video of videos.values()) { video.removeAttribute('src'); video.load(); }
    window.removeEventListener('resize', resize);
    viewer.remove();
    for (const [el, inert] of behind) el.inert = inert;
    focused?.focus?.({ preventScroll: true });
    onClose?.();
  }

  for (const [el] of behind) el.inert = true;
  document.body.append(viewer);
  draw();
  window.addEventListener('resize', resize);
  viewer.focus();
  return close;
}
