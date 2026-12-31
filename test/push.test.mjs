import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createNotifier } from '../src/notify.mjs';
import { createPush } from '../src/push.mjs';
import { createStore } from '../src/store.mjs';

const card = (extra = {}) => ({
  project: 'game', guidelines_rev: 1, asker: 'agent-a', title: '件名です', question: 'この形で実装します。よいですか？',
  yes_label: '実装する', no_label: '見送る', yes_reason: '前回の指摘を反映したため', ...extra,
});

const SUB = (name) => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, p256dh: 'p256', auth: 'auth', credentialId: '', name, normalMode: 'digest',
});

function setup(t, { ntfy = false } = {}) {
  let clock = new Date(2026, 0, 1, 10, 10).getTime();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-push-'));
  const store = createStore({ dataDir: dir, now: () => clock, undoSeconds: 0 });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const sent = [];
  const fail = new Map();
  const push = createPush({
    store,
    now: () => clock,
    sender: async (subscription, body) => {
      const error = fail.get(subscription.endpoint);
      if (error) throw Object.assign(new Error('push failed'), error);
      sent.push({ endpoint: subscription.endpoint, ...JSON.parse(body) });
    },
  });
  const ntfy1 = [];
  const notifier = createNotifier({
    store, push, now: () => clock, log: () => {},
    ...(ntfy ? { ntfyUrl: 'http://ntfy.invalid/t', fetchImpl: async (_u, { body }) => { ntfy1.push(body); return { ok: true }; } } : {}),
  });
  const tick = async (ms) => {
    clock += ms;
    await notifier.flush();
    await new Promise((r) => setImmediate(r));
  };
  const add = (extra) => {
    const created = store.createCard(card(extra));
    notifier.schedule(created);
    return created;
  };
  store.updateProject({ project: 'game' });
  return { store, push, notifier, sent, fail, ntfy1, tick, add, at: () => clock };
}

const to = (sent, name) => sent.filter((s) => s.endpoint.endsWith(`/${name}`));

test('Web Push：通常カードは、端末ごとの受け方（個別・まとめて・受けない）に従う', async (t) => {
  const { store, sent, tick, add } = setup(t);
  for (const [name, mode] of [['each', 'each'], ['digest', 'digest'], ['off', 'off']]) {
    store.savePushSubscription({ ...SUB(name), normalMode: mode });
  }
  const normal = add();
  await tick(0);
  assert.equal(to(sent, 'each').length, 1, '個別はすぐ');
  assert.equal(to(sent, 'digest').length, 0);
  assert.equal(to(sent, 'off').length, 0);

  const [one] = to(sent, 'each');
  assert.equal(one.title, '🎲 game');
  assert.equal(one.body, '件名です', '件名だけ。質問文は載せない');
  assert.equal(one.url, `/#card=${normal.id}`);
  assert.deepEqual(one.actions.map((a) => a.action), ['approve', 'reject']);
  assert.ok(one.token);
  assert.equal(JSON.stringify(one).includes('実装します'), false);

  await tick(30 * 60_000);
  assert.equal(to(sent, 'digest').length, 1, 'まとめては、区切りの時刻に');
  assert.equal(to(sent, 'digest')[0].actions, undefined, 'まとめには操作ボタンを付けない');
  assert.equal(to(sent, 'off').length, 0);
});

test('Web Push：急ぎは受けない設定の端末にも届き、ボタンは付かない。重要・選択式にも付かない', async (t) => {
  const { store, sent, tick, add } = setup(t);
  store.savePushSubscription({ ...SUB('a'), normalMode: 'each' });
  store.savePushSubscription({ ...SUB('b'), normalMode: 'off' });
  add({ urgency: 'urgent' });
  await tick(0);
  assert.equal(to(sent, 'a').length, 1);
  assert.equal(to(sent, 'b').length, 1);
  assert.equal(to(sent, 'a')[0].actions, undefined);

  add({ risk: 'high', title: '重要' });
  add({
    title: '選択', kind: 'choice', multi: false, predicted: ['x'], yes_label: '決める', no_label: undefined,
    options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }],
  });
  await tick(0);
  const later = to(sent, 'a').slice(1);
  assert.equal(later.length, 2);
  assert.ok(later.every((p) => p.actions === undefined && p.token === undefined));
});

