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
    addEventListener: (type, fn) => { on[type] = fn; },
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
  guardPageZoom({
    addEventListener: (type, fn) => { (on[type] ??= []).push(fn); },
    defaultView: { visualViewport: viewport },
    documentElement: { classList: { toggle: () => {} } },
  });
  let clicks = 0;
  const button = { click: () => { clicks += 1; } };
  const target = (inside) => ({ closest: (selector) => (selector.startsWith(inside) ? button : null) });
  const tap = (at, { el = target('button'), moved = 0 } = {}) => {
    let prevented = false;
    for (const fn of on.touchstart) fn({ touches: [{ clientX: 0, clientY: 0 }], target: el });
    for (const fn of on.touchend) {
      fn({ touches: [], changedTouches: [{ clientX: moved, clientY: 0 }], timeStamp: at, cancelable: true, target: el, preventDefault: () => { prevented = true; } });
    }
    return prevented;
  };
  assert.equal(tap(1000), false);
  assert.equal(tap(1200), true);
  assert.equal(clicks, 1);
  assert.equal(tap(2000), false);
  // なぞった操作は数えない
  assert.equal(tap(2100, { moved: 80 }), false);
  assert.equal(tap(2200), false);
  // 入力欄はそのまま
  assert.equal(tap(2300, { el: target('input') }), false);
  // 拡大されているときは、ダブルタップで戻せるようにする
  viewport.scale = 1.6;
  tap(3000);
  assert.equal(tap(3100), false);
  assert.equal(clicks, 1);
});
