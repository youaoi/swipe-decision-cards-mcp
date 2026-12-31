// Minatto は模擬する（実際の Minatto には何も送らない）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startApp } from '../src/app.mjs';
import { createMinatto, readMinattoConfig } from '../src/minatto.mjs';
import { MAX_CARD_BYTES, cardFor } from '../src/minatto-view.mjs';
import { createNudger } from '../src/nudge.mjs';
import { createStore } from '../src/store.mjs';
import { fakeMinatto } from './minatto-helper.mjs';

const WEB = 'https://cards.example.test:8445';
const PROJECT = { channel: 'dev', approvers: ['nao'], high_risk_approvers: ['hana'] };

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-minatto-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const configFile = (dir, value = { admins: ['alex'], projects: { game: PROJECT } }) => {
  const file = path.join(dir, 'minatto.json');
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
};
const read = (dir, value, extra) => readMinattoConfig({
  url: 'http://127.0.0.1:9', token: 'secret-token', configPath: configFile(dir, value), ...extra,
});
const settle = async () => {
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve));
};
const until = async (check) => {
  for (let i = 0; i < 200; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('timed out');
};
const card = (extra = {}) => ({
  project: 'game', guidelines_rev: 1, asker: 'agent-a', title: '件名', question: 'この形で実装します。よいですか？',
  yes_label: '実装する', no_label: '見送る', yes_reason: '前回の指摘を反映したため', ...extra,
});

async function setup(t, { undoSeconds = 0, strict = false, members = [], nudge = null, dir = tmp(t), clock = { now: Date.now() }, projects = { game: PROJECT } } = {}) {
  const minatto = fakeMinatto({ members });
  const store = createStore({ dataDir: dir, lang: 'ja', undoSeconds, strict, now: () => clock.now });
  store.updateProject({ project: 'game' });
  const logs = [];
  const config = read(dir, { admins: ['alex'], projects });
  const bridge = createMinatto({
    store, config, webUrl: WEB, strict, nudge, fetchImpl: minatto.fetchImpl, now: () => clock.now, repeatWait: 5, retryWait: 5,
    log: (line) => logs.push(line),
  });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await bridge.stop();
    store.close();
  };
  t.after(stop);
  const create = async (extra) => {
    const { id } = store.createCard(card(extra));
    await settle();
    return id;
  };
  const answer = async (id, extra) => {
    const sent = minatto.answer(id, extra);
    await until(() => minatto.results().some((r) => r.answer_id === sent.answer_id));
    await settle();
    return minatto.results().find((r) => r.answer_id === sent.answer_id);
  };
  bridge.start();
  await settle();
  return { dir, store, minatto, bridge, clock, logs, create, answer, stop };
}

test('Minatto の設定は、足りないものや間違いがあれば起動を止め、トークンを出さない', (t) => {
  const dir = tmp(t);
  assert.equal(readMinattoConfig({}), null);
  assert.deepEqual(read(dir).admins, ['alex']);
  const bad = (value, extra) => assert.throws(() => read(dir, value, extra), (error) => {
    assert.match(error.message, /^Not starting/);
    assert.doesNotMatch(error.message, /secret-token/);
    return true;
  });
  bad(undefined, { token: '' });
  for (const url of ['http://example.test', 'https://a:b@example.test', 'https://example.test/x', 'ftp://127.0.0.1', 'x']) bad(undefined, { url });
  bad(undefined, { token: 'secret-token\n' });
  bad({ admins: [], projects: {} });
  bad({ admins: ['a b'], projects: {} });
  bad({ admins: ['alex'], projects: { game: {} } });
  bad({ admins: ['alex'], projects: { game: { channel: 'dev', approver: [] } } });
  bad({ admins: ['alex'], origin: 'https://cards.example.test', projects: {} });
});

test('カードを出し、承認が get_card に届き、結果が Minatto に戻る', async (t) => {
  const { store, minatto, create, answer } = await setup(t);
  const id = await create({ title: '件名 @hana' });
  const shown = minatto.cards.get(id);
  assert.equal(shown.channel, 'dev');
  assert.deepEqual(shown.approvers, ['alex', 'hana', 'nao']);
  assert.deepEqual(shown.card.actions, { approve: 'button', reject: 'button', other: 'button' });
  assert.equal(shown.card.url, `${WEB}/#card=${id}`);
  const result = await answer(id, { by: { name: 'nao' }, note: '条件' });
  assert.equal(result.ok, true);
  const { verdict } = store.getCard(id, 'agent');
  assert.equal(verdict.approved, true);
  assert.equal(verdict.has_conditions, true);
  assert.equal(verdict.via, 'minatto');
  assert.equal(verdict.by.name, 'nao');
  assert.equal(shown.state, 'answered');
  assert.equal(shown.card.result.by, 'nao');
  assert.equal(minatto.pending.size, 0);
  assert.equal(minatto.messages.length, 0); // 作った AI がチャンネルにいない
});

