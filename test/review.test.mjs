// レビューの指摘で直した動作
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createToolHandler } from '../src/mcp.mjs';
import { searchCards } from '../src/search.mjs';
import { createStore } from '../src/store.mjs';
import { detectDanger } from '../src/web/danger.js';

const base = {
  project: 'game', guidelines_rev: 1, asker: 'a', title: '税金の計算', question: 'よいですか？',
  yes_label: '実行する', no_label: '見送る', yes_reason: '必要なため',
};

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-review-'));
  const store = createStore({ dataDir: dir, lang: 'ja', undoSeconds: 0 });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  store.updateProject({ project: 'game' });
  const notifier = { schedule() {}, reschedule() {} };
  return { dir, store, call: createToolHandler({ store, notifier }) };
}

test('知らない項目と、種類に合わない項目は、捨てずに拒否する', (t) => {
  const { store, call } = setup(t);
  const unknown = { key: 'error.unknownField' };
  const wrongKind = { key: 'error.fieldKind' };
  assert.throws(() => call('create_card', { ...base, command: 'rm -rf /srv' }), wrongKind);
  assert.throws(() => call('create_card', { ...base, kind: 'command', command: 'ls', dir: '/prod' }), unknown);
  assert.throws(() => call('create_cards', { project: 'game', guidelines_rev: 1, cards: [{ ...base, project: undefined, guidelines_rev: undefined, priority: 'high' }] }), unknown);
  assert.equal(store.listCards({}).length, 0);
  const { card_id } = call('create_card', { ...base, command: '', number: {} });
  assert.throws(() => call('update_card', { card_id, patch: { command: 'ls' } }), wrongKind);
  assert.equal(call('update_card', { card_id, patch: { kind: 'command', command: 'ls' } }).rev, 2);
});

test('読めないプロジェクトの DB があっても、索引の補修は続ける', (t) => {
  const { dir, store } = setup(t);
  store.updateProject({ project: 'broken' });
  fs.writeFileSync(path.join(dir, 'projects', 'broken.sqlite'), 'not a database '.repeat(200));
  t.mock.method(console, 'error', () => {});
  assert.doesNotThrow(() => store.repairCardIndex());
});

test('1文字の日本語でも過去のカードが見つかる', (t) => {
  const { store } = setup(t);
  const card = store.createCard(base);
  store.answer(card.id, { rev: 1, decision: 'approve', method: 'sheet' }, 'web');
  assert.equal(searchCards(store, { query: '税' }).cards.length, 1);
});

test('シェルに渡す・読みにくい書き方と、削除の操作に印を付ける', () => {
  for (const command of [
    "$'\\x72\\x6d' -rf ~/x", 'r$@m -rf x', 'r${z}m -rf x', "printf 'x' | sh", 'echo 6d72 | xxd -r -p',
    'aws s3 rb s3://b --force', 'git checkout HEAD f', 'gh api -X DELETE x', 'curl -X DELETE http://x',
  ]) assert.ok(detectDanger(command).length, command);
  for (const command of ['git checkout main', "IFS=$'\\n'; echo ok || true", 'cat a | grep sh', 'curl -X GET http://x']) {
    assert.deepEqual(detectDanger(command).filter((f) => f.reason !== 'obscure'), [], command);
  }
  assert.deepEqual(detectDanger('ls ${HOME}/x | shasum'), []);
});