test('Web Push：ntfy とは独立している（片方だけ・両方）', async (t) => {
  const { store, sent, ntfy1, tick, add } = setup(t, { ntfy: true });
  add();
  await tick(31 * 60_000);
  assert.equal(ntfy1.length, 1, '購読がなくても ntfy は送る');
  assert.equal(sent.length, 0);

  store.savePushSubscription({ ...SUB('a'), normalMode: 'each' });
  add({ title: '2枚目' });
  await tick(0);
  assert.equal(sent.length, 1, '個別の Push はすぐ');
  assert.equal(ntfy1.length, 1, 'ntfy はまとめの時刻まで待つ');
  await tick(31 * 60_000);
  assert.equal(ntfy1.length, 2);
  assert.equal(sent.length, 1);
});

test('Web Push：回答済みと一時停止は送らず、通知しない時間帯は通常だけ待つ', async (t) => {
  const { store, sent, tick, add } = setup(t);
  store.savePushSubscription({ ...SUB('a'), normalMode: 'each' });
  store.updateProject({ project: 'stop', paused: true });
  add({ project: 'stop', urgency: 'urgent' });
  await tick(0);
  assert.equal(sent.length, 0, '一時停止中は送らない');

  // まとめて受ける端末では、送る時刻の前に回答済みになったカードは知らせない
  store.savePushSubscription({ ...SUB('d'), normalMode: 'digest' });
  store.setPushMode(store.listPushSubscriptions().find((s) => s.name === 'd').id, 'digest');
  const answered = add({ title: '回答済み' });
  store.answer(answered.id, { rev: 1, decision: 'approve' });
  await tick(31 * 60_000);
  assert.equal(to(sent, 'd').length, 0);
  sent.length = 0;
  store.deletePushSubscription(store.listPushSubscriptions().find((s) => s.name === 'd').id);

  store.updateSettings({ quiet_start: '10:00', quiet_end: '11:00' });
  add({ title: '時間帯の中' });
  add({ title: '急ぎ', urgency: 'urgent' });
  await tick(0);
  assert.deepEqual(sent.map((s) => s.body), ['急ぎ']);
  await tick(60 * 60_000);
  assert.deepEqual(sent.map((s) => s.body), ['急ぎ', '時間帯の中']);
});

test('Web Push：購読が無効（410）なら削除し、他のエラーは再送する', async (t) => {
  const { store, sent, fail, tick, add } = setup(t);
  store.savePushSubscription({ ...SUB('gone'), normalMode: 'each' });
  store.savePushSubscription({ ...SUB('flaky'), normalMode: 'each' });
  fail.set(SUB('gone').endpoint, { statusCode: 410 });
  fail.set(SUB('flaky').endpoint, { statusCode: 500 });
  add();
  await tick(0);
  assert.deepEqual(store.listPushSubscriptions().map((s) => s.name), ['flaky']);
  fail.clear();
  await tick(2 * 60_000);
  assert.equal(to(sent, 'flaky').length, 1, '1分後に再送');
});

test('通知の操作トークン：署名・期限・形式を確かめる', async (t) => {
  const { push, tick } = setup(t);
  const token = push.actionToken('c_abc123', 3, 'sub1');
  assert.deepEqual(push.verifyAction(token), { cardId: 'c_abc123', rev: 3, subscriptionId: 'sub1' });
  assert.equal(push.verifyAction(`${token}x`), null);
  assert.equal(push.verifyAction(token.replace('c_abc123', 'c_abc124')), null);
  assert.equal(push.verifyAction(token.replace('.3.', '.4.')), null);
  assert.equal(push.verifyAction(token.replace('sub1', 'sub2')), null, '購読を差し替えられない');
  assert.equal(push.verifyAction('c_abc123.3.9999999999999.sub1.bad'), null);
  assert.equal(push.verifyAction(''), null);
  assert.equal(push.verifyAction(undefined), null);
  await tick(24 * 3600_000);
  assert.deepEqual(push.verifyAction(token), { cardId: 'c_abc123', rev: 3, subscriptionId: 'sub1' }, '24時間ちょうどはまだ有効');
  await tick(1);
  assert.equal(push.verifyAction(token), null, '24時間を過ぎると無効');
});

test('Web Push：通知しない時間帯を外したら、待っていた個別のカードはすぐ届く', async (t) => {
  const { store, notifier, sent, tick, add } = setup(t);
  store.savePushSubscription({ ...SUB('a'), normalMode: 'each' });
  store.updateSettings({ quiet_start: '10:00', quiet_end: '11:00' });
  add({ title: '時間帯の中' });
  await tick(0);
  assert.equal(sent.length, 0);

  // プロジェクトのまとめ間隔を変えても、個別の分は動かさない
  notifier.reschedule('game');
  await new Promise((r) => setImmediate(r));
  assert.equal(sent.length, 0);

  store.updateSettings({ quiet_start: '', quiet_end: '' });
  notifier.reschedule();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent.map((s) => s.body), ['時間帯の中']);
});