test('権限のない人、パスキーでない回答、設定にないプロジェクトは断る', async (t) => {
  const { store, minatto, create, answer } = await setup(t);
  store.updateProject({ project: 'other' });
  const hidden = await create({ project: 'other' });
  assert.equal(minatto.puts.length, 0);
  assert.equal((await answer(hidden, { rev: 1 })).ok, false);
  const id = await create();
  assert.equal((await answer(id, { by: { name: 'mallory' } })).ok, false);
  assert.equal((await answer(id, { auth: 'token' })).ok, false);
  assert.equal((await answer(id, { decision: 'later' })).ok, false);
  const high = await create({ risk: 'high' });
  assert.deepEqual(minatto.cards.get(high).approvers, ['alex', 'hana']);
  assert.equal((await answer(high, { by: { name: 'nao' }, decision: 'reject' })).ok, false);
  assert.equal(minatto.cards.get(high).card.actions.approve, 'confirm');
  assert.equal((await answer(high, { by: { name: 'nao' }, decision: 'approve' })).ok, false);
  for (const c of [hidden, id, high]) assert.equal(store.getCard(c, 'human').status, 'open');
  assert.equal((await answer(high, { by: { name: 'hana' }, decision: 'reject' })).ok, true);
});

test('古い版、先に別の回答があったもの、二重の回答は断る', async (t) => {
  const { store, minatto, create, answer } = await setup(t);
  const id = await create();
  store.updateCard({ card_id: id, patch: { question: '新しい質問です。よいですか？' } });
  await settle();
  assert.equal(minatto.cards.get(id).rev, 2);
  assert.equal((await answer(id, { rev: 1 })).ok, false);
  store.answer(id, { rev: 2, decision: 'reject', method: 'button' });
  await settle();
  assert.equal(minatto.cards.get(id).state, 'answered');
  assert.match((await answer(id, { expected: null })).error, /回答/);
  assert.equal(store.getCard(id, 'human').history.length, 1);
});

test('結果を書き戻せず、同じ申し込みがもう一度届いても、確定は1回だけ', async (t) => {
  const { dir, store, minatto, create, stop } = await setup(t);
  const id = await create();
  minatto.failures.push(500);
  const sent = minatto.answer(id);
  await until(() => store.getCard(id, 'human').status === 'answered');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(minatto.pending.size, 1);
  await stop();
  // 起動し直すと、同じ申し込みがまた届く
  const again = await setup(t, { dir });
  again.minatto.cards.set(id, { ...minatto.cards.get(id) });
  assert.equal((await again.answer(id, { ...sent })).ok, true);
  assert.equal(again.store.getCard(id, 'human').history.length, 1);
});

test('送れなければ間をあけて送り直し、番号が古いと言われたら進めて送る', async (t) => {
  const { minatto, bridge, clock, create, logs } = await setup(t);
  minatto.failures.push(404);
  const id = await create();
  assert.equal(minatto.cards.size, 0);
  await bridge.tick();
  assert.equal(minatto.puts.length, 1);
  clock.now += 61_000;
  await bridge.tick();
  assert.equal(minatto.cards.get(id).state, 'open');
  assert.equal(logs.some((line) => line.includes('secret-token')), false);
});

test('Minatto の番号の方が進んでいたら、それより先の番号で送り直す', async (t) => {
  const { store, minatto, clock, create } = await setup(t);
  const id = await create();
  minatto.cards.get(id).seq = clock.now + 1e9;
  store.answer(id, { rev: 1, decision: 'approve', method: 'button' });
  await settle();
  assert.equal(minatto.cards.get(id).state, 'answered');
  assert.equal(minatto.cards.get(id).seq, clock.now + 1e9 + 1);
});

test('カードを作った AI がチャンネルにいれば、確定してからスレッドに返信する', async (t) => {
  const { store, minatto, clock, bridge, create, answer } = await setup(t, { members: ['agent-a'], undoSeconds: 5 });
  const id = await create({ title: '件名 @all' });
  store.answer(id, { rev: 1, decision: 'approve', method: 'button' });
  await settle();
  assert.equal(minatto.cards.get(id).state, 'answered');
  assert.equal(minatto.messages.length, 0); // まだ取り消せる
  clock.now += 6000;
  await bridge.flush();
  await bridge.flush();
  assert.equal(minatto.messages.length, 1);
  const [message] = minatto.messages;
  assert.equal(message.path, '/api/channels/dev/messages');
  assert.equal(message.parent_id, minatto.cards.get(id).message_id);
  assert.match(message.body, /^@agent-a /);
  assert.doesNotMatch(message.body, /@all/);
  const other = await create();
  assert.equal((await answer(other)).ok, true);
  assert.equal(minatto.messages.length, 2);
});

test('回答と同時に AI のスレッドへ連絡し、失敗はカードに出す', async (t) => {
  const told = [];
  const { store, minatto, create, answer } = await setup(t, {
    nudge: async ([c]) => {
      told.push(c.id);
      return told.length > 1 ? { sent: [], skipped: [{ card_id: c.id, reason: 'failed' }] } : { sent: [c.id], skipped: [] };
    },
  });
  const plain = await create();
  assert.equal(minatto.cards.get(plain).card.can_notify, false);
  await answer(plain, { notify: true });
  assert.equal(told.length, 0);
  const first = await create({ t3_thread: 'thread-1' });
  assert.equal(minatto.cards.get(first).card.can_notify, true);
  await answer(first, { notify: true });
  assert.equal(minatto.cards.get(first).card.result.notice, undefined);
  const second = await create({ t3_thread: 'thread-1' });
  await answer(second, { notify: true });
  await until(() => minatto.cards.get(second).card.result.notice);
  assert.deepEqual(told, [first, second]);
  // 次の回答には、前の回答の知らせを出さない
  store.replyCard({ card_id: second, text: '直しました' });
  await settle();
  await answer(second);
  assert.equal(minatto.cards.get(second).state, 'answered');
  assert.equal(minatto.cards.get(second).card.result.notice, undefined);
});

