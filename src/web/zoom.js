// 画像の拡大と移動。表示の状態（倍率と位置）は1つで、渡された複数の画像に同じ変形をかける。
// 位置は、枠の中心を原点にした画面のピクセル

const MIN = 1;
const MIN_MAX = 8; // 小さい画像でも、ここまでは拡大できる
const PIXEL = 4; // 画像の1画素が、この大きさになるまで拡大できる
const LIMIT = 64;
const DOUBLE_TAP = 2.5;

// 画像と動画の、元の大きさ
const sizeOf = (media) => ({ w: media.naturalWidth || media.videoWidth || 0, h: media.naturalHeight || media.videoHeight || 0 });

// 枠に全体を収めたときの、画像の1画素の大きさ
export const fitRatio = (pane, natural) => (natural.w && natural.h ? Math.min(pane.w / natural.w, pane.h / natural.h) : 1);

export const maxScale = (ratio) => Math.min(LIMIT, Math.max(MIN_MAX, PIXEL / (ratio || 1)));

// 倍率の表示を押すたびに進む段階。最大まで行ったら全体表示に戻る
export const nextLevel = (scale, max) => [2, 4, 8, max].find((level) => level <= max && level > scale + 0.05) ?? MIN;

// 画像が枠より大きい分だけ動かせる
export function clampView(view, pane, content, max) {
  const scale = Math.min(max, Math.max(MIN, view.scale));
  const limit = (side) => Math.max(0, (content[side] * scale - pane[side]) / 2);
  const clamp = (value, edge) => Math.min(edge, Math.max(-edge, value)) || 0;
  return { scale, x: clamp(view.x, limit('w')), y: clamp(view.y, limit('h')) };
}

// anchor の下にある点を動かさずに、倍率を変える
export function zoomAt(view, scale, anchor) {
  const k = scale / view.scale;
  return { scale, x: anchor.x - (anchor.x - view.x) * k, y: anchor.y - (anchor.y - view.y) * k };
}

