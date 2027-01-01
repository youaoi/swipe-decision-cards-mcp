// 保留・差し戻しのカードを、人が画面から終わらせる操作と、それを戻す操作
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startApp } from '../src/app.mjs';
import { callTool, connect } from '../src/client.mjs';
import { createStore } from '../src/store.mjs';
import { LOCALES } from '../src/web/i18n.js';

const card = (extra = {}) => ({
  project: 'game', guidelines_rev: 1, asker: 'a', title: 't', question: 'q?', yes_label: 'y', no_label: 'n', yes_reason: 'r', ...extra,
});

function setup(t, lang = 'en') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-finish-'));
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const store = createStore({ dataDir: dir, lang, now: () => clock });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  store.updateProject({ project: 'game' });
  const answered = (reasons, decision = 'other', extra = {}) => {
    const { id } = store.createCard(card(extra));
    const { response_id: response } = store.answer(id, { rev: 1, decision, reasons, ...(decision === 'other' ? {} : { method: 'button' }) });
    return { id, response };
  };
  return { store, answered, later: (ms) => { clock += ms; } };
}
const fails = (status) => (error) => error.status === status;

test('a held or sent-back card can be closed and put back, and the answer stays as it was', (t) => {
  const { store, answered, later } = setup(t);
  const reasons = LOCALES.en['defaults.reasons'].other;
  const hold = LOCALES.en['defaults.hold'];
  for (const [reason, status] of [[hold, 'hold'], [reasons.find((r) => r !== hold), 'returned']]) {
    const { id, response } = answered([reason]);
    later(6000);
    assert.equal(store.getCard(id).status, status);
    const done = store.finish(id, response).card;
    assert.equal(done.status, 'closed');
    assert.equal(done.closed_from, status);
    const seen = store.getCard(id);
    assert.equal(seen.status, 'closed');
    assert.equal(seen.closed_reason, 'Closed by the user');
    assert.equal(seen.verdict.approved, false);
    assert.equal(seen.verdict.decision, 'other');
    assert.equal(seen.verdict.response_id, response);
    assert.equal(seen.closed_from, undefined, 'only the screen needs it');
    assert.throws(() => store.finish(id, response), fails(409));

    const back = store.reopen(id, response).card;
    assert.equal(back.status, status);
    assert.equal(back.closed_from, undefined);
    assert.equal(back.rev, 1);
    assert.equal(back.verdict.response_id, response);
    assert.throws(() => store.reopen(id, response), fails(409));
  }
});

test('waiting, approved and rejected cards cannot be closed or reopened this way', (t) => {
  const { store, answered, later } = setup(t);
  const open = store.createCard(card()).id;
  for (const expected of [undefined, null, 1]) assert.throws(() => store.finish(open, expected), fails(409));
  for (const decision of ['approve', 'reject']) {
    const { id, response } = answered([], decision);
    later(6000);
    assert.throws(() => store.finish(id, response), fails(409));
    store.updateCard({ card_id: id, close_reason: 'done' });
    assert.throws(() => store.reopen(id, response), fails(409), 'an approval must not come back');
    assert.equal(store.getCard(id).status, 'closed');
  }
  store.updateCard({ card_id: open, close_reason: 'withdrawn' });
  assert.throws(() => store.reopen(open, null), fails(409));
});

test('an answer the screen has not seen is not closed', (t) => {
  const { store, answered, later } = setup(t);
  const hold = LOCALES.en['defaults.hold'];
  const { id, response } = answered([hold]);
  later(6000);
  const newer = store.answer(id, { rev: 1, decision: 'approve', method: 'button' }).response_id;
  assert.throws(() => store.finish(id, response), fails(409));
  assert.throws(() => store.finish(id, newer), fails(409));
  assert.throws(() => store.finish(id, String(response)), fails(409));
  assert.equal(store.getCard(id, 'human').status, 'answered');

  // 内容が変わったカードは回答待ちに戻っている
  const other = answered([hold]);
  later(6000);
  store.updateCard({ card_id: other.id, patch: { title: 'new' } });
  assert.throws(() => store.finish(other.id, other.response), fails(409));
  assert.equal(store.getCard(other.id).status, 'open');
});

test('closing within the undo time makes the answer final first', (t) => {
  const { store, answered } = setup(t);
  const { id, response } = answered([LOCALES.en['defaults.hold']]);
  assert.equal(store.getCard(id).verdict, null, 'the agent cannot see it yet');
  store.finish(id, response);
  assert.equal(store.getCard(id).verdict.response_id, response);
  assert.throws(() => store.undo(id, response), fails(409));
  assert.equal(store.reopen(id, response).card.status, 'hold');
});

test('a card the agent closed cannot be put back, and an update still asks again', (t) => {
  const { store, answered, later } = setup(t, 'ja');
  const { id, response } = answered(['保留']);
  later(6000);
  store.updateCard({ card_id: id, close_reason: '実行せずに終了' });
  assert.equal(store.getCard(id, 'human').closed_from, 'hold');
  assert.equal(store.getCard(id, 'human').can_reopen, false);
  assert.throws(() => store.reopen(id, response), fails(409));
  assert.equal(store.getCard(id).closed_reason, '実行せずに終了');

  // 人が終わらせた後に AI が閉じ直した場合も、AI の理由を残す
  const other = answered(['保留']);
  later(6000);
  assert.equal(store.finish(other.id, other.response).card.can_reopen, true);
  assert.equal(store.getCard(other.id).closed_reason, 'ユーザーが終わらせました');
  store.updateCard({ card_id: other.id, close_reason: '対応済み' });
  assert.throws(() => store.reopen(other.id, other.response), fails(409));
  store.updateCard({ card_id: other.id, patch: { title: '新しい件名' } });
  assert.equal(store.getCard(other.id).status, 'open');
});

test('the screen can close and reopen, the agent sees it closed, and other origins are refused', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-finish-'));
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const app = await startApp({ dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, undoSeconds: 0, lang: 'en', auth: 'off' });
  t.after(async () => {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  app.store.updateProject({ project: 'game' });
  const { id } = app.store.createCard(card());
  const { response_id: response } = app.store.answer(id, { rev: 1, decision: 'other', reasons: [LOCALES.en['defaults.hold']] });
  const post = async (action, headers = { 'x-cards-client': 'web' }) => {
    const res = await fetch(`http://127.0.0.1:${app.webPort}/api/cards/${id}/${action}`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ response_id: response }),
    });
    return { status: res.status, body: await res.json() };
  };
  assert.equal((await post('finish', {})).status, 403);
  assert.equal((await post('close')).status, 404);
  const done = await post('finish');
  assert.equal(done.status, 200);
  assert.equal(done.body.card.closed_from, 'hold');
  const conn = connect({ url: `http://127.0.0.1:${app.mcpPort}`, apiKeyFile });
  assert.deepEqual(await callTool(conn, 'list_cards', { project: 'game' }), { cards: [], closed_omitted: 1 });
  const [listed] = (await callTool(conn, 'list_cards', { project: 'game', status: 'closed' })).cards;
  assert.equal(listed.status, 'closed');
  assert.equal(listed.verdict.approved, false);
  assert.equal((await post('reopen')).body.card.status, 'hold');
});