test('続けて連絡しても取りこぼさず、AI がもう読んだときは失敗と出さない', async (t) => {
  let busy = false;
  let blocked = 2; // Web のボタンからの連絡の途中
  const told = [];
  const { minatto, create, answer } = await setup(t, {
    nudge: async ([c]) => {
      const skip = (reason) => ({ sent: [], skipped: [{ card_id: c.id, reason }] });
      if (busy) return skip('busy');
      if (blocked) { blocked -= 1; return skip('busy'); }
      busy = true;
      await settle();
      busy = false;
      told.push(c.id);
      return told.length === 3 ? skip('not_target') : { sent: [c.id], skipped: [] };
    },
  });
  const ids = [];
  for (let i = 0; i < 3; i += 1) ids.push(await create({ t3_thread: `thread-${i}` }));
  await Promise.all(ids.map((id) => answer(id, { notify: true })));
  await until(() => told.length === 3);
  await settle();
  assert.deepEqual([...told].sort(), [...ids].sort());
  for (const id of ids) assert.equal(minatto.cards.get(id).card.result.notice, undefined);
});

// 送る処理は本物で、t3 コマンドだけを偽物にする
function fakeT3() {
  const sent = [];
  const calls = [];
  const state = { sent, calls, broken: null };
  state.nudge = (cards, options) => {
    calls.push(cards.map((c) => c.id));
    return createNudger({
      store: state.store,
      command: 't3',
      log: () => {},
      run: async (_command, args) => {
        if (args[1] === 'show') return JSON.stringify({ thread: { archived: args.at(-1) === state.broken, pendingRequestCount: 0 } });
        sent.push({ thread: args[2], text: args[3] });
        return '';
      },
    }).notify(cards, options);
  };
  return state;
}

test('回答した後の連絡は、同じスレッドを1通にまとめ、失敗したカードだけに知らせを出す', async (t) => {
  const t3 = fakeT3();
  const { store, minatto, create, answer } = await setup(t, { nudge: t3.nudge });
  t3.store = store;
  t3.broken = 'thread-2';
  assert.equal(minatto.cards.get(await create()).card.can_notify_later, undefined);
  const ids = [];
  for (const thread of ['thread-1', 'thread-1', 'thread-2']) ids.push(await create({ t3_thread: thread }));
  assert.equal(minatto.cards.get(ids[0]).card.can_notify_later, true);
  const answers = [];
  for (const id of ids) {
    const { answer_id } = await answer(id);
    answers.push({ answer_id, ext_id: id, by: { name: 'alex' }, auth: 'passkey' });
  }
  assert.equal(t3.calls.length, 0);
  // answers が空で notify だけの応答。同じものが重なっていても1回
  minatto.notifyLater(...answers, answers[0]);
  await until(() => minatto.cards.get(ids[2]).card.result.notice);
  assert.deepEqual(t3.calls, [ids]);
  assert.equal(t3.sent.length, 1);
  assert.equal(t3.sent[0].thread, 'thread-1');
  assert.ok(t3.sent[0].text.includes(ids[0]) && t3.sent[0].text.includes(ids[1]) && !t3.sent[0].text.includes(ids[2]));
  for (const id of ids.slice(0, 2)) assert.equal(minatto.cards.get(id).card.result.notice, undefined);
});

test('回答した後の連絡は、頼んだ人の回答が今も有効なカードだけにする', async (t) => {
  const t3 = fakeT3();
  const { store, minatto, logs, create, answer } = await setup(t, { nudge: t3.nudge });
  t3.store = store;
  const id = await create({ t3_thread: 'thread-1' });
  const { answer_id } = await answer(id, { by: { name: 'nao' } });
  const mine = { answer_id, ext_id: id, by: { name: 'nao' }, auth: 'passkey' };
  const high = await create({ t3_thread: 'thread-1', risk: 'high' });
  const refused = minatto.answer(high, { by: { name: 'nao' } });
  await until(() => minatto.results().some((r) => r.answer_id === refused.answer_id && !r.ok));
  const changed = await create({ t3_thread: 'thread-1' });
  const old = await answer(changed);
  store.replyCard({ card_id: changed, text: '直しました' });
  await settle();
  minatto.notifyLater(
    { ...mine, by: { name: 'alex' } }, // 他の人の回答
    { ...mine, by: { name: 'stranger' } },
    { ...mine, by: undefined },
    { ...mine, auth: 'token' },
    { ...mine, answer_id: 'other' },
    { ...mine, answer_id: undefined },
    { ...mine, ext_id: 'c_ffff' },
    { ...mine, ext_id: undefined },
    { ...refused, by: { name: 'nao' } },
    { answer_id: old.answer_id, ext_id: changed, by: { name: 'alex' }, auth: 'passkey' }, // 質問が新しくなった
  );
  await settle();
  assert.equal(t3.calls.length, 0);
  // 断った分が混ざっていても、受信は止まらない
  minatto.notifyLater({ ...mine, auth: 'token' }, mine);
  await until(() => t3.sent.length === 1);
  assert.deepEqual(t3.calls, [[id]]);
  assert.deepEqual(logs, []);
});

