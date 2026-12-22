// 新しいカードの種類（command・number・datetime・rank・diff）の作成、回答、承認の条件
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { canAct } from '../src/push.mjs';
import { createStore } from '../src/store.mjs';
import { constraintTexts, dateTimeProblem, dateTimeText, parseDateTime, parseNumber } from '../src/web/kinds.js';

const NOW = Date.parse('2026-12-01T00:00:00Z');
const DIFF = 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-old\n+new\n';

function setup(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-kinds-'));
  const store = createStore({ dataDir: dir, lang: 'ja', undoSeconds: 0, now: () => NOW, ...options });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  store.updateProject({ project: 'game' });
  const create = (extra) => store.createCard({
    project: 'game', guidelines_rev: 1, asker: 'a', title: '件名', question: 'よいですか？',
    yes_label: '実行する', no_label: '見送る', yes_reason: '必要なため', ...extra,
  });
  // 新しい画面が送る形（表示した種類と、値のある種類は予想の値）
  const approve = (card, extra = {}, via = 'web') => store.answer(card.id, {
    rev: card.rev, decision: 'approve', method: 'sheet',
    ...(via === 'web' ? { shown: card.kind, ...(['number', 'datetime', 'rank'].includes(card.kind) ? { selected: card.predicted } : {}) } : {}),
    ...extra,
  }, via).card.verdict;
  return { store, create, approve };
}

const command = (value, extra = {}) => ({ kind: 'command', command: value, ...extra });
const number = (extra = {}) => ({ kind: 'number', number: { min: 0, max: 10000, step: 100, unit: '円' }, predicted: ['5000'], ...extra });
const datetime = (extra = {}) => ({ kind: 'datetime', predicted: ['2026-12-24T09:00:00+09:00'], ...extra });
const rank = (extra = {}) => ({ kind: 'rank', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }, { value: 'c', label: 'C' }], predicted: ['b', 'a', 'c'], ...extra });
const forbidden = { status: 403 };

test('command は原文のまま保存し、部分的な更新でも消えない', (t) => {
  const { store, create } = setup(t);
  const source = '  printf "a\\nb"\n';
  const card = create(command(source, { cwd: '/srv' }));
  assert.equal(store.getCard(card.id).command, source);
  const updated = store.updateCard({ card_id: card.id, patch: { title: '別の件名' } });
  assert.equal(updated.command, source);
  assert.equal(updated.cwd, '/srv');
  assert.throws(() => create(command('')), /error.required/);
  assert.throws(() => create(command('x'.repeat(4001))), /tooLong/);
  assert.throws(() => create(command('ls', { no_label: '' })), /error.required/);
});

test('危険な command と diff は、詳細シート以外（スワイプ・ボタン・通知・Slack）で承認できない', (t) => {
  const { store, create, approve } = setup(t, { allowHighRiskSwipe: true, allowHighRiskSlack: true });
  store.updateProject({ project: 'game', allow_swipe_high_risk: true });
  for (const extra of [command('rm -rf /tmp/x'), command('ls', { cwd: '/tmp/\u202ex' }), { kind: 'diff', diff: DIFF }]) {
    for (const risk of ['normal', 'high']) {
      const card = create({ ...extra, risk });
      for (const [method, via] of [['swipe', 'web'], ['button', 'web'], ['button', 'push'], ['button', 'slack'], ['sheet', 'slack']]) {
        assert.throws(() => approve(card, { method }, via), forbidden, `${extra.kind} ${method} ${via}`);
      }
      assert.equal(canAct(card), false);
      assert.equal(store.getCard(card.id).status, 'open', '回答は作られない');
      assert.equal(approve(card).approved, true);
    }
  }
});

test('安全な command はスワイプと Slack で承認できる。長いものは Slack では承認できない', (t) => {
  const { create, approve } = setup(t);
  assert.equal(approve(create(command('npm test')), { method: 'swipe' }).approved, true);
  assert.equal(approve(create(command('npm test')), { method: 'button' }, 'slack').approved, true);
  const long = create(command(`echo ${'a'.repeat(3500)}`));
  assert.throws(() => approve(long, {}, 'slack'), forbidden);
  assert.equal(approve(long, { method: 'swipe' }).approved, true);
});

test('number は範囲と刻みを確かめ、予想と違えば modified になる', (t) => {
  const { create, approve } = setup(t);
  const same = approve(create(number()), { method: 'swipe' });
  assert.deepEqual([same.selected, same.value, same.unit, same.modified], [['5000'], 5000, '円', false]);
  const changed = approve(create(number()), { selected: ['8000.0'] });
  assert.deepEqual([changed.selected, changed.value, changed.modified], [['8000'], 8000, true]);
  const card = create(number());
  for (const selected of [['10100'], ['-100'], ['150'], ['abc'], ['0x10'], [''], ['100', '200'], []]) {
    assert.throws(() => approve(card, { selected }), undefined, JSON.stringify(selected));
  }
  for (const bad of [{ predicted: ['1'] }, { predicted: [] }, { number: { min: 1, max: 1 } }, { number: { min: 0, max: 10, step: 0 } }, { number: undefined }]) {
    assert.throws(() => create(number(bad)), undefined, JSON.stringify(bad));
  }
  assert.equal(parseNumber({ min: 0, max: 1, step: 0.1 }, '0.3'), '0.3');
});