export function createZoom({ onChange } = {}) {
  let view = { scale: MIN, x: 0, y: 0 };
  let panes = []; // { el, img }

  const measure = () => {
    const pane = { w: 0, h: 0 };
    const content = { w: 0, h: 0 };
    let ratio = Infinity;
    for (const { el, img } of panes) {
      const size = { w: el.clientWidth, h: el.clientHeight };
      const natural = sizeOf(img);
      const fit = fitRatio(size, natural);
      pane.w = size.w;
      pane.h = size.h;
      content.w = Math.max(content.w, natural.w ? natural.w * fit : size.w);
      content.h = Math.max(content.h, natural.h ? natural.h * fit : size.h);
      if (natural.w) ratio = Math.min(ratio, fit);
    }
    return { pane, content, ratio: Number.isFinite(ratio) ? ratio : 1 };
  };

  const apply = (next) => {
    const { pane, content, ratio } = measure();
    view = clampView(next, pane, content, maxScale(ratio));
    for (const { el, img } of panes) {
      img.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
      const fit = fitRatio({ w: el.clientWidth, h: el.clientHeight }, sizeOf(img));
      // 画素を確かめる倍率では、ぼかさずに見せる
      img.classList.toggle('pixelated', fit * view.scale >= PIXEL);
    }
    onChange?.(view);
  };

  // 画面の座標を、枠の中心を原点にした座標にする
  const local = (el, x, y) => {
    const rect = el.getBoundingClientRect();
    return { x: x - rect.left - rect.width / 2, y: y - rect.top - rect.height / 2 };
  };
  const busy = (on) => { for (const { img } of panes) img.style.willChange = on ? 'transform' : ''; };

  const pointers = new Map();
  let moved = 0;
  let downAt = 0;
  let lastTap = null;

  // 上限で止めてから固定点を計算する（後で止めると、画像が横へ流れる）
  const zoomTo = (scale, anchor) => zoomAt(view, Math.min(maxScale(measure().ratio), Math.max(MIN, scale)), anchor);
  let base = null; // 1本目の指が触れた枠。2本指が別の枠にまたがっても、同じ原点で計算する

  const toggle = (anchor) => apply(view.scale > MIN + 0.01 ? { scale: MIN, x: 0, y: 0 } : zoomTo(DOUBLE_TAP, anchor));

  function attach(el, img) {
    panes.push({ el, img });
    for (const type of ['load', 'loadedmetadata']) img.addEventListener(type, () => apply(view));
    el.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target.closest('select, button, [role="slider"]')) return;
      el.setPointerCapture(event.pointerId);
      if (!pointers.size) {
        moved = 0;
        downAt = event.timeStamp;
        base = el;
      }
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      busy(true);
    });
    el.addEventListener('pointermove', (event) => {
      const last = pointers.get(event.pointerId);
      if (!last) return;
      const point = { x: event.clientX, y: event.clientY };
      const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
      pointers.set(event.pointerId, point);
      moved += Math.hypot(point.x - last.x, point.y - last.y);
      if (!other) {
        apply({ scale: view.scale, x: view.x + point.x - last.x, y: view.y + point.y - last.y });
        return;
      }
      // 2本指：指の間隔で拡大し、指の中点の移動で動かす
      const span = (a) => Math.hypot(a.x - other.x, a.y - other.y) || 1;
      const mid = (a) => local(base ?? el, (a.x + other.x) / 2, (a.y + other.y) / 2);
      const next = zoomTo(view.scale * (span(point) / span(last)), mid(last));
      const from = mid(last);
      const to = mid(point);
      apply({ scale: next.scale, x: next.x + to.x - from.x, y: next.y + to.y - from.y });
      moved += 100; // 2本指の操作はタップにしない
    });
    const end = (event) => {
      if (!pointers.delete(event.pointerId) || pointers.size) return;
      busy(false);
      if (event.type !== 'pointerup' || moved > 8 || event.timeStamp - downAt > 300) {
        lastTap = null;
        return;
      }
      const tap = { t: event.timeStamp, x: event.clientX, y: event.clientY };
      if (lastTap && tap.t - lastTap.t < 320 && Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) < 30) {
        lastTap = null;
        toggle(local(el, tap.x, tap.y));
      } else lastTap = tap;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    // マウスのホイールと、トラックパッドのピンチ（ctrlKey つきの wheel）
    el.addEventListener('wheel', (event) => {
      event.preventDefault();
      const speed = event.ctrlKey ? 0.012 : 0.0025;
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      apply(zoomTo(view.scale * Math.exp(-delta * speed), local(el, event.clientX, event.clientY)));
    }, { passive: false });
    // Mac の Safari は、トラックパッドのピンチを gesture イベントで送る（指で触れているときは、上の処理が受ける）
    let gesture = 1;
    el.addEventListener('gesturestart', (event) => { event.preventDefault(); gesture = 1; });
    el.addEventListener('gesturechange', (event) => {
      event.preventDefault();
      if (pointers.size) return;
      const factor = event.scale / gesture;
      gesture = event.scale;
      apply(zoomTo(view.scale * factor, local(el, event.clientX, event.clientY)));
    });
    apply(view);
  }

  return {
    attach,
    // 同じ枠に重ねた画像。変形だけを合わせる
    follow: (el, img) => {
      panes.push({ el, img });
      for (const type of ['load', 'loadedmetadata']) img.addEventListener(type, () => apply(view));
      apply(view);
    },
    // 画像を入れ替えるときは、枠を登録し直す（倍率と位置は残る）
    clear: () => { panes = []; pointers.clear(); },
    refresh: () => apply(view),
    // 倍率を次の段階にする（画面の中央を中心に）
    cycle: () => {
      const scale = nextLevel(view.scale, maxScale(measure().ratio));
      apply(scale === MIN ? { scale, x: 0, y: 0 } : zoomTo(scale, { x: 0, y: 0 }));
    },
    reset: () => apply({ scale: MIN, x: 0, y: 0 }),
    zoomBy: (factor) => apply(zoomTo(view.scale * factor, { x: 0, y: 0 })),
    panBy: (x, y) => apply({ scale: view.scale, x: view.x + x, y: view.y + y }),
  };
}