test('Web Push：まとめ通知の本文は 4KB 未満に収める', async (t) => {
  const { store, sent, tick, add } = setup(t);
  store.savePushSubscription({ ...SUB('d'), normalMode: 'digest' });
  for (let i = 1; i <= 60; i += 1) {
    add({ title: `日本語の長い件名テスト確認用のカード${String(i).padStart(2, '0')}番目です` });
  }
  await tick(30 * 60_000);
  assert.equal(sent.length, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(sent[0]), 'utf8') < 3500);
  assert.match(sent[0].body, /… \(\+\d+\)$/);
});

test('Web Push：受け方を個別に変えたら、待っていた分をすぐ送る。同じ版は重ねて入れない', async (t) => {
  const { store, notifier, sent, tick, add } = setup(t);
  const sub = store.savePushSubscription({ ...SUB('a'), normalMode: 'digest' });
  const created = add();
  notifier.schedule(created); // 同じカード・同じ版
  assert.equal(store.pendingNotifications().length, 1, '重ならない');
  await tick(0);
  assert.equal(sent.length, 0, 'まとめて受ける間は待つ');
  store.setPushMode(sub.id, 'each');
  notifier.pushModeChanged(sub.id);
  await new Promise((r) => setImmediate(r));
  assert.equal(sent.length, 1);
  assert.ok(sent[0].actions, '個別に受けるなら、ボタンがつく');
});

test('Web Push：送信の途中で想定外のエラーが起きても、flush は例外を投げない', async (t) => {
  const { store, notifier } = setup(t);
  store.savePushSubscription({ ...SUB('a'), normalMode: 'each' });
  store.db.exec('ALTER TABLE outbox RENAME TO outbox_gone');
  await assert.doesNotReject(notifier.flush());
});

test('購読の保存：不正な受け方は拒否し、削除すると待ち行列も消える', (t) => {
  const { store, add } = setup(t);
  assert.throws(() => store.savePushSubscription({ ...SUB('x'), normalMode: 'sometimes' }), { key: 'error.pushMode' });
  const sub = store.savePushSubscription({ ...SUB('x'), normalMode: 'digest' });
  assert.equal(store.savePushSubscription({ ...SUB('x'), normalMode: 'each' }).id, sub.id, '同じ端末は上書き');
  assert.equal(store.listPushSubscriptions().length, 1);
  assert.throws(() => store.setPushMode(sub.id, 'x'), { key: 'error.pushMode' });
  assert.throws(() => store.setPushMode('none', 'each'), { key: 'error.pushNotFound' });
  store.setPushMode(sub.id, 'digest');
  add();
  assert.equal(store.pendingNotifications().length, 1);
  store.deletePushSubscription(sub.id);
  assert.equal(store.pendingNotifications().length, 0);
  assert.equal(store.listPushSubscriptions().length, 0);
});

test('購読は、端末（パスキー）ごとに消せる', (t) => {
  const { store } = setup(t);
  store.savePushSubscription({ ...SUB('a'), credentialId: 'cred-1' });
  store.savePushSubscription({ ...SUB('b'), credentialId: 'cred-2' });
  store.deletePushSubscriptions('cred-1');
  assert.deepEqual(store.listPushSubscriptions().map((s) => s.name), ['b']);
  store.deletePushSubscriptions();
  assert.equal(store.listPushSubscriptions().length, 0);
});

test('0.10.0 より前のデータにも、待ち行列の送り先の列を足す', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-old-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const old = new DatabaseSync(path.join(dir, 'system.sqlite'));
  old.exec(`CREATE TABLE outbox(id INTEGER PRIMARY KEY, card_id TEXT NOT NULL, rev INTEGER NOT NULL,
    due_at INTEGER NOT NULL, sent_at INTEGER, error TEXT, attempts INTEGER NOT NULL DEFAULT 0);
    INSERT INTO outbox(card_id, rev, due_at) VALUES('c_1', 1, 1);`);
  old.close();
  const store = createStore({ dataDir: dir });
  assert.equal(store.pendingNotifications()[0].channel, 'ntfy', '既存の分は ntfy の送り先になる');
  store.close();
});

test('送信から30日を過ぎた通知とお知らせの履歴を掃除し、未送信と直近は残す', async (t) => {
  const { store, tick } = setup(t);
  store.enqueue('c_old', 1, 0);
  store.markNotified(store.pendingNotifications()[0].id);
  store.addNotice('auth.reset');
  store.markNotice(store.dueNotices()[0].id);

  await tick(31 * 24 * 3600_000);
  store.enqueue('c_new', 1, 0);
  store.markNotified(store.pendingNotifications()[0].id);
  store.enqueue('c_pending', 1, 0);
  store.addNotice('auth.code');
  store.markNotice(store.dueNotices()[0].id);
  store.addNotice('auth.codeFailed');

  store.sweepHistory();
  assert.deepEqual(store.db.prepare('SELECT card_id FROM outbox ORDER BY id').all().map((r) => r.card_id), ['c_new', 'c_pending']);
  assert.deepEqual(store.db.prepare('SELECT kind FROM notices ORDER BY id').all().map((r) => r.kind), ['auth.code', 'auth.codeFailed']);
});

