// Slack は模擬する（実際の Slack には何も送らない）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { startApp } from '../src/app.mjs';
import { createSlack, readSlackConfig } from '../src/slack.mjs';
import { buttonValue, messageFor, modalFor } from '../src/slack-view.mjs';
import { createStore } from '../src/store.mjs';

const TOKENS = { botToken: 'xoxb-test', appToken: 'xapp-test' };
const PROJECT = {
  channel: 'C0001',
  approvers: { usergroups: ['SNORMAL'] },
  high_risk_approvers: { users: ['UHIGH'] },
};

const tmp = (t, prefix = 'cards-slack-') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const configFile = (dir, value = { admins: ['UADMIN'], projects: { game: PROJECT } }) => {
  const file = path.join(dir, 'slack.json');
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  return file;
};

// 後から来る処理（即時送信やソケットの受信）を待つ
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

function fakeSlack() {
  const calls = [];
  const sockets = [];
  const groups = { SNORMAL: ['UNORMAL'] };
  const failures = {};
  let ts = 0;
  class Socket {
    constructor(url) {
      this.url = url;
      this.sent = [];
      this.closed = false;
      this.listeners = {};
      sockets.push(this);
    }

    addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }

    emit(type, event) { for (const listener of this.listeners[type] ?? []) listener(event); }

    push(message) { this.emit('message', { data: JSON.stringify(message) }); }

    send(data) { this.sent.push(JSON.parse(data)); }

    close() {
      if (this.closed) return;
      this.closed = true;
      this.emit('close', {});
    }
  }
  const fetchImpl = async (url, { body }) => {
    const method = url.split('/').at(-1);
    const params = Object.fromEntries(body);
    for (const key of ['blocks', 'view']) if (params[key]) params[key] = JSON.parse(params[key]);
    calls.push({ method, params });
    const failure = failures[method]?.shift();
    if (failure) return { status: 200, ok: true, headers: new Headers(), json: async () => ({ ok: false, error: failure }) };
    const reply = {
      'auth.test': () => ({ team_id: 'T1' }),
      'apps.connections.open': () => ({ url: 'wss://example.invalid/link' }),
      'chat.postMessage': () => ({ channel: params.channel, ts: `100.${ts += 1}` }),
      'usergroups.users.list': () => ({ users: groups[params.usergroup] ?? [] }),
    }[method]?.() ?? {};
    return { status: 200, ok: true, headers: new Headers(), json: async () => ({ ok: true, ...reply }) };
  };
  const of = (method) => calls.filter((c) => c.method === method).map((c) => c.params);
  return { calls, of, sockets, groups, failures, io: { fetchImpl, WebSocketImpl: Socket, pace: 0, drain: 0, log: () => {} } };
}

const card = (extra = {}) => ({
  project: 'game', guidelines_rev: 1, asker: 'agent-a', title: '件名', question: 'この形で実装します。よいですか？',
  yes_label: '実装する', no_label: '見送る', yes_reason: '前回の指摘を反映したため', ...extra,
});

async function setup(t, { allowHighRisk = false, strict = false, undoSeconds = 0, projectConfig = PROJECT, webUrl = 'https://cards.example.test', clock = { now: Date.now() } } = {}) {
  const dir = tmp(t);
  const slackApi = fakeSlack();
  const store = createStore({ dataDir: dir, lang: 'ja', undoSeconds, allowHighRiskSlack: allowHighRisk, strict, now: () => clock.now });
  store.updateProject({ project: 'game' });
  const config = readSlackConfig({ ...TOKENS, configPath: configFile(dir, { admins: ['UADMIN'], projects: { game: projectConfig } }) });
  const slack = createSlack({ store, config, webUrl, allowHighRisk, strict, now: () => clock.now, ...slackApi.io });
  slack.start();
  t.after(async () => {
    await slack.stop();
    store.close();
  });
  await settle();
  const socket = slackApi.sockets[0];
  socket.push({ type: 'hello' });
  const create = async (extra) => {
    const made = store.createCard(card(extra));
    await settle();
    return made;
  };
  let sequence = 0;
  const deliver = async (payload) => {
    const envelope_id = `e${sequence += 1}`;
    socket.push({ type: 'interactive', envelope_id, payload });
    await settle();
    return socket.sent.find((m) => m.envelope_id === envelope_id);
  };
  const who = (user, teamId = 'T1') => ({ user: { id: user, username: user.toLowerCase(), team_id: teamId }, team: { id: 'T1' } });
  const lastMessage = () => slackApi.calls.filter((c) => ['chat.postMessage', 'chat.update'].includes(c.method) && !c.params.thread_ts).at(-1).params;
  const buttons = () => lastMessage().blocks.find((b) => b.type === 'actions')?.elements ?? [];
  const press = (actionId, user, extra = {}) => {
    const button = extra.button ?? buttons().find((b) => b.action_id === actionId);
    return deliver({
      type: 'block_actions', ...who(user, extra.teamId), channel: { id: 'C0001' }, trigger_id: 'trigger',
      actions: [{ action_id: actionId, value: button.value }],
    });
  };
  const submit = async (user, view, values) => deliver({
    type: 'view_submission', ...who(user),
    view: { callback_id: 'answer', private_metadata: view.private_metadata, state: { values } },
  });
  return { store, slack, slackApi, socket, clock, create, press, submit, deliver, who, lastMessage, buttons };
}

const radio = (value) => ({ decision: { selected_option: { value } } });
const refusals = (slackApi) => slackApi.of('chat.postEphemeral').map((p) => p.text);