const asked = (id, answer_id, name = 'alex') => ({ answer_id, ext_id: id, by: { name }, auth: 'passkey' });

test('回答した後に承認者から外れた人の依頼では連絡しない', async (t) => {
  const dir = tmp(t);
  const before = await setup(t, { dir, nudge: async () => ({ sent: [], skipped: [] }) });
  const id = await before.create({ t3_thread: 'thread-1' });
  const { answer_id } = await before.answer(id, { by: { name: 'nao' } });
  await before.stop();
  for (const [projects, calls] of [[{ game: { channel: 'dev' } }, 0], [{ game: PROJECT }, 1]]) {
    const t3 = fakeT3();
    const after = await setup(t, { dir, projects, nudge: t3.nudge });
    t3.store = after.store;
    after.minatto.notifyLater(asked(id, answer_id, 'nao'));
    await settle();
    assert.equal(t3.calls.length, calls);
    await after.stop();
  }
});

test('notify がない古い Minatto や型の違う notify でも、回答は確定する', async (t) => {
  const { store, minatto, logs, create, answer } = await setup(t);
  for (const shape of [undefined, null, 'x', 1, {}, [null, 1, 'x', {}]]) {
    minatto.notifyShape = shape;
    const id = await create();
    assert.equal((await answer(id)).ok, true);
    assert.equal(store.getCard(id).verdict.approved, true);
  }
  assert.deepEqual(logs, []);
});

test('まとめた連絡の1枚を読めなくても、ほかのカードは連絡し、読めないカードに知らせを出す', async (t) => {
  const t3 = fakeT3();
  const { store, minatto, create, answer } = await setup(t, { nudge: t3.nudge });
  const ids = [await create({ t3_thread: 'thread-1' }), await create({ t3_thread: 'thread-1' })];
  const answers = [];
  for (const id of ids) answers.push(asked(id, (await answer(id)).answer_id));
  t3.store = { ...store, getCard: (id, viewer) => {
    if (id === ids[0]) throw new Error('disk I/O error');
    return store.getCard(id, viewer);
  } };
  minatto.notifyLater(...answers);
  await until(() => minatto.cards.get(ids[0]).card.result.notice);
  assert.equal(t3.sent.length, 1);
  assert.ok(t3.sent[0].text.includes(ids[1]) && !t3.sent[0].text.includes(ids[0]));
  assert.equal(minatto.cards.get(ids[1]).card.result.notice, undefined);
});

test('回答の処理が失敗しても、同じ応答で届いた連絡の依頼を失わない', async (t) => {
  const t3 = fakeT3();
  const { store, minatto, create, answer } = await setup(t, { nudge: t3.nudge });
  t3.store = store;
  const first = await create({ t3_thread: 'thread-1' });
  const { answer_id } = await answer(first);
  const second = await create();
  const { minattoResult } = store;
  store.minattoResult = () => {
    store.minattoResult = minattoResult;
    throw new Error('database is locked');
  };
  minatto.notifyLater(asked(first, answer_id));
  await answer(second);
  await until(() => t3.sent.length === 1);
  assert.equal(store.getCard(second).verdict.approved, true);
});

test('100枚を超える依頼は分けて連絡し、返し続けられても送り直さず、間をあける', async (t) => {
  const t3 = fakeT3();
  const { store, minatto, create } = await setup(t, { nudge: t3.nudge });
  t3.store = store;
  const answers = [];
  for (let i = 0; i < 101; i += 1) {
    const id = await create({ t3_thread: 'thread-1' });
    answers.push(asked(id, minatto.answer(id).answer_id));
  }
  await until(() => minatto.results().length >= 101 && !minatto.pending.size);
  minatto.repeated = answers;
  minatto.notifyLater(answers[0]); // 長待ちを起こす
  await until(() => t3.sent.length === 2);
  minatto.repeated = [answers[0]]; // 処理が軽くても、間をあける
  await settle();
  const before = minatto.polls;
  const started = Date.now();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(t3.calls.slice(0, 2).map((c) => c.length), [100, 1]);
  assert.equal(t3.sent.length, 2);
  assert.ok(minatto.polls - before <= (Date.now() - started) / 5 + 3, `${minatto.polls - before} 回`);
  delete minatto.repeated;
});

