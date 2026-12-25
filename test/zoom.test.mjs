import assert from 'node:assert/strict';
import test from 'node:test';
import { clampView, fitRatio, maxScale, zoomAt, nextLevel } from '../src/web/zoom.js';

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