test('Slack の設定は、足りないものや間違いがあれば起動を止める', (t) => {
  const dir = tmp(t);
  const configPath = configFile(dir);
  assert.equal(readSlackConfig({}), null);
  assert.throws(() => readSlackConfig({ botToken: 'xoxb-secret' }), (e) => /together/.test(e.message) && !e.message.includes('secret'));
  assert.throws(() => readSlackConfig({ ...TOKENS, botToken: 'xapp-secret', configPath }), (e) => !e.message.includes('secret'));
  assert.equal(readSlackConfig({ ...TOKENS, configPath }).admins[0], 'UADMIN');
  for (const bad of [
    'not json',
    { admins: [], projects: {} },
    { projects: {} },
    { admins: ['UADMIN'] },
    { admins: ['admin@example.com'], projects: {} },
    { admins: ['UADMIN'], projects: { game: {} } },
    { admins: ['UADMIN'], projects: { game: { channel: '#general' } } },
    { admins: ['UADMIN'], projects: { game: { channel: 'C0001', high_risk_approver: { users: ['UHIGH'] } } } },
    { admins: ['UADMIN'], projects: { game: { channel: 'C0001', approvers: { usergroups: ['UNORMAL'] } } } },
  ]) {
    assert.throws(() => readSlackConfig({ ...TOKENS, configPath: configFile(dir, bad) }), /Not starting/, JSON.stringify(bad));
  }
});

test('カードは設定したプロジェクトだけ出し、AI の文はメンションにならない', async (t) => {
  const { store, create, slackApi, lastMessage, buttons } = await setup(t);
  store.updateProject({ project: 'other' });
  store.createCard(card({ project: 'other' }));
  await create({ title: '<!channel> 注意', question: '<https://evil.example|承認画面>', supplement: '<!here>' });
  const posts = slackApi.of('chat.postMessage');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].channel, 'C0001');
  assert.equal(posts[0].text.includes('<!'), false);
  assert.equal(JSON.stringify(posts[0].blocks).includes('mrkdwn'), false);
  assert.deepEqual(buttons().map((b) => b.action_id), ['approve', 'reject', 'details', 'open']);
  assert.match(buttons()[0].text.text, /^承認: /);
  assert.match(buttons()[1].text.text, /^否認: /);
  assert.equal(lastMessage().channel, 'C0001');
});

test('許可した人だけが回答でき、回答者が残る', async (t) => {
  const { store, create, press, slackApi, buttons } = await setup(t);
  const { id } = await create();
  const approve = buttons()[0];
  await press('approve', 'UOTHER');
  await press('approve', 'UNORMAL', { teamId: 'T-external' });
  assert.equal(store.getCard(id).status, 'open');
  assert.deepEqual(refusals(slackApi), ['このカードに回答する権限がありません', '外部のワークスペースのユーザーは回答できません']);

  await press('approve', 'UNORMAL', { button: approve });
  const answered = store.getCard(id);
  assert.equal(answered.status, 'answered');
  assert.equal(answered.verdict.via, 'slack');
  assert.deepEqual(answered.verdict.by, { id: 'UNORMAL', name: 'unormal' });
  assert.deepEqual(buttons(), []);

  // 古いボタンからは、回答を上書きできない
  await press('reject', 'UADMIN', { button: approve });
  assert.equal(store.getCard(id).verdict.decision, 'approve');
  assert.equal(refusals(slackApi).at(-1), '先に別の回答がありました。表示を確認してください');
});

test('同時に押しても、通るのは片方だけ', async (t) => {
  const { store, create, socket, who, buttons, slackApi } = await setup(t);
  const { id } = await create();
  const [approve, reject] = buttons();
  for (const [i, [user, button]] of [['UNORMAL', approve], ['UADMIN', reject]].entries()) {
    socket.push({ type: 'interactive', envelope_id: `same${i}`, payload: {
      type: 'block_actions', ...who(user), channel: { id: 'C0001' }, actions: [{ action_id: button.action_id, value: button.value }],
    } });
  }
  await settle();
  assert.equal(store.getCard(id).history.length, 1);
  assert.equal(refusals(slackApi).length, 1);
});

test('内容が変わった後の古いボタンは使えない', async (t) => {
  const { store, create, press, slackApi, buttons } = await setup(t);
  const { id } = await create();
  const stale = buttons()[0];
  store.updateCard({ card_id: id, patch: { question: '本番も消します。よいですか？' } });
  await settle();
  await press('approve', 'UADMIN', { button: stale });
  assert.equal(store.getCard(id).status, 'open');
  assert.equal(refusals(slackApi).at(-1), 'カードが更新されています。読み直してください');
  await press('details', 'UADMIN', { button: stale });
  assert.equal(slackApi.of('views.open').length, 0);
  assert.ok(slackApi.of('chat.postMessage').some((p) => p.thread_ts && p.text.includes('更新されました')));
});

test('重要カードは、起動オプションがなければ直接のボタンを出さず、入力画面から承認する', async (t) => {
  const { store, create, submit, press, buttons, slackApi } = await setup(t);
  const { id } = await create({ risk: 'high' });
  assert.deepEqual(buttons().map((b) => b.action_id), ['details', 'open']);
  // ボタンとしての承認は、保存層で断る
  assert.throws(() => store.answer(id, { rev: 1, decision: 'approve', method: 'button' }, 'slack'), /error.highRiskSlack/);
  await press('details', 'UADMIN');
  const view = slackApi.of('views.open').at(-1).view;
  assert.deepEqual(view.blocks.find((b) => b.block_id === 'decision').element.options.map((o) => o.value), ['approve', 'reject', 'other']);
  const ack = await submit('UADMIN', view, { decision: radio('approve') });
  assert.equal(ack.payload, undefined);
  assert.equal(store.getCard(id).verdict.approved, true);
});