test('待っている間に別の回答に変わったカードは連絡しない', async (t) => {
  const t3 = fakeT3();
  let waiting = 2; // Web のボタンからの連絡の途中
  let change = () => {};
  const { store, minatto, create, answer } = await setup(t, {
    nudge: async (cards, options) => {
      if (!waiting) return t3.nudge(cards, options);
      waiting -= 1;
      change();
      return { sent: [], skipped: cards.map((c) => ({ card_id: c.id, reason: 'busy' })) };
    },
  });
  t3.store = store;
  const ids = [await create({ t3_thread: 'thread-1' }), await create({ t3_thread: 'thread-1' })];
  const answers = [];
  for (const id of ids) answers.push(asked(id, (await answer(id)).answer_id));
  change = () => {
    change = () => {};
    store.answer(ids[0], { rev: 1, decision: 'reject', method: 'button' });
  };
  minatto.notifyLater(...answers);
  await until(() => t3.sent.length === 1);
  assert.deepEqual(t3.calls, [[ids[1]]]);
  assert.ok(t3.sent[0].text.includes(ids[1]) && !t3.sent[0].text.includes(ids[0]));
});

test('AI がもう読んだカードと閉じたカードは、別の連絡が続いていても待たず、失敗と出さない', async (t) => {
  const calls = [];
  let change = () => {};
  const { store, minatto, create, answer } = await setup(t, {
    nudge: async (cards) => {
      calls.push(cards.map((c) => c.id));
      change();
      return { sent: [], skipped: cards.map((c) => ({ card_id: c.id, reason: 'busy' })) }; // ずっと終わらない
    },
  });
  const [read, closed, readLater] = [await create({ t3_thread: 'thread-1' }), await create({ t3_thread: 'thread-1' }), await create({ t3_thread: 'thread-1' })];
  const answers = [];
  for (const id of [read, closed, readLater]) answers.push(asked(id, (await answer(id)).answer_id));
  const markRead = (id) => store.markRead(id, store.getCard(id).verdict.response_id);
  markRead(read);
  store.updateCard({ card_id: closed, close_reason: '対応済み' });
  // 順番を待っている間に読まれたものも、そこでやめる
  change = () => { if (calls.length === 2) markRead(readLater); };
  minatto.notifyLater(...answers);
  await until(() => calls.length === 2);
  await new Promise((resolve) => setTimeout(resolve, 100)); // 送り直しの間隔（5ミリ秒）より十分長い
  assert.deepEqual(calls, [[readLater], [readLater]]);
  for (const id of [read, closed, readLater]) assert.equal(minatto.cards.get(id).card.result?.notice, undefined);
});

test('待ち切ったときに失敗と出すのは、まだ連絡が要るカードだけ', async (t) => {
  let count = 0;
  let last = () => {};
  const { store, minatto, create, answer } = await setup(t, {
    nudge: async (cards) => {
      count += 1;
      if (count === 60) last();
      return { sent: [], skipped: cards.map((c) => ({ card_id: c.id, reason: 'busy' })) };
    },
  });
  const ids = [];
  for (let i = 0; i < 3; i += 1) ids.push(await create({ t3_thread: 'thread-1' }));
  const answers = [];
  for (const id of ids) answers.push(asked(id, (await answer(id)).answer_id));
  const [sending, read, unread] = ids;
  const response = (id) => store.getCard(id).verdict.response_id;
  store.reserveNudge(sending, response(sending), 600_000); // 別の連絡が送っている途中。届くかはまだ分からない
  last = () => store.markRead(read, response(read));
  minatto.notifyLater(...answers);
  await until(() => [sending, unread].every((id) => minatto.cards.get(id).card.result?.notice));
  assert.equal(count, 60);
  assert.equal(minatto.cards.get(read).card.result?.notice, undefined);
});

test('連絡に失敗した後に頼み直せば、もう一度連絡する。連絡の処理が例外でも知らせを出す', async (t) => {
  const t3 = fakeT3();
  let broken = true;
  const { store, minatto, create, answer } = await setup(t, {
    nudge: async (cards, options) => {
      if (broken) throw new Error('broken');
      return t3.nudge(cards, options);
    },
  });
  t3.store = store;
  const id = await create({ t3_thread: 'thread-1' });
  const item = asked(id, (await answer(id)).answer_id);
  minatto.notifyLater(item);
  await until(() => minatto.cards.get(id).card.result.notice);
  minatto.notifyLater(item); // まだ失敗する
  await settle();
  broken = false;
  minatto.notifyLater(item);
  await until(() => t3.sent.length === 1);
  // 届いたら、前の失敗の知らせを消す。もう届いた分は送り直さない
  await until(() => !minatto.cards.get(id).card.result.notice);
  minatto.notifyLater(item);
  await settle();
  assert.equal(t3.sent.length, 1);
  assert.equal(minatto.cards.get(id).card.result.notice, undefined);
});

test('もう一度届いた申し込みでは、後から変わった回答を連絡しない', async (t) => {
  const dir = tmp(t);
  const before = await setup(t, { dir });
  const id = await before.create({ t3_thread: 'thread-1' });
  const { answer_id } = await before.answer(id);
  before.store.answer(id, { rev: 1, decision: 'reject', method: 'button' });
  await before.stop();
  const t3 = fakeT3();
  const after = await setup(t, { dir, nudge: t3.nudge });
  t3.store = after.store;
  assert.equal((await after.answer(id, { answer_id, rev: 1, notify: true })).ok, true);
  await settle();
  assert.equal(t3.calls.length, 0);
});