test('検索用のインデックスを作る（system・プロジェクト DB）', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-idx-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createStore({ dataDir: dir });
  store.updateProject({ project: 'game' });
  store.createCard(card());
  const sysIdx = store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name);
  assert.ok(sysIdx.includes('outbox_pending') && sysIdx.includes('notices_pending'));
  store.close();
  const proj = new DatabaseSync(path.join(dir, 'projects', 'game.sqlite'));
  const projIdx = proj.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name);
  proj.close();
  for (const name of ['responses_card', 'messages_card', 'attachments_card']) assert.ok(projIdx.includes(name), name);
});

test('まとめ通知の間隔：全体の設定は、合わせているプロジェクトだけに効く', (t) => {
  const clock = new Date(2026, 0, 1, 10, 10).getTime();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-interval-'));
  const store = createStore({ dataDir: dir, lang: 'ja', now: () => clock });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const notifier = createNotifier({ store, ntfyUrl: 'http://ntfy.invalid/t', now: () => clock });
  const at = (h, m) => new Date(2026, 0, 1, h, m).getTime();
  const digest = (slug) => {
    const p = store.getProject(slug);
    return [p.digest_inherit, p.digest_minutes, p.digest_offset];
  };
  const change = (settings) => {
    store.updateSettings(settings);
    notifier.reschedule(undefined, { digest: true });
    return store.pendingNotifications().map((n) => n.due_at);
  };
  const create = (project) => notifier.schedule(store.createCard(card({ project })));
  store.updateProject({ project: 'game' });
  store.updateProject({ project: 'site', digest_offset: 20 });
  assert.deepEqual([digest('game'), digest('site')], [[true, 30, 0], [false, 30, 20]]);
  create('game');
  create('site');
  assert.deepEqual(change({ digest_minutes: 120, digest_offset: 15 }), [at(10, 15), at(10, 20)]);
  assert.deepEqual(change({ digest_offset: 0 }), [at(12, 0), at(10, 20)], '長くすると後ろへ動く');
  assert.deepEqual(change({ digest_minutes: 15 }), [at(10, 15), at(10, 20)]);
  assert.deepEqual(store.listProjects().map((p) => p.digest_minutes), [15, 30]);

  assert.deepEqual([store.updateProject({ project: 'site', digest_minutes: 0 }), digest('site')][1], [true, 15, 0]);
  store.updateProject({ project: 'site', name: '別の項目' });
  assert.deepEqual(digest('site'), [true, 15, 0], 'ほかの項目を変えても、全体に合わせたまま');
  store.updateProject({ project: 'site', digest_minutes: 15 });
  assert.equal(digest('site')[0], false, '全体と同じ値でも、選んだら個別の設定');
  for (const bad of [{ digest_minutes: 0 }, { digest_minutes: 1441 }, { digest_minutes: '30' }, { digest_offset: 60 }]) {
    assert.throws(() => store.updateSettings(bad), { key: 'error.integer' });
  }
  assert.throws(() => store.updateProject({ project: 'site', digest_minutes: 4 }), { key: 'error.integer' });
});

test('まとめ通知の間隔：古いデータは、既定のままなら全体に合わせ、変えてあればその値を引き継ぐ', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-interval-old-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createStore({ dataDir: dir, lang: 'en' });
  store.updateProject({ project: 'plain' });
  store.updateProject({ project: 'hourly', digest_minutes: 60 });
  store.updateProject({ project: 'shifted', digest_offset: 10 });
  store.close();
  const db = new DatabaseSync(path.join(dir, 'system.sqlite'));
  db.exec("ALTER TABLE projects DROP COLUMN digest_inherit; DELETE FROM settings WHERE key LIKE 'digest%'");
  db.close();
  createStore({ dataDir: dir, readOnly: true }).close();
  const moved = createStore({ dataDir: dir, lang: 'en' });
  t.after(() => moved.close());
  assert.deepEqual(moved.listProjects().map((p) => [p.slug, p.digest_inherit, p.digest_minutes, p.digest_offset]),
    [['plain', true, 30, 0], ['hourly', false, 60, 0], ['shifted', false, 30, 10]]);
});
