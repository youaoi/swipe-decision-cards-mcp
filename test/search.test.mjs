import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createToolHandler } from '../src/mcp.mjs';
import { searchCards, tokenize } from '../src/search.mjs';
import { createStore } from '../src/store.mjs';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-search-'));
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const store = createStore({ dataDir: dir, lang: 'en', now: () => clock });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const project of ['game', 'web']) store.updateProject({ project });
  const create = (title, question, extra = {}) => store.createCard({
    project: 'game', guidelines_rev: 1, asker: 'a', title, question, yes_label: 'Yes', no_label: 'No', yes_reason: 'r', ...extra,
  });
  const answer = (card, decision, extra = {}) => {
    store.answer(card.id, { rev: card.rev, decision, method: 'sheet', ...extra });
    clock += 10_000;
  };
  const ids = (input) => searchCards(store, input).cards.map((c) => c.card_id);
  return { store, create, answer, ids, tick: () => { clock += 10_000; } };
}

test('2文字ずつと単語に分ける', () => {
  assert.deepEqual([...tokenize('公開するAPI ｖ２')], ['公開', '開す', 'する', 'api', 'v2']);
  assert.deepEqual([...tokenize('删 삭제')], ['删', '삭제']);
});

test('4言語で、承認・否認が確定したカードを探せる', (t) => {
  const { store, create, answer, ids, tick } = setup(t);
  const ja = create('公開の確認', 'ストアに公開しますか');
  const zh = create('发布', '要删除旧日志吗');
  const ko = create('배포', '서버를 재시작할까요');
  const en = create('Deploy', 'Deploy the billing service today?', { tag: 'ops' });
  for (const card of [ja, zh, ko]) answer(card, 'approve');
  answer(en, 'reject', { reasons: ['Not needed'] });
  assert.deepEqual(ids({ query: '公開' }), [ja.id]);
  assert.deepEqual(ids({ query: '删除' }), [zh.id]);
  assert.deepEqual(ids({ query: '재시작' }), [ko.id]);
  assert.deepEqual(ids({ query: 'DEPLOY billing' }), [en.id]);
  assert.deepEqual(ids({ query: 'DEPLOY billing', tag: 'other' }), []);
  assert.deepEqual(ids({ query: 'DEPLOY billing', project: 'web' }), []);
  assert.deepEqual(ids({ query: 'unrelated words' }), []);

  const [found] = searchCards(store, { query: 'billing' }).cards;
  assert.deepEqual([found.approved, found.reasons, found.ask_again, found.project], [false, ['Not needed'], false, 'game']);
  assert.equal(found.by, undefined);

  // 未回答、保留、差し戻し、猶予中の回答は出さない。回答のないクローズも出さない
  create('billing open', 'billing?');
  answer(create('billing hold', 'billing?'), 'other', { reasons: ['On hold'] });
  answer(create('billing back', 'billing?'), 'other', { note: 'why' });
  store.updateCard({ card_id: create('billing closed', 'billing?').id, close_reason: 'gone' });
  const pending = create('billing pending', 'billing?');
  store.answer(pending.id, { rev: 1, decision: 'approve' });
  assert.deepEqual(ids({ query: 'billing' }), [en.id]);
  tick();
  assert.deepEqual(ids({ query: 'billing' }).sort(), [en.id, pending.id].sort());

  // 対応後に閉じたカードは含める
  store.updateCard({ card_id: en.id, close_reason: 'done' });
  assert.ok(ids({ query: 'billing' }).includes(en.id));
  assert.equal(ids({ query: 'billing', limit: 1 }).length, 1);
});

test('重要カード、条件付き、答え直し中は ask_again。入力の誤りは断る', (t) => {
  const { store, create, answer } = setup(t);
  const high = create('alpha', 'q', { risk: 'high' });
  const conditional = create('beta', 'q');
  const changing = create('gamma', 'q');
  answer(high, 'approve');
  answer(conditional, 'approve', { note: 'only tests' });
  answer(changing, 'approve');
  store.answer(changing.id, { rev: 1, decision: 'reject' });
  for (const query of ['alpha', 'beta', 'gamma']) {
    const [found] = searchCards(store, { query }).cards;
    assert.equal(found.ask_again, true, query);
    assert.equal(found.approved, true);
  }
  assert.equal(searchCards(store, { query: 'beta' }).cards[0].note, 'only tests');

  const call = createToolHandler({ store, notifier: { schedule() {} } });
  assert.equal(call('search_cards', { query: 'alpha' }).cards.length, 1);
  assert.match(call('search_cards', { query: 'alpha' }).note, /not approval/);
  for (const input of [{}, { query: 'x'.repeat(201) }, { query: 'a', limit: 11 }, { query: 'a', project: 'nope' }]) {
    assert.throws(() => call('search_cards', input));
  }
  // 探すだけで、回答は増えない
  assert.equal(store.getCard(changing.id, 'human').history.length, 2);
});

test('command と diff は常に ask_again。コマンドと場所で探せて、値・行コメント・状態も返す', (t) => {
  const { store, create, answer } = setup(t);
  const command = create('run', 'ok?', { kind: 'command', command: 'npm run migrate', cwd: '/srv/billing' });
  const diff = create('patch', 'ok?', { kind: 'diff', diff: '--- a/x.js\n+++ b/x.js\n@@ -1 +1 @@\n-a\n+b\n' });
  const number = create('budget', 'ok?', { kind: 'number', number: { min: 0, max: 100, unit: 'USD' }, predicted: ['10'] });
  answer(command, 'approve', { shown: 'command' });
  answer(diff, 'approve', { shown: 'diff', comments: [{ file: 'x.js', line: 1, text: 'rename' }] });
  answer(number, 'approve', { selected: ['20'] });
  store.updateCard({ card_id: number.id, close_reason: 'done' });
  const find = (query) => searchCards(store, { query }).cards[0];
  for (const query of ['migrate', 'billing']) {
    assert.deepEqual([find(query).card_id, find(query).ask_again, find(query).command], [command.id, true, 'npm run migrate']);
  }
  assert.deepEqual([find('patch').ask_again, find('patch').comments[0].text], [true, 'rename']);
  const found = find('budget');
  assert.deepEqual([found.modified, found.value, found.unit, found.status, found.closed_reason, found.ask_again],
    [true, 20, 'USD', 'closed', 'done', false]);
});