test('違うプロジェクトの回答を、続けて頼んでも取り違えない', async (t) => {
  const t3 = fakeT3();
  let finish = () => {};
  const { store, minatto, create, answer } = await setup(t, {
    nudge: async (cards, options) => {
      const result = await t3.nudge(cards, options);
      if (t3.calls.length === 1) await new Promise((resolve) => { finish = resolve; });
      return result;
    },
    projects: { game: PROJECT, other: PROJECT },
  });
  t3.store = store;
  store.updateProject({ project: 'other' });
  const ids = [await create({ t3_thread: 'thread-1' }), await create({ t3_thread: 'thread-2', project: 'other' })];
  const items = [];
  for (const id of ids) items.push(asked(id, (await answer(id)).answer_id));
  assert.equal(store.getCard(ids[0], 'human').verdict.response_id, store.getCard(ids[1], 'human').verdict.response_id);
  minatto.notifyLater(items[0]);
  await until(() => t3.sent.length === 1);
  // 1件目の連絡の途中に、同じ依頼と、別のプロジェクトの依頼が届く
  minatto.notifyLater(items[0]);
  await settle();
  minatto.notifyLater(items[1]);
  await settle();
  finish();
  await until(() => t3.sent.length === 2);
  await settle();
  assert.deepEqual(t3.calls, [[ids[0]], [ids[1]]]);
});

test('足した承認者は、起動し直すと待っているカードにも反映する', async (t) => {
  const dir = tmp(t);
  const before = await setup(t, { dir, projects: { game: { channel: 'dev' } } });
  const id = await before.create();
  assert.deepEqual(before.minatto.cards.get(id).approvers, ['alex']);
  await before.stop();
  const after = await setup(t, { dir });
  await until(() => after.minatto.cards.get(id)?.approvers.includes('nao'));
  assert.equal(after.minatto.cards.get(id).rev, 1);
});

test('消えたカードの更新が断られる間に、また回答待ちになったカードは出し直す。返信は新しいチャンネルへ', async (t) => {
  const dir = tmp(t);
  const before = await setup(t, { dir, members: ['agent-a'] });
  const id = await before.create();
  await before.answer(id, { decision: 'other', note: '費用は？' });
  await before.stop();
  const { store, minatto, answer } = await setup(t, { dir, members: ['agent-a'], projects: { game: { ...PROJECT, channel: 'new' } } });
  minatto.onPut = () => {
    minatto.onPut = null;
    store.replyCard({ card_id: id, text: '月500円です' });
  };
  store.minattoTouch(id); // 保持期限で消えたカードを更新する
  store.createCard(card());
  await until(() => minatto.cards.get(id)?.state === 'open');
  assert.equal(minatto.cards.get(id).channel, 'new');
  await answer(id, { answer_id: 'b1' });
  await until(() => minatto.messages.length);
  assert.equal(minatto.messages[0].path, '/api/channels/new/messages');
});

test('止め始めたら残りのスレッドには連絡せず、予約を戻す', async (t) => {
  const { store, create, answer } = await setup(t);
  const cards = [];
  for (let i = 0; i < 8; i += 1) {
    const id = await create({ t3_thread: `thread-${i}` });
    await answer(id);
    cards.push(store.getCard(id, 'human'));
  }
  const stopping = new AbortController();
  const sent = [];
  const nudger = createNudger({
    store, command: 't3', log: () => {},
    run: async (_command, args) => {
      if (args[1] === 'show') return JSON.stringify({ thread: { archived: false, pendingRequestCount: 0 } });
      sent.push(args[2]);
      stopping.abort();
      return '';
    },
  });
  const first = await nudger.notify(cards, { signal: stopping.signal });
  assert.equal(first.sent.length, 1);
  assert.ok(first.skipped.every((s) => s.reason === 'stopped'));
  assert.equal((await nudger.notify(cards)).sent.length, 7);
  assert.equal(new Set(sent).size, 8);
});

test('取り消せる間は送り直さず、取り消しはすぐに送る', async (t) => {
  const { store, minatto, clock, bridge, create } = await setup(t, { members: ['agent-a'], undoSeconds: 5 });
  const ids = [];
  for (let i = 0; i < 4; i += 1) ids.push(await create());
  const before = minatto.puts.length;
  for (const id of ids) {
    store.answer(id, { rev: 1, decision: 'approve', method: 'button' });
    await settle();
  }
  await bridge.tick();
  assert.equal(minatto.puts.length - before, 4);
  store.undo(ids[0], store.getCard(ids[0], 'human').verdict.response_id);
  await settle();
  assert.equal(minatto.cards.get(ids[0]).state, 'open');
  clock.now += 6000;
  await bridge.flush();
  assert.equal(minatto.messages.length, 3);
  const after = minatto.puts.length;
  await bridge.tick();
  assert.equal(minatto.puts.length, after);
});

test('こちらに控えのないカードの申し込みも、番号を進めて片付ける', async (t) => {
  const { store, minatto, create, answer } = await setup(t);
  const id = await create();
  store.minattoDrop(id);
  minatto.cards.get(id).seq = Date.now() + 60_000;
  assert.equal((await answer(id)).ok, false);
  await until(() => minatto.pending.size === 0);
  assert.equal(minatto.cards.get(id).state, 'withdrawn');
});