test('datetime は時差が必須で、UTC にそろえ、回答の時点で過去と範囲外を断る', (t) => {
  const { store, create, approve } = setup(t);
  const card = create(datetime());
  assert.deepEqual(card.predicted, ['2026-12-24T00:00:00.000Z']);
  const same = approve(card, { method: 'swipe' });
  assert.deepEqual([same.value, same.modified], ['2026-12-24T00:00:00.000Z', false]);
  assert.equal(approve(create(datetime()), { selected: ['2026-12-25T10:00:00Z'] }).modified, true);
  for (const bad of ['2026-12-24T09:00:00', '2026-12-24', '2027-02-30T00:00:00Z', 'tomorrow']) {
    assert.throws(() => create(datetime({ predicted: [bad] })), undefined, bad);
  }
  const past = create(datetime({ predicted: ['2026-11-01T00:00:00Z'] }));
  assert.throws(() => approve(past, { method: 'swipe' }), /datetimePast/);
  assert.equal(store.getCard(past.id).status, 'open');
  const limited = create(datetime({ datetime: { max: '2026-12-31T00:00:00Z' } }));
  assert.throws(() => approve(limited, { selected: ['2027-01-02T00:00:00Z'] }), /datetimeRange/);
  assert.equal(parseDateTime('2026-12-24T09:00+0900'), '2026-12-24T00:00:00.000Z');
  assert.equal(dateTimeProblem({}, '2026-11-01T00:00:00Z', NOW), 'past');
});

test('rank は全部の選択肢の並べ替えだけを受ける', (t) => {
  const { create, approve } = setup(t);
  const same = approve(create(rank()), { method: 'swipe' });
  assert.deepEqual([same.selected, same.selected_labels, same.modified], [['b', 'a', 'c'], ['B', 'A', 'C'], false]);
  assert.equal(approve(create(rank()), { selected: ['c', 'b', 'a'] }).modified, true);
  const card = create(rank());
  for (const selected of [['a', 'b'], ['a', 'a', 'b'], ['a', 'b', 'x']]) assert.throws(() => approve(card, { selected }));
  assert.throws(() => create(rank({ predicted: ['a'] })));
});

test('diff の行コメントは、位置を確かめて行を写し取る', (t) => {
  const { store, create, approve } = setup(t);
  assert.throws(() => create({ kind: 'diff', diff: 'not a diff' }), /error\.diff$/);
  assert.throws(() => create({ kind: 'diff', diff: `${DIFF}${'x'.repeat(50_000)}` }), /tooLong/);
  assert.throws(() => create({ kind: 'diff', diff: Array.from({ length: 31 }, () => DIFF).join('') }), /diffFiles/);
  const card = create({ kind: 'diff', diff: DIFF });
  for (const comment of [
    { file: 'b.js', line: 1, side: 'new', text: 'x' }, { file: 'a.js', line: 2, side: 'new', text: 'x' },
    { file: 'a.js', line: '1', side: 'new', text: 'x' }, { file: 'a.js', line: 1, side: 'new', text: '' },
  ]) assert.throws(() => approve(card, { comments: [comment] }), undefined, JSON.stringify(comment));
  assert.throws(() => approve(create(rank()), { comments: [{ file: 'a.js', line: 1, text: 'x' }] }));
  const sent = store.answer(card.id, {
    rev: 1, decision: 'other', method: 'sheet', comments: [{ file: 'a.js', line: 1, side: 'old', text: 'なぜ消す', code: '偽の行' }],
  }).card;
  assert.equal(sent.status, 'returned');
  assert.deepEqual(sent.verdict.comments, [{ file: 'a.js', line: 1, side: 'old', code: 'old', text: 'なぜ消す' }]);
  assert.deepEqual(sent.history[0].comments, sent.verdict.comments);
  const approved = approve(card, { comments: [{ file: 'a.js', line: 1, side: 'new', text: '名前を直す' }] });
  assert.equal(approved.has_conditions, true);
  assert.equal(approved.comments[0].code, 'new');
});

