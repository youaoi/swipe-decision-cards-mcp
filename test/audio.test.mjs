import assert from 'node:assert/strict';
import test from 'node:test';
import { UPLOAD_LIMITS } from '../src/rules.mjs';
import { loudness, matchGains, peaks, positionAt } from '../src/web/audio.js';

test('peaks take the largest absolute value of all channels in each bucket', () => {
  const left = Float32Array.of(0.1, -0.5, 0.2, 0);
  const right = Float32Array.of(0, 0.25, -0.75, 0);
  assert.deepEqual([...peaks([left, right], 2)], [0.5, 0.75]);
});

test('loudness ignores silence, and matching only turns sounds down', () => {
  const tone = new Float32Array(800).fill(0.5);
  const padded = new Float32Array(1600);
  padded.set(tone);
  assert.ok(Math.abs(loudness([padded], 1000) - 0.5) < 1e-6);
  assert.deepEqual(matchGains([0.5, 0.25, 0]), [0.5, 1, 1]);
});

test('the position follows the loop', () => {
  const loop = { start: 2, end: 5 };
  assert.equal(positionAt(2, 2, 10, loop), 4);
  assert.equal(positionAt(2, 4, 10, loop), 3);
  assert.equal(positionAt(2, 4, 4, loop), 2);
  assert.equal(positionAt(8, 5, 10, null), 10);
  assert.equal(positionAt(8, 1, 10, loop), 9);
  // 区間より短い候補は、長さを超えない
  assert.equal(positionAt(0, 5, 4, { start: 6, end: 8 }), 4);
});

test('audio uploads are limited like other files', () => {
  assert.equal(UPLOAD_LIMITS.audio, UPLOAD_LIMITS.file);
});
