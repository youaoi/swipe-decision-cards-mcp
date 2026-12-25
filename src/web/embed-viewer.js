// Figma・Canva の全画面表示。拡大や移動は、埋め込んだ画面の操作に任せる

// この中でできること。親の画面を別のページへ移すことは許さない
const SANDBOX = 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-storage-access-by-user-activation';
// Canva は公開済みのデザインを見るだけなので、入力とログインのための許可は渡さない
const VIEW_ONLY = 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox';
const WIDE = '(orientation: landscape) and (min-width: 700px)';

// items: [{ label, service, url, src, value?, badge? }]。onPick があれば「選ぶ」ボタンを出す。
// 2件なら、横長の画面では左右に並べる。それ以外は切り替える
export function openEmbedViewer({ h, icon, t, items, active = 0, onPick, onClose }) {
  let current = Math.max(0, active);
  const media = window.matchMedia(WIDE);
  const side = () => items.length === 2 && media.matches;

  const panes = items.map((item) => {
    const open = h('a', { class: 'embed-open', href: item.url, target: '_blank', rel: 'noopener noreferrer' }, t('embed.open'));
    const pick = onPick && item.value !== undefined && h('button', {
      class: 'button primary', type: 'button',
      onclick: () => {
        onPick(item.value);
        close();
      },
    }, t('compare.pickOption', { label: item.badge || item.label }));
    const slot = h('div', { class: 'embed-slot' });
    const el = h('div', { class: 'embed-pane' },
      h('div', { class: 'embed-head' }, h('strong', {}, item.label), h('span', { class: 'chip' }, item.service), open),
      slot,
      pick && h('div', { class: 'embed-foot' }, pick));
    return { el, slot, frame: null };
  });

  const tabs = items.length > 1 && h('div', { class: 'compare-tabs', role: 'tablist' },
    items.map((item, i) => h('button', {
      role: 'tab', type: 'button',
      onclick: () => { current = i; draw(); },
    }, item.badge || item.label)));

  // 一度読み込んだ枠は、切り替えても残す（表示していた場所を保つ）
  function load(pane, item) {
    if (pane.frame) return;
    pane.frame = h('iframe', {
      src: item.src, title: item.label, sandbox: item.service === 'Canva' ? VIEW_ONLY : SANDBOX, referrerpolicy: 'no-referrer', allow: 'fullscreen',
    });
    pane.slot.replaceChildren(pane.frame);
  }

  const title = h('strong', {}, t('embed.title'));

  function draw() {
    const both = side();
    if (tabs) tabs.hidden = both;
    title.hidden = Boolean(tabs) && !both;
    panes.forEach((pane, i) => {
      const shown = both || i === current;
      pane.el.hidden = !shown;
      // 並べて見せても、ボタンを押していない別のサービスには接続しない
      if (i === current || (shown && items[i].service === items[current].service)) load(pane, items[i]);
      else if (shown && !pane.frame && !pane.slot.firstChild) {
        pane.slot.append(h('button', { class: 'chip-btn embed-load', type: 'button', onclick: () => load(pane, items[i]) }, t('embed.show')));
      }
      tabs?.children[i]?.setAttribute('aria-selected', String(i === current));
    });
  }

  const view = h('div', { class: 'viewer embed', role: 'dialog', 'aria-modal': 'true', tabindex: '-1', 'aria-label': t('embed.title') },
    h('div', { class: 'viewer-bar' },
      h('button', { class: 'close', type: 'button', 'aria-label': t('close'), onclick: () => close() }, icon('cross')),
      tabs, title),
    h('div', { class: 'embed-stage' }, panes.map((pane) => pane.el)));

  const behind = [...document.body.children].map((el) => [el, el.inert]);
  const focused = document.activeElement;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    media.removeEventListener('change', draw);
    view.remove();
    for (const [el, inert] of behind) el.inert = inert;
    focused?.focus?.({ preventScroll: true });
    onClose?.();
  }

  for (const [el] of behind) el.inert = true;
  document.body.append(view);
  draw();
  media.addEventListener('change', draw);
  view.focus();
  return close;
}