test('古いデータベースには comments 列を足す', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-kinds-old-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const open = () => createStore({ dataDir: dir, lang: 'ja', undoSeconds: 0 });
  const first = open();
  first.updateProject({ project: 'game' });
  const { id } = first.createCard({
    project: 'game', guidelines_rev: 1, asker: 'a', title: '件名', question: 'よいですか？',
    yes_label: '実行する', no_label: '見送る', yes_reason: '必要なため', ...command('ls'),
  });
  first.close();
  const db = new DatabaseSync(path.join(dir, 'projects', 'game.sqlite'));
  db.exec('ALTER TABLE responses DROP COLUMN comments');
  db.close();
  const reopened = open();
  assert.equal(reopened.answer(id, { rev: 1, decision: 'approve', shown: 'command' }).card.verdict.approved, true);
  reopened.close();
});

test('更新前の画面（shown や selected を送らない）からは、中身や値のあるカードを承認できない', (t) => {
  const { store, create } = setup(t);
  for (const extra of [command('npm test'), command('rm x'), { kind: 'diff', diff: DIFF }, number(), datetime(), rank()]) {
    const card = create(extra);
    const old = { rev: 1, decision: 'approve', method: 'sheet' };
    assert.throws(() => store.answer(card.id, old), { status: 409, message: 'error.reload' }, extra.kind);
    assert.throws(() => store.answer(card.id, { ...old, shown: 'yesno' }), { status: 409 }, extra.kind);
    assert.equal(store.getCard(card.id).status, 'open');
    assert.equal(store.answer(card.id, { ...old, decision: 'reject' }).card.status, 'answered', '否認はできる');
  }
});

test('unit は数字始まりと見えない文字を断り、安全な整数の外の数も断る', (t) => {
  const { create } = setup(t);
  for (const unit of ['0円', '１', '円\u200b', '\u2800']) {
    assert.throws(() => create(number({ number: { min: 0, max: 10000, unit } })), /error\.unit/, unit);
  }
  for (const spec of [{ min: 0, max: 2 ** 53 }, { min: -(2 ** 53), max: 0 }, { min: 0, max: 1, step: 1e300 }]) {
    assert.throws(() => create(number({ number: spec, predicted: ['0'] })), /error\.numberSpec/);
  }
});

test('刻みと日時の範囲を文にし、秒がある日時は秒まで出す', () => {
  const t = (key, params) => `${key} ${Object.values(params).join(' ')}`;
  assert.equal(constraintTexts({ kind: 'number', number: { min: 0, max: 10, step: 5, unit: '円' } }, t, 'ja').at(-1), 'number.step 5 円');
  assert.equal(constraintTexts({ kind: 'datetime', datetime: { max: '2027-01-01T00:00:00.000Z' } }, t, 'ja').length, 1);
  assert.match(dateTimeText('2027-01-01T00:00:45.000Z', 'ja'), /:00:45/);
  assert.doesNotMatch(dateTimeText('2027-01-01T00:00:00.000Z', 'ja'), /:00:00/);
});

test('重要な command は、印がなくてもスワイプや Slack の許可があっても詳細シートだけで承認する', (t) => {
  const { store, create, approve } = setup(t, { allowHighRiskSwipe: true, allowHighRiskSlack: true });
  store.updateProject({ project: 'game', allow_swipe_high_risk: true });
  for (const extra of [{ risk: 'high' }, { risk: 'high', title: 'deploy' }]) {
    const card = create(command('npm test', extra));
    for (const [method, via] of [['swipe', 'web'], ['button', 'web'], ['button', 'slack'], ['sheet', 'slack']]) {
      assert.throws(() => approve(card, { method }, via), forbidden, `${method} ${via}`);
    }
    assert.equal(store.getCard(card.id).status, 'open');
    assert.equal(approve(card).approved, true);
  }
  // command の件名の見えない文字も、印を付ける
  assert.throws(() => approve(create(command('npm test', { title: 'a\u202eb' })), { method: 'swipe' }), forbidden);
});

test('comments 列がないデータは、読み取り専用では列を足さずに読める', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-ro-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const writer = createStore({ dataDir: dir, lang: 'en' });
  writer.updateProject({ project: 'game' });
  const card = writer.createCard({
    project: 'game', guidelines_rev: 1, asker: 'a', title: 't', question: 'q', yes_label: 'Yes', no_label: 'No', yes_reason: 'r',
  });
  writer.answer(card.id, { rev: 1, decision: 'approve' });
  writer.close();
  const db = new DatabaseSync(path.join(dir, 'projects', 'game.sqlite'));
  db.exec('ALTER TABLE responses DROP COLUMN comments');
  db.close();
  const reader = createStore({ dataDir: dir, lang: 'en', readOnly: true });
  assert.equal(reader.getCard(card.id, 'human').verdict.approved, true);
  reader.close();
  const check = new DatabaseSync(path.join(dir, 'projects', 'game.sqlite'));
  assert.ok(!check.prepare('PRAGMA table_info(responses)').all().some((c) => c.name === 'comments'));
  check.close();
});