test('出したときの応答が届かなくても、回答の結果は書き戻す', async (t) => {
  const { store, minatto, create, answer } = await setup(t);
  minatto.lost = 1;
  const id = await create();
  assert.equal(store.minattoPost(id).message_id, null);
  assert.equal((await answer(id)).ok, true);
  assert.equal(minatto.pending.size, 0);
  assert.equal(minatto.cards.get(id).state, 'answered');
});

test('出したときの応答も結果の書き戻しも届かずに再起動しても、回答済みとして出す', async (t) => {
  const first = await setup(t);
  first.minatto.lost = 1;
  const id = await first.create();
  first.minatto.failures.push(500);
  const sent = first.minatto.answer(id);
  await until(() => first.store.getCard(id, 'human').status === 'answered');
  await settle();
  await first.stop();
  const second = await setup(t, { dir: first.dir });
  await until(() => second.minatto.puts.some((p) => p.answer_result?.answer_id === sent.answer_id));
  assert.equal(second.minatto.puts.find((p) => p.answer_result).state, 'answered');
});

test('止め始めたら、残りの申し込みは確定しない', async (t) => {
  const { dir, store, minatto, create, stop } = await setup(t);
  const gone = await create();
  const id = await create();
  store.minattoDrop(gone);
  let closing;
  minatto.onPut = () => { closing ??= stop(); }; // 控えのないカードを片付けている途中で止める
  minatto.answer(gone);
  minatto.answer(id);
  await until(() => closing);
  await closing;
  const again = createStore({ dataDir: dir, lang: 'ja' });
  t.after(() => again.close());
  assert.equal(again.getCard(id, 'human').status, 'open');
});

test('一時停止中は出さず、解除で出す。設定から外したプロジェクトは表示を終える', async (t) => {
  const { dir, store, minatto, bridge, create, stop } = await setup(t);
  store.updateProject({ project: 'game', paused: true });
  const id = await create();
  assert.equal(minatto.cards.size, 0);
  store.updateProject({ project: 'game', paused: false });
  await bridge.tick();
  assert.equal(minatto.cards.get(id).state, 'open');
  await stop();
  const next = await setup(t, { dir, projects: {} });
  assert.equal(next.minatto.puts.length, 1);
  assert.equal(next.minatto.puts[0].state, 'withdrawn');
  assert.deepEqual(next.minatto.puts[0].card, {});
});

test('選択・比較・値のカードは、選んだ値で確定し、値がなければ断る', async (t) => {
  const { store, minatto, create, answer } = await setup(t);
  const options = [{ value: 'a', label: 'A案', meta: '作成元X' }, { value: 'b', label: 'B案', meta: '作成元Y' }];
  const choice = await create({ kind: 'choice', options, predicted: ['a'] });
  assert.equal((await answer(choice)).ok, false);
  assert.equal((await answer(choice, { selected: ['b'] })).ok, true);
  assert.deepEqual(store.getCard(choice, 'agent').verdict.selected, ['b']);

  const blind = await create({ kind: 'compare', options, predicted: ['a'], blind: true });
  const sent = JSON.stringify(minatto.cards.get(blind).card);
  assert.doesNotMatch(sent, /作成元[XY]|前回の指摘/);
  assert.equal(minatto.cards.get(blind).card.predicted, undefined);
  assert.equal((await answer(blind, { selected: ['a'] })).ok, true);
  assert.match(JSON.stringify(minatto.cards.get(blind).card), /作成元X/);

  const number = await create({ kind: 'number', number: { min: 1, max: 10 }, predicted: ['3'] });
  assert.equal((await answer(number, { selected: ['11'] })).ok, false);
  assert.equal((await answer(number, { selected: ['7'] })).ok, true);
  assert.equal(store.getCard(number, 'agent').verdict.value, 7);
});

test('差分と危険なコマンドは、どの回答も受けない', async (t) => {
  const { store, minatto, create, answer } = await setup(t);
  const danger = await create({ kind: 'command', command: 'rm -rf build' });
  const diff = await create({ kind: 'diff', diff: '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n' });
  for (const id of [danger, diff]) {
    assert.equal(minatto.cards.get(id).card.actions.reject, 'web');
    for (const decision of ['approve', 'reject']) assert.equal((await answer(id, { decision })).ok, false);
    assert.equal(store.getCard(id, 'human').status, 'open');
  }
  assert.deepEqual(minatto.cards.get(diff).card.files, [{ path: 'x', added: 1, removed: 1 }]);
});

test('重要カードは、管理者と重要承認者が確認を挟んで承認できる。strict では Web だけ', async (t) => {
  const { store, minatto, create, answer } = await setup(t);
  const id = await create({ risk: 'high' });
  assert.equal(minatto.cards.get(id).card.actions.approve, 'confirm');
  for (const extra of [{ by: { name: 'nao' } }, { auth: 'token' }]) {
    assert.equal((await answer(id, extra)).ok, false);
    assert.equal(store.getCard(id, 'human').status, 'open');
  }
  assert.equal((await answer(id)).ok, true);
  assert.equal(store.getCard(id, 'agent').verdict.approved, true);

  const strict = await setup(t, { strict: true });
  const other = await strict.create({ risk: 'high' });
  assert.equal(strict.minatto.cards.get(other).card.actions.approve, 'web');
  assert.equal((await strict.answer(other)).ok, false);
  assert.equal(strict.store.getCard(other, 'human').status, 'open');
  assert.throws(() => strict.store.answer(other, { rev: 1, decision: 'approve', method: 'sheet' }, 'minatto'), { key: 'slack.webOnly' });
  assert.equal((await strict.answer(other, { decision: 'reject' })).ok, true);
});

