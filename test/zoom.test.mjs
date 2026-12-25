import assert from 'node:assert/strict';
import test from 'node:test';
import { clampView, fitRatio, maxScale, zoomAt, nextLevel, guardPageZoom } from '../src/web/zoom.js';

const pane = { w: 400, h: 600 };

test('the maximum zoom follows the size of the image, and is at least 8x', () => {
  assert.equal(maxScale(fitRatio(pane, { w: 800, h: 600 })), 8);
  assert.equal(maxScale(fitRatio(pane, { w: 4000, h: 3000 })), 40);
  assert.equal(maxScale(fitRatio(pane, { w: 100000, h: 100 })), 64);
  assert.equal(maxScale(fitRatio(pane, { w: 0, h: 0 })), 8);
});

test('the point under the anchor stays where it is while zooming', () => {
  const view = { scale: 2, x: 10, y: -20 };
  const anchor = { x: 50, y: 60 };
  const next = zoomAt(view, 5, anchor);
  const source = (v) => ({ x: (anchor.x - v.x) / v.scale, y: (anchor.y - v.y) / v.scale });
  assert.deepEqual(source(next), source(view));
});

test('the image cannot be moved out of the pane or zoomed below the whole view', () => {
  const content = { w: 400, h: 300 };
  assert.deepEqual(clampView({ scale: 0.5, x: 90, y: -90 }, pane, content, 8), { scale: 1, x: 0, y: 0 });
  assert.deepEqual(clampView({ scale: 2, x: 999, y: 999 }, pane, content, 8), { scale: 2, x: 200, y: 0 });
  assert.equal(clampView({ scale: 20, x: 0, y: 0 }, pane, content, 8).scale, 8);
});

test('the zoom label steps through levels and returns to the whole view', () => {
  assert.deepEqual([1, 2, 4, 8].map((scale) => nextLevel(scale, 8)), [2, 4, 8, 1]);
  assert.equal(nextLevel(8, 20), 20);
  assert.equal(nextLevel(20, 20), 1);
  assert.equal(nextLevel(2.5, 20), 4);
});

test('画面全体の拡大は止め、拡大されてしまったら指で戻せる', () => {
  const on = {};
  const classes = new Set();
  const viewport = { scale: 1, addEventListener: (type, fn) => { on[`viewport.${type}`] = fn; } };
  guardPageZoom({
    addEventListener: (type, fn) => { on[type] ??= fn; }, // 同じ種類は、先に登録される拡大の抑止を調べる
    defaultView: { visualViewport: viewport },
    documentElement: { classList: { toggle: (name, value) => { if (value) classes.add(name); else classes.delete(name); } } },
  });
  const blocked = (type) => {
    let prevented = false;
    on[type]({ touches: [{ clientX: 0, clientY: 0 }, { clientX: 50, clientY: 0 }], preventDefault: () => { prevented = true; } });
    return prevented;
  };
  assert.equal(blocked('touchmove'), true);
  assert.equal(blocked('gesturestart'), true);

  viewport.scale = 1.6;
  on['viewport.resize']();
  assert.equal(classes.has('page-zoomed'), true);
  assert.equal(blocked('touchmove'), false);
  assert.equal(blocked('gesturestart'), false);

  viewport.scale = 1;
  on['viewport.resize']();
  assert.equal(classes.has('page-zoomed'), false);
  assert.equal(blocked('touchmove'), true);
});

test('続けてタップしても画面を拡大させず、ボタンの click は失わない', () => {
  const on = {};
  const viewport = { scale: 1, addEventListener: () => {} };
  const doc = {
    addEventListener: (type, fn) => { (on[type] ??= []).push(fn); },
    defaultView: { visualViewport: viewport },
    documentElement: { classList: { toggle: () => {} } },
    activeElement: null,
  };
  guardPageZoom(doc);
  let clicks = 0;
  const button = { isConnected: true, click: () => { clicks += 1; } };
  const target = (tag) => ({ closest: (selector) => (selector.split(', ').includes(tag) ? button : null) });
  const point = (x) => ({ clientX: x, clientY: 0 });
  const tap = (at, { el = target('button'), x = 0, path = [], cancel = false } = {}) => {
    let prevented = false;
    for (const fn of on.touchstart) fn({ touches: [point(x)], target: el });
    for (const to of path) for (const fn of on.touchmove) fn({ touches: [point(to)], preventDefault: () => {} });
    if (cancel) { for (const fn of on.touchcancel) fn({ touches: [] }); return false; }
    for (const fn of on.touchend) {
      fn({ touches: [], changedTouches: [point(x)], timeStamp: at, cancelable: true, target: el, preventDefault: () => { prevented = true; } });
    }
    return prevented;
  };
  assert.equal(tap(1000), false);
  assert.equal(tap(1200), true);
  assert.equal(clicks, 1);
  // 間があく、離れた場所、途中で動いた、中断された、のどれかなら数えない
  assert.equal(tap(2000), false);
  assert.equal(tap(2100, { x: 200 }), false);
  tap(3000);
  assert.equal(tap(3100, { path: [80, 0] }), false);
  assert.equal(tap(3200), false);
  tap(4000, { cancel: true });
  assert.equal(tap(4100), false);
  // 入力欄、ラベル、動画・音声はそのまま
  for (const [i, tag] of ['input', 'label', 'video', 'audio'].entries()) {
    const at = 5000 + i * 1000;
    tap(at);
    assert.equal(tap(at + 100, { el: target(tag) }), false, tag);
    assert.equal(tap(at + 200), false, `${tag} の直後`);
  }
  // 入力中は、キーボードを閉じられるようにする
  doc.activeElement = { matches: () => true };
  tap(10000);
  assert.equal(tap(10100), false);
  doc.activeElement = null;
  // 描き直しで切り離されたボタンは押さない
  button.isConnected = false;
  tap(11000);
  assert.equal(tap(11100), true);
  button.isConnected = true;
  // 拡大されているときは、ダブルタップで戻せるようにする
  viewport.scale = 1.6;
  tap(12000);
  assert.equal(tap(12100), false);
  assert.equal(clicks, 1);
});