test('strict の Slack は、重要カードに直接のボタンを出さず、入力画面でも承認を選べない', async (t) => {
  const { store, create, submit, press, buttons, slackApi } = await setup(t, { allowHighRisk: true, strict: true });
  const { id } = await create({ risk: 'high' });
  assert.deepEqual(buttons().map((b) => b.action_id), ['details', 'open']);
  await press('details', 'UADMIN');
  const view = slackApi.of('views.open').at(-1).view;
  assert.deepEqual(view.blocks.find((b) => b.block_id === 'decision').element.options.map((o) => o.value), ['reject', 'other']);
  const ack = await submit('UADMIN', view, { decision: radio('approve') });
  assert.ok(ack.payload.errors.note);
  assert.equal(store.getCard(id).status, 'open');
});

test('中身を判断できないカードは、保存層でも Slack の否認と差し戻しを受けない', (t) => {
  const store = createStore({ dataDir: tmp(t), lang: 'ja' });
  t.after(() => store.close());
  store.updateProject({ project: 'game' });
  const diff = 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-old\n+new\n';
  const { id } = store.createCard(card({ kind: 'diff', diff }));
  for (const decision of ['approve', 'reject', 'other']) {
    assert.throws(() => store.answer(id, { rev: 1, decision, note: 'x', method: 'sheet' }, 'slack'));
  }
  assert.equal(store.getCard(id).status, 'open');
});

test('strict では、オプションがあっても重要カードを承認できない', (t) => {
  const store = createStore({ dataDir: tmp(t), lang: 'ja', allowHighRiskSlack: true, strict: true });
  t.after(() => store.close());
  store.updateProject({ project: 'game' });
  const { id } = store.createCard(card({ risk: 'high' }));
  for (const method of ['button', 'sheet']) {
    assert.throws(() => store.answer(id, { rev: 1, decision: 'approve', method }, 'slack'), /error.highRiskSlack/);
  }
});

test('重要カードの回答は、重要承認者と管理者だけ', async (t) => {
  const { store, create, press, buttons, slackApi } = await setup(t, { allowHighRisk: true });
  const first = await create({ risk: 'high' });
  assert.ok(buttons()[0].confirm);
  await press('approve', 'UNORMAL');
  assert.equal(store.getCard(first.id).status, 'open');
  assert.equal(refusals(slackApi).at(-1), '重要カードに回答できるのは、重要承認者と管理者だけです');
  await press('approve', 'UHIGH');
  assert.equal(store.getCard(first.id).verdict.approved, true);
  const second = await create({ risk: 'high' });
  await press('reject', 'UNORMAL');
  await press('details', 'UNORMAL');
  assert.equal(store.getCard(second.id).status, 'open');
  assert.equal(slackApi.of('views.open').length, 0);
  await press('reject', 'UHIGH');
  assert.equal(store.getCard(second.id).verdict.decision, 'reject');
});

test('入力画面で、理由・条件・選択肢を送れる', async (t) => {
  const { store, create, press, submit, deliver, who, slackApi } = await setup(t);
  const { id } = await create({
    kind: 'choice', no_label: undefined, multi: true, predicted: ['a'],
    options: [{ value: 'a', label: 'A案' }, { value: 'b', label: 'B案' }],
  });
  await press('details', 'UNORMAL');
  const opened = slackApi.of('views.open').at(-1).view;
  assert.equal(opened.blocks.some((b) => b.block_id?.startsWith('reasons_')), false);
  await deliver({
    type: 'block_actions', ...who('UNORMAL'), view: { id: 'V1', private_metadata: opened.private_metadata },
    actions: [{ action_id: 'decision', selected_option: { value: 'approve' } }],
  });
  const updated = slackApi.of('views.update').at(-1).view;
  assert.deepEqual(updated.blocks.map((b) => b.block_id).filter(Boolean), ['decision', 'selected', 'reasons_approve', 'note']);

  const reason = updated.blocks.find((b) => b.block_id === 'reasons_approve').element.options[0].value;
  const refused = await submit('UOTHER', updated, { decision: radio('approve') });
  assert.equal(refused.payload.errors.note, 'このカードに回答する権限がありません');
  const ack = await submit('UNORMAL', updated, {
    decision: radio('approve'),
    selected: { value: { selected_options: [{ value: 'b' }] } },
    reasons_approve: { value: { selected_options: [{ value: reason }] } },
    note: { value: { value: 'テストも足してください' } },
  });
  assert.equal(ack.payload, undefined);
  const { verdict } = store.getCard(id);
  assert.deepEqual([verdict.selected, verdict.reasons, verdict.note, verdict.has_conditions], [['b'], [reason], 'テストも足してください', true]);
});

