import assert from 'node:assert/strict';
import test from 'node:test';
import { followAt } from '../src/web/transport.js';

test('a shorter video stays on its last frame', () => {
  assert.equal(followAt(2, 5), 2);
  assert.ok(followAt(8, 5) < 5 && followAt(8, 5) > 4.99);
  assert.equal(followAt(1, 0), 0);
});