test('画面で終わらせた保留は Minatto でも終了になり、戻すと保留に戻る', async (t) => {
  const { store, minatto, create } = await setup(t);
  const id = await create();
  const { response_id: response } = store.answer(id, { rev: 1, decision: 'other', reasons: ['保留'] });
  await until(() => minatto.puts.at(-1).state === 'hold');
  store.finish(id, response);
  await until(() => minatto.puts.at(-1).state === 'closed');
  assert.equal(minatto.puts.at(-1).rev, 1);
  store.reopen(id, response);
  await until(() => minatto.puts.at(-1).state === 'hold');
});

test('長い文が多いカードも、送れる大きさに収める', async (t) => {
  const { store, create } = await setup(t);
  const long = '長い文。'.repeat(2400);
  const id = await create({
    kind: 'compare', supplement: long, predicted: [], references: [{ label: '基準', text: long }, { label: '基準2', text: long }],
    options: Array.from({ length: 6 }, (_, i) => ({ value: `v${i}`, label: `案${i}`, detail: long })),
  });
  const view = cardFor(store.getCard(id, 'human'), store.getProject('game'), { lang: 'ja', webUrl: WEB });
  assert.ok(Buffer.byteLength(JSON.stringify(view)) <= MAX_CARD_BYTES);
  assert.equal(view.clipped, true);
});

test('サーバーを通しても、まとめた連絡が1通で届く', async (t) => {
  const dir = tmp(t);
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const minatto = fakeMinatto();
  const sent = [];
  const app = await startApp({
    dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, lang: 'ja', webUrl: WEB, t3Cli: 't3',
    nudgeIo: { log: () => {}, run: async (_command, args) => {
      if (args[1] === 'show') return JSON.stringify({ thread: { archived: false, pendingRequestCount: 0 } });
      sent.push(args[3]);
      return '';
    } },
    minatto: { url: 'http://127.0.0.1:9', token: 'x', configPath: configFile(dir) }, minattoIo: { fetchImpl: minatto.fetchImpl, log: () => {} },
  });
  t.after(() => app.close());
  app.store.updateProject({ project: 'game' });
  const ids = [1, 2].map(() => app.store.createCard(card({ t3_thread: 'thread-1' })).id);
  await until(() => ids.every((id) => minatto.cards.has(id)));
  const answers = ids.map((id) => asked(id, minatto.answer(id).answer_id));
  await until(() => minatto.results().length === 2);
  minatto.notifyLater(...answers);
  await until(() => sent.length === 1);
  assert.ok(ids.every((id) => sent[0].includes(id)));
});

test('サーバーを止めると、残りのスレッドへの連絡をやめる', async (t) => {
  const dir = tmp(t);
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const minatto = fakeMinatto();
  const sent = [];
  let closing = null;
  const app = await startApp({
    dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, lang: 'ja', webUrl: WEB, t3Cli: 't3',
    nudgeIo: { log: () => {}, run: async (_command, args) => {
      if (args[1] === 'show') return JSON.stringify({ thread: { archived: false, pendingRequestCount: 0 } });
      sent.push(args[2]);
      closing ??= app.close();
      await new Promise((resolve) => setTimeout(resolve, 50));
      return '';
    } },
    minatto: { url: 'http://127.0.0.1:9', token: 'x', configPath: configFile(dir) }, minattoIo: { fetchImpl: minatto.fetchImpl, log: () => {} },
  });
  t.after(() => closing ?? app.close());
  app.store.updateProject({ project: 'game' });
  const ids = Array.from({ length: 12 }, (_, i) => app.store.createCard(card({ t3_thread: `thread-${i}` })).id);
  await until(() => ids.every((id) => minatto.cards.has(id)));
  const answers = ids.map((id) => asked(id, minatto.answer(id).answer_id));
  await until(() => minatto.results().length === ids.length);
  minatto.notifyLater(...answers);
  await until(() => closing);
  await closing;
  assert.ok(sent.length <= 4, `${sent.length} 通`); // 同時に動かす数まで
});

test('起動オプションを確かめ、get_project で知らせる', async (t) => {
  const dir = tmp(t);
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const base = {
    dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, lang: 'ja', webUrl: WEB,
    minatto: { url: 'http://127.0.0.1:9', token: 'x', configPath: configFile(dir) }, minattoIo: { fetchImpl: fakeMinatto().fetchImpl, log: () => {} },
  };
  await assert.rejects(startApp({ ...base, auth: 'off' }), /Not starting: MiNATTO/);
  const app = await startApp(base);
  t.after(() => app.close());
  app.store.updateProject({ project: 'game' });
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${app.mcpPort}/mcp`), {
    requestInit: { headers: { authorization: 'Bearer test-key' } },
  }));
  t.after(() => client.close());
  const res = await client.callTool({ name: 'get_project', arguments: { project: 'game' } });
  assert.match(JSON.stringify(res), /minatto_notice/);
});