// 画面全体はピンチで拡大させない。拡大できる画像（data-zoom）の上でのピンチアウトは、拡大画面を開く
// 画面全体が拡大されてしまったときは、指で戻せるように止めるのをやめる
export function guardPageZoom(doc) {
  let pinch = null;
  const viewport = doc.defaultView?.visualViewport;
  const zoomed = () => (viewport?.scale ?? 1) > 1.01;
  const mark = () => doc.documentElement.classList.toggle('page-zoomed', zoomed());
  mark(); // 拡大されたまま読み込み直すこともある
  viewport?.addEventListener('resize', mark);
  const span = (touches) => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  doc.addEventListener('touchstart', (event) => {
    if (event.touches.length !== 2) { pinch = null; return; }
    const target = event.target.closest?.('[data-zoom]');
    pinch = target ? { target, start: span(event.touches) } : null;
  }, { passive: true });
  doc.addEventListener('touchmove', (event) => {
    if (event.touches.length < 2 || zoomed()) return;
    event.preventDefault();
    if (pinch && span(event.touches) > pinch.start * 1.2) {
      const { target } = pinch;
      pinch = null;
      if (target.isConnected) target.openZoom?.();
    }
  }, { passive: false });
  for (const type of ['touchend', 'touchcancel']) {
    doc.addEventListener(type, (event) => { if (event.touches.length < 2) pinch = null; }, { passive: true });
  }
  for (const type of ['gesturestart', 'gesturechange']) {
    doc.addEventListener(type, (event) => { if (!zoomed()) event.preventDefault(); }, { passive: false });
  }
  doc.addEventListener('wheel', (event) => { if (event.ctrlKey && !zoomed()) event.preventDefault(); }, { passive: false });
  guardDoubleTap(doc, zoomed);
}

// iOS は touch-action を指定していても、ダブルタップで画面を拡大することがある。
// 同じあたりを続けてタップしたら 2 回目の既定の動作を止め、止めると消える click は代わりに起こす
function guardDoubleTap(doc, zoomed) {
  // 代わりの click では働かない操作（入力欄、ラベル経由の選択、動画・音声の標準の操作）は、そのままにする
  const NATIVE = 'input, textarea, select, label, video, audio';
  let start = null;
  let last = null;
  const moved = (from, to) => Math.hypot(to.clientX - from.clientX, to.clientY - from.clientY);
  doc.addEventListener('touchstart', (event) => {
    start = event.touches.length === 1 ? { clientX: event.touches[0].clientX, clientY: event.touches[0].clientY } : null;
  }, { passive: true });
  // 途中で大きく動いたものは、元の位置に戻ってきてもタップにしない
  doc.addEventListener('touchmove', (event) => {
    if (start && moved(start, event.touches[0]) >= 10) start = null;
  }, { passive: true });
  doc.addEventListener('touchcancel', () => { start = null; last = null; }, { passive: true });
  doc.addEventListener('touchend', (event) => {
    const end = event.changedTouches?.[0];
    const tap = start && end && !event.touches.length && moved(start, end) < 10;
    start = null;
    if (!tap || event.target.closest?.(NATIVE)) { last = null; return; }
    const quick = last && event.timeStamp - last.time < 500 && moved(last, end) < 80;
    last = { time: event.timeStamp, clientX: end.clientX, clientY: end.clientY };
    if (!quick || zoomed() || !event.cancelable) return;
    // 入力中に欄の外をタップしたときは、キーボードが閉じるようにする
    if (doc.activeElement?.matches?.('input, textarea, select')) return;
    event.preventDefault();
    const el = event.target.closest?.('button, a, summary') ?? event.target;
    if (el.isConnected !== false) el.click?.(); // 押している間に描き直された古いボタンは押さない
  }, { passive: false });
}