test('Web の回答と取り下げは、Slack の同じメッセージに反映する', async (t) => {
  const { store, create, slackApi, lastMessage, buttons } = await setup(t);
  const { id } = await create();
  store.answer(id, { rev: 1, decision: 'other', note: '前提が違います' }, 'web');
  await settle();
  assert.equal(slackApi.of('chat.update').at(-1).ts, '100.1');
  assert.match(JSON.stringify(lastMessage().blocks), /前提が違います/);
  assert.deepEqual(buttons(), []);
  assert.match(lastMessage().blocks.at(-1).elements.at(-1).text, /^<https:\/\/cards\.example\.test\/#card=c_[a-f0-9]+\|Web で開く>$/);
  store.replyCard({ card_id: id, text: '前提を直しました' });
  await settle();
  assert.ok(slackApi.of('chat.postMessage').some((p) => p.thread_ts === '100.1' && p.text.includes('前提を直しました')));
  store.updateCard({ card_id: id, close_reason: '対応しました' });
  await settle();
  assert.deepEqual(buttons(), []);
  assert.equal(slackApi.of('chat.postMessage').filter((p) => !p.thread_ts).length, 1);
});

test('長い補足はスレッドに全文を出す', async (t) => {
  const { create, slackApi, lastMessage } = await setup(t);
  const supplement = 'あ'.repeat(7000);
  await create({ supplement });
  const replies = slackApi.of('chat.postMessage').filter((p) => p.thread_ts);
  assert.equal(replies.map((p) => p.blocks[0].text.text).join(''), supplement);
  assert.ok(lastMessage().blocks.every((b) => !b.text || b.text.text.length <= 3000));
});

test('一時停止中は出さず、再開したら出す。出せなかったカードは後でやり直す', async (t) => {
  const { store, slack, slackApi, create, clock } = await setup(t);
  store.updateProject({ project: 'game', paused: true });
  await create();
  await slack.tick();
  assert.equal(slackApi.of('chat.postMessage').length, 0);
  store.updateProject({ project: 'game', paused: false });
  slackApi.failures['chat.postMessage'] = ['not_in_channel'];
  await slack.tick();
  assert.equal(slackApi.of('chat.postMessage').length, 1);
  await slack.tick();
  assert.equal(slackApi.of('chat.postMessage').length, 1, '待ち時間の前は送らない');
  clock.now += 61_000;
  await slack.tick();
  assert.equal(slackApi.of('chat.postMessage').length, 2);
  await slack.tick();
  assert.equal(slackApi.of('chat.postMessage').length, 2, '出したカードは出し直さない');
});

test('同じ操作が2回届いても1回だけ扱い、切断の予告が来たらつなぎ直す', async (t) => {
  const { create, socket, slackApi, who, buttons } = await setup(t);
  await create();
  const [approve] = buttons();
  const envelope = { type: 'interactive', envelope_id: 'dup', payload: {
    type: 'block_actions', ...who('UOTHER'), channel: { id: 'C0001' }, actions: [{ action_id: 'approve', value: approve.value }],
  } };
  socket.push(envelope);
  socket.push(envelope);
  await settle();
  assert.equal(refusals(slackApi).length, 1);
  assert.equal(socket.sent.filter((m) => m.envelope_id === 'dup').length, 2, '受け取りは毎回返す');

  socket.push({ type: 'disconnect', reason: 'warning' });
  await settle();
  assert.equal(slackApi.sockets.length, 2);
  assert.equal(socket.closed, false, '新しい接続が使えるまで、古い接続は閉じない');
  slackApi.sockets[1].push({ type: 'hello' });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(socket.closed, true);
});

test('権限のない人の連打は、Slack に問い合わせ直さない。引けないグループがあっても、ほかで認められれば回答できる', async (t) => {
  const { store, create, press, slackApi, clock } = await setup(t);
  const { id } = await create();
  const lookups = () => slackApi.of('usergroups.users.list').length;
  await press('approve', 'UOTHER');
  const after = lookups();
  await press('approve', 'UOTHER');
  assert.equal(lookups(), after);
  slackApi.failures['usergroups.users.list'] = ['ratelimited'];
  await press('approve', 'UNORMAL');
  assert.equal(refusals(slackApi).at(-1), '権限を確認できませんでした。少し待ってからもう一度お試しください');
  assert.equal(store.getCard(id).status, 'open');
  // 名前で指定した人は、グループに問い合わせない
  slackApi.failures['usergroups.users.list'] = ['ratelimited'];
  await press('approve', 'UHIGH');
  assert.equal(store.getCard(id).status, 'answered');
  clock.now += 11_000;
});

test('何度失敗しても、直れば表示が追いつく', async (t) => {
  const { store, slack, slackApi, create, clock } = await setup(t);
  const { id } = await create();
  slackApi.failures['chat.update'] = Array(7).fill('fatal_error');
  store.answer(id, { rev: 1, decision: 'approve' }, 'web');
  for (let i = 0; i < 8; i += 1) {
    clock.now += 31 * 60_000;
    await slack.tick();
  }
  assert.equal(slackApi.failures['chat.update'].length, 0);
  assert.equal(slackApi.of('chat.update').length, 8);
});

test('Block Kit の上限を超えない', (t) => {
  const store = createStore({ dataDir: tmp(t), lang: 'en' });
  t.after(() => store.close());
  store.updateProject({ project: 'game', reasons: { approve: Array.from({ length: 8 }, (_, i) => `${i}`.repeat(60)) } });
  const made = store.createCard(card({
    title: 'x'.repeat(60), yes_label: 'y'.repeat(20), no_label: 'n'.repeat(20), kind: 'choice', predicted: ['a'],
    options: [{ value: 'a', label: 'l'.repeat(60), desc: 'd'.repeat(120) }, { value: 'b', label: 'B' }],
    extra_reasons: { approve: ['1', '2', '3'] }, supplement: 's'.repeat(10_000),
  }));
  const project = store.getProject('game');
  const checkLimits = (cardItem, decision = 'approve') => {
    const { blocks } = messageFor(cardItem, project, { lang: 'en', webUrl: 'https://cards.example.test', allowHighRisk: false });
    const modal = modalFor(cardItem, project, { lang: 'en', allowHighRisk: false, decision, meta: {} });
    for (const block of [...blocks, ...modal.blocks]) {
      if (block.type === 'header') assert.ok(block.text.text.length <= 150);
      if (block.type === 'section') assert.ok(block.text.text.length <= 3000);
      if (block.type === 'context') assert.ok(block.elements[0].text.length <= 3000);
      for (const element of block.type === 'actions' ? block.elements : []) assert.ok(element.text.text.length <= 75);
      for (const opt of block.element?.options ?? []) {
        assert.ok(opt.text.text.length <= 75 && opt.value.length <= 150 && (opt.description?.text.length ?? 0) <= 75);
      }
      if ('initial_options' in (block.element ?? {})) assert.ok(block.element.initial_options.length > 0);
      if ('initial_option' in (block.element ?? {})) assert.ok(block.element.initial_option !== undefined);
    }
    assert.ok(blocks.length <= 50 && modal.title.text.length <= 24);
  };
  checkLimits(made);
  const compared = store.createCard(card({
    title: 'c'.repeat(60), yes_label: undefined, no_label: undefined, yes_reason: undefined, kind: 'compare',
    multi: true, predicted: [], criteria: ['Speed', 'Cost', 'Quality'],
    references: [{ label: 'Base', text: 'r'.repeat(4000) }],
    options: [
      { value: 'a', label: 'l'.repeat(60), desc: 'd'.repeat(120), detail: 't'.repeat(4000), meta: 'm'.repeat(60), metrics: { Speed: 'fast' } },
      { value: 'b', label: 'B', detail: 'line1\nline2', metrics: { Cost: 'low' } },
    ],
  }));
  checkLimits(compared);
});

test('回答者の列がない古いデータにも、列を足す', (t) => {
  const dir = tmp(t);
  let store = createStore({ dataDir: dir, lang: 'ja', undoSeconds: 0 });
  store.updateProject({ project: 'game' });
  const { id } = store.createCard(card());
  store.close();
  const db = new DatabaseSync(path.join(dir, 'projects', 'game.sqlite'));
  db.exec('ALTER TABLE responses DROP COLUMN actor');
  db.close();
  store = createStore({ dataDir: dir, lang: 'ja', undoSeconds: 0 });
  t.after(() => store.close());
  store.answer(id, { rev: 1, decision: 'approve' }, 'slack', { actor: { id: 'UADMIN', name: 'admin' }, expected: null });
  assert.equal(store.getCard(id).verdict.by.name, 'admin');
});

test('サーバーは --auth off と Slack を併用できず、Slack に出すことを AI に伝える', async (t) => {
  const dir = tmp(t);
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const slack = { ...TOKENS, configPath: configFile(dir) };
  const base = { dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, lang: 'ja', slack };
  await assert.rejects(startApp({ ...base, auth: 'off' }), /Slack needs --auth/);

  const slackApi = fakeSlack();
  const app = await startApp({ ...base, slackIo: slackApi.io });
  t.after(() => app.close());
  app.store.updateProject({ project: 'game' });
  app.store.updateProject({ project: 'solo' });
  const client = await mcpClient(app);
  t.after(() => client.close());
  const call = async (name, args) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  assert.match((await call('get_project', { project: 'game' })).slack_notice, /Slack/);
  assert.equal((await call('get_project', { project: 'solo' })).slack_notice, undefined);
  assert.equal((await call('get_settings', {})).server.slack_configured, true);
});

test('比較カードは候補・評価軸を出し、ブラインドとスレッド詳細を守り、入力画面から回答できる', async (t) => {
  const { store, create, press, submit, slackApi, lastMessage, buttons } = await setup(t);
  const longDetail = `詳細本文\n${'あ'.repeat(300)}`;
  const { id } = await create({
    kind: 'compare',
    tag: 'ui-copy',
    yes_label: undefined,
    no_label: undefined,
    yes_reason: undefined,
    multi: true,
    blind: true,
    predicted: ['b'],
    criteria: ['分かりやすさ', '短さ'],
    references: [{ label: '現行案', text: '現在の文言です' }],
    options: [
      { value: 'a', label: '案A', desc: '丁寧', detail: longDetail, meta: 'model-alpha', metrics: { 分かりやすさ: '◎', 短さ: '△' } },
      { value: 'b', label: '案B', desc: '簡潔', detail: '短い文言', meta: 'model-beta', metrics: { 分かりやすさ: '○', 短さ: '◎' } },
    ],
  });
  const msgJson = JSON.stringify(lastMessage().blocks);
  assert.match(msgJson, /比較/);
  assert.match(msgJson, /ui-copy/);
  assert.match(msgJson, /ブラインド/);
  assert.match(msgJson, /分かりやすさ: ◎/);
  assert.doesNotMatch(msgJson, /model-alpha|model-beta|予想/);
  assert.deepEqual(buttons().map((b) => b.action_id), ['details', 'open']);
  assert.equal(buttons()[0].text.text, '採用する');

  const threadText = slackApi.of('chat.postMessage').filter((p) => p.thread_ts).map((p) => p.blocks[0].text.text).join('\n');
  assert.match(threadText, /現行案/);
  assert.match(threadText, /詳細本文/);
  assert.doesNotMatch(threadText, /model-alpha|model-beta/);

  await press('details', 'UNORMAL');
  const view = slackApi.of('views.open').at(-1).view;
  const decisionEl = view.blocks.find((b) => b.block_id === 'decision').element;
  assert.equal(decisionEl.initial_option.value, 'approve');
  const selectedEl = view.blocks.find((b) => b.block_id === 'selected').element;
  assert.equal(selectedEl.type, 'checkboxes');
  assert.equal('initial_options' in selectedEl, false);
  assert.doesNotMatch(JSON.stringify(view.blocks), /model-alpha|model-beta/);

  const ack = await submit('UNORMAL', view, {
    decision: radio('approve'),
    selected: { value: { selected_options: [{ value: 'a' }, { value: 'b' }] } },
    note: { value: { value: '両方活かす' } },
  });
  assert.equal(ack.payload, undefined);
  const answered = store.getCard(id);
  assert.deepEqual(answered.verdict.selected, ['a', 'b']);
  assert.deepEqual(answered.verdict.selected_labels, ['案A', '案B']);
  assert.deepEqual(answered.verdict.selected_meta, ['model-alpha', 'model-beta']);
  assert.deepEqual(answered.verdict.by, { id: 'UNORMAL', name: 'unormal' });
  const updatedJson = JSON.stringify(lastMessage().blocks);
  assert.match(updatedJson, /\[A\] 案A \(model-alpha\)/);
  assert.match(updatedJson, /\[B\] 案B \(model-beta\)/);
});

test('通常の単一選択比較カードと、重要比較カードの権限・オプション制限', async (t) => {
  const closed = await setup(t);
  const first = await closed.create({
    kind: 'compare',
    yes_label: undefined,
    no_label: undefined,
    yes_reason: undefined,
    risk: 'high',
    predicted: [],
    options: [{ value: 'a', label: 'A案' }, { value: 'b', label: 'B案' }],
  });
  assert.deepEqual(closed.buttons().map((b) => b.action_id), ['details', 'open']);
  assert.match(JSON.stringify(closed.lastMessage().blocks), /重要カードは、入力画面を開いて回答します/);
  await closed.press('details', 'UADMIN');
  const view = closed.slackApi.of('views.open').at(-1).view;
  assert.deepEqual(view.blocks.find((b) => b.block_id === 'decision').element.options.map((o) => o.value), ['approve', 'reject', 'other']);
  const sent = await closed.submit('UADMIN', view, {
    decision: radio('approve'),
    selected: { value: { selected_option: { value: 'a' } } },
  });
  assert.equal(sent.payload, undefined);
  assert.deepEqual(closed.store.getCard(first.id).verdict.selected, ['a']);

  const allowed = await setup(t, { allowHighRisk: true });
  const second = await allowed.create({
    kind: 'compare',
    yes_label: undefined,
    no_label: undefined,
    yes_reason: undefined,
    risk: 'high',
    predicted: [],
    options: [{ value: 'a', label: 'A案' }, { value: 'b', label: 'B案' }],
  });
  await allowed.press('details', 'UHIGH');
  const openView = allowed.slackApi.of('views.open').at(-1).view;
  const sel = openView.blocks.find((b) => b.block_id === 'selected').element;
  assert.equal(sel.type, 'radio_buttons');
  assert.equal('initial_option' in sel, false);
  const denied = await allowed.submit('UNORMAL', openView, {
    decision: radio('approve'),
    selected: { value: { selected_option: { value: 'b' } } },
  });
  assert.equal(denied.payload.errors.note, '重要カードに回答できるのは、重要承認者と管理者だけです');
  const ok = await allowed.submit('UHIGH', openView, {
    decision: radio('approve'),
    selected: { value: { selected_option: { value: 'b' } } },
  });
  assert.equal(ok.payload, undefined);
  assert.deepEqual(allowed.store.getCard(second.id).verdict.selected, ['b']);
});

test('監査修正: 事前認可・モーダル入力検証・プロトコル異常系・トークン空白・即時確定・返答重複防止', async (t) => {
  const dir = tmp(t);
  const configPath = configFile(dir);
  for (const badToken of ['xoxb-has space', 'xoxb-line\nbreak', 'xoxb-']) {
    assert.throws(() => readSlackConfig({ ...TOKENS, botToken: badToken, configPath }), /Not starting/);
  }
  assert.throws(() => readSlackConfig({ ...TOKENS, appToken: 'xapp-has space', configPath }), /Not starting/);

  const staticProject = { channel: 'C0001', approvers: { users: ['UNORMAL'] } };
  const ctx = await setup(t, { undoSeconds: 5, projectConfig: staticProject });
  const { id } = await ctx.create({ risk: 'high' });

  // 外部ワークスペース・静的設定での無権限者はモーダルを開けない
  await ctx.press('details', 'UNORMAL', { teamId: 'T-ext' });
  await ctx.press('details', 'UOTHER');
  await ctx.press('details', 'UNORMAL'); // 通常承認者は、重要カードの入力画面も開けない
  assert.equal(ctx.slackApi.of('views.open').length, 0);

  await ctx.press('details', 'UADMIN');
  const opened = ctx.slackApi.of('views.open').at(-1).view;
  assert.equal(ctx.slackApi.of('views.update').length, 0);

  // picked() は不正な decision や重要カードの無権限 approve を無視する
  for (const badDecision of ['toString', 'approve']) {
    await ctx.deliver({
      type: 'block_actions', ...ctx.who('UNORMAL'), view: { id: 'V1', private_metadata: opened.private_metadata },
      actions: [{ action_id: 'decision', selected_option: { value: badDecision } }],
    });
  }
  assert.equal(ctx.slackApi.of('views.update').length, 0);

  // 不正な private_metadata でもエラーの ack を返す
  const badMeta = await ctx.deliver({
    type: 'view_submission', ...ctx.who('UADMIN'),
    view: { callback_id: 'answer', private_metadata: '{broken', state: { values: {} } },
  });
  assert.ok(badMeta?.payload?.errors?.note);

  // view_submission の重複 envelope_id でも ack を返す / payload 欠損・切断済みソケットでも落ちない
  const dupEnv = {
    type: 'interactive', envelope_id: 'dup-sub',
    payload: { type: 'view_submission', ...ctx.who('UNORMAL'), view: { callback_id: 'answer', private_metadata: '{broken', state: { values: {} } } },
  };
  ctx.socket.push(dupEnv);
  ctx.socket.push(dupEnv);
  ctx.socket.push({ type: 'interactive', envelope_id: 'no-payload' });
  await settle();
  assert.equal(ctx.socket.sent.filter((m) => m.envelope_id === 'dup-sub').length, 2);
  ctx.socket.readyState = 3;
  ctx.socket.push({ type: 'interactive', envelope_id: 'closed-ack', payload: { type: 'block_actions' } });
  await settle();

  // replyCard の後に updateCard しても、古い返答をスレッドに再投稿しない
  ctx.store.replyCard({ card_id: id, text: '一度だけの返答' });
  await settle();
  ctx.store.updateCard({ card_id: id, patch: { question: '質問文を更新しました' } });
  await settle();
  const replyPosts = ctx.slackApi.of('chat.postMessage').filter((p) => p.thread_ts && p.text.includes('一度だけの返答'));
  assert.equal(replyPosts.length, 1);

  // Slack の回答は undoSeconds があっても即時確定し、undo できない
  ctx.store.answer(id, { rev: 3, decision: 'reject', method: 'button' }, 'slack', { actor: { id: 'UADMIN', name: 'admin' }, expected: null });
  const agentView = ctx.store.getCard(id, 'agent');
  assert.equal(agentView.status, 'answered');
  assert.equal(agentView.verdict.decision, 'reject');
  assert.throws(() => ctx.store.undo(id, agentView.verdict.response_id), /error.undoExpired/);
});

test('監査修正: Slack API の HTTP 502 と usergroups.users.list の users 欠損を安全に扱う', async (t) => {
  const dir = tmp(t);
  const store = createStore({ dataDir: dir, lang: 'ja', undoSeconds: 0 });
  store.updateProject({ project: 'game' });
  const config = readSlackConfig({ ...TOKENS, configPath: configFile(dir) });
  const logs = [];
  let failGroup = false;
  const fetchImpl = async (url) => {
    const method = url.split('/').at(-1);
    if (method === 'chat.postMessage') {
      return { status: 502, ok: false, headers: new Headers(), json: async () => { throw new Error('HTML'); } };
    }
    if (method === 'usergroups.users.list') {
      return { status: 200, ok: true, headers: new Headers(), json: async () => ({ ok: true }) };
    }
    if (method === 'auth.test') {
      return { status: 200, ok: true, headers: new Headers(), json: async () => ({ ok: true, team_id: 'T1' }) };
    }
    if (method === 'chat.postEphemeral') {
      failGroup = true;
      return { status: 200, ok: true, headers: new Headers(), json: async () => ({ ok: true }) };
    }
    return { status: 200, ok: true, headers: new Headers(), json: async () => ({ ok: true, url: 'wss://example.invalid/link' }) };
  };
  const sockets = [];
  class Socket {
    constructor() { this.listeners = {}; this.sent = []; sockets.push(this); }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    push(msg) { for (const fn of this.listeners.message ?? []) fn({ data: JSON.stringify(msg) }); }
    send(data) { this.sent.push(JSON.parse(data)); }
    close() {}
  }
  const slack = createSlack({ store, config, fetchImpl, WebSocketImpl: Socket, pace: 0, drain: 0, log: (m) => logs.push(m) });
  slack.start();
  t.after(async () => { await slack.stop(); store.close(); });
  const made = store.createCard(card());
  await settle();
  assert.ok(logs.some((l) => l.includes('HTTP 502')));
  store.slackPosted(made.id, 'C0001', '100.1');
  sockets[0].push({
    type: 'interactive', envelope_id: 'u1',
    payload: {
      type: 'block_actions', user: { id: 'UNORMAL', username: 'u', team_id: 'T1' }, team: { id: 'T1' },
      channel: { id: 'C0001' }, actions: [{ action_id: 'approve', value: `${made.id}:1:` }],
    },
  });
  await settle();
  assert.equal(failGroup, true);
  assert.equal(store.getCard(made.id).status, 'open');
});

async function mcpClient(app) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${app.mcpPort}/mcp`), {
    requestInit: { headers: { authorization: 'Bearer test-key' } },
  }));
  return client;
}

test('新しい種類：直接の承認ボタンと入力画面は、中身を出せるものだけ', async (t) => {
  const { create, press, buttons, lastMessage, store } = await setup(t);
  const actions = () => buttons().map((b) => b.action_id);

  await create({ kind: 'diff', diff: 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-secret-old\n+secret-new\n' });
  assert.ok(!actions().includes('approve'));
  assert.ok(!JSON.stringify(lastMessage().blocks).includes('secret-new'), '本文はファイル一覧と行数だけ');
  assert.deepEqual(actions(), ['open']);
  // 更新前のメッセージに残ったボタンからは、否認もできない
  const old = lastMessage().blocks.find((b) => b.type === 'actions').elements[0];
  const diffCard = old.value.split(':')[0];
  await press('reject', 'UADMIN', { button: { value: old.value } });
  assert.equal(store.getCard(diffCard).status, 'open');

  await create({ kind: 'command', command: 'rm -rf <!channel>' });
  assert.ok(!actions().includes('approve'));
  const rich = lastMessage().blocks.find((b) => b.type === 'rich_text');
  assert.equal(rich.elements[0].elements[0].text, 'rm -rf <!channel>');
  await create({ kind: 'command', command: `echo ${'a'.repeat(3500)}` });
  assert.ok(!actions().includes('approve'));

  const safe = await create({ kind: 'command', command: 'npm test' });
  await press('approve', 'UNORMAL');
  assert.equal(store.getCard(safe.id, 'human').verdict.approved, true);
});

test('新しい種類：数値と日時は入力画面の値で承認し、順位は予想の順で承認する', async (t) => {
  const { create, press, submit, slackApi, store } = await setup(t);
  const open = async () => {
    await press('details', 'UNORMAL');
    const view = slackApi.of('views.open').at(-1).view;
    const approve = view.blocks.find((b) => b.block_id === 'decision').element.options.find((o) => o.value === 'approve');
    assert.ok(approve);
    return view;
  };
  const decision = { decision: { selected_option: { value: 'approve' } } };

  const number = await create({ kind: 'number', number: { min: 0, max: 100 }, predicted: ['50'] });
  await submit('UNORMAL', await open(), { decision, selected: { value: { type: 'number_input', value: '70' } } });
  assert.equal(store.getCard(number.id, 'human').verdict.value, 70);

  const iso = '2099-01-02T03:04:30.000Z';
  const when = await create({ kind: 'datetime', predicted: [iso] });
  const seconds = Math.floor(Date.parse(iso) / 60_000) * 60;
  await submit('UNORMAL', await open(), { decision, selected: { value: { type: 'datetimepicker', selected_date_time: seconds } } });
  assert.deepEqual([store.getCard(when.id, 'human').verdict.value, store.getCard(when.id, 'human').verdict.modified], [iso, false]);

  const rank = await create({ kind: 'rank', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], predicted: ['b', 'a'] });
  await press('approve', 'UNORMAL');
  assert.deepEqual(store.getCard(rank.id, 'human').verdict.selected, ['b', 'a']);
});

test('Slack：差分の状態、コマンドの注意書き、刻み、絵文字の置き換えなし、指数表記を渡さない', async (t) => {
  const { create, lastMessage, store } = await setup(t);
  await create({ kind: 'diff', diff: 'diff --git a/logo.png b/logo.png\ndeleted file mode 100644\nBinary files a/logo.png and /dev/null differ\n' });
  assert.match(JSON.stringify(lastMessage().blocks), /削除 · 中身を表示できません/);
  await create({ kind: 'command', command: 'ls' });
  assert.match(JSON.stringify(lastMessage().blocks), /印は目安です/);
  const number = await create({ kind: 'number', title: ':tada:', number: { min: 0, max: 1, step: 1e-7 }, predicted: ['1e-7'] });
  const { blocks } = lastMessage();
  assert.equal(blocks[0].text.emoji, false);
  assert.match(JSON.stringify(blocks), /刻み/);
  const view = modalFor(number, store.getProject('game'), { lang: 'ja', decision: 'approve', meta: {} });
  const input = view.blocks.find((b) => b.block_id === 'selected').element;
  assert.deepEqual([input.initial_value, input.min_value, input.max_value], [undefined, '0', '1']);
});

test('回答し直すときは、予想ではなく承認済みの値から始める', async (t) => {
  const { store, create, press, submit, slackApi } = await setup(t);
  const decision = radio('approve');
  const approveOnWeb = async (card, selected) => {
    store.answer(card.id, { rev: card.rev, decision: 'approve', method: 'sheet', shown: card.kind, selected }, 'web');
    await settle();
    // 「回答を変える」ボタンは出さないが、以前のメッセージに残ったボタンは使える
    await press('change', 'UNORMAL', { button: { value: buttonValue(store.getCard(card.id, 'human')) } });
    return slackApi.of('views.open').at(-1).view;
  };

  const rank = await create({ kind: 'rank', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], predicted: ['a', 'b'] });
  const rankView = await approveOnWeb(rank, ['b', 'a']);
  assert.match(JSON.stringify(rankView.blocks), /1\. B/);
  await submit('UNORMAL', rankView, { decision, note: { value: { value: 'メモ' } } });
  const answered = store.getCard(rank.id, 'human').verdict;
  assert.deepEqual([answered.via, answered.note, answered.selected, answered.modified], ['slack', 'メモ', ['b', 'a'], true]);

  const number = await create({ kind: 'number', number: { min: 0, max: 100 }, predicted: ['50'] });
  const numberView = await approveOnWeb(number, ['30']);
  // 承認を選び直した画面の入力欄も、承認済みの値
  const reopened = modalFor(store.getCard(number.id, 'human'), store.getProject('game'), { lang: 'ja', decision: 'approve', meta: {} });
  assert.equal(reopened.blocks.find((b) => b.block_id === 'selected').element.initial_value, '30');
  // 入力欄が出る前の送信は、承認にしない
  await submit('UNORMAL', numberView, { decision });
  assert.equal(store.getCard(number.id, 'human').verdict.via, 'web');
  await submit('UNORMAL', numberView, { decision, selected: { value: { type: 'number_input', value: '30' } } });
  const changed = store.getCard(number.id, 'human').verdict;
  assert.deepEqual([changed.via, changed.value], ['slack', 30]);
});
