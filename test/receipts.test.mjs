// 回答の既読管理と、未読の回答を T3 Code のスレッドに知らせる操作。t3 コマンドは模擬する
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startApp } from '../src/app.mjs';

const card = (extra = {}) => ({
  project: 'game', guidelines_rev: 1, asker: 'a', title: 't', question: 'q?', yes_label: 'y', no_label: 'n', yes_reason: 'r', ...extra,
});

async function setup(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-receipts-'));
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const app = await startApp({ dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, undoSeconds: 0, lang: 'en', auth: 'off', ...options });
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${app.mcpPort}/mcp`), {
    requestInit: { headers: { authorization: 'Bearer test-key' } },
  }));
  t.after(async () => {
    await client.close();
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
  };
  await call('update_project', { project: 'game', name: 'Game' });
  const web = `http://127.0.0.1:${app.webPort}`;
  const make = async (extra) => (await call('create_card', card(extra))).card_id;
  const answer = (id, decision = 'approve') => app.store.answer(id, { rev: app.store.getCard(id).rev, decision, method: 'button' }, 'web');
  const nudge = async (ids, extra = {}) => {
    const res = await fetch(`${web}/api/notify-unread`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-cards-client': 'web' }, body: JSON.stringify({ card_ids: ids, ...extra }),
    });
    return { status: res.status, ...(await res.json()) };
  };
  const receipt = (id) => app.store.getCard(id, 'human').receipt;
  const unread = async () => (await call('list_cards', { unread: true })).cards.map((c) => c.card_id).sort();
  return { app, client, call, web, make, answer, nudge, receipt, unread };
}

// show は waiting にあるスレッドだけ、質問待ちを返す
function fakeT3({ waiting = [], failSend = [], missing = [] } = {}) {
  const calls = [];
  const run = async (command, args) => {
    calls.push(args);
    const thread = args[1] === 'show' ? args.at(-1) : args[2];
    if (missing.includes(thread)) throw new Error(`Command failed: t3\nThread ${thread} is no longer available.`);
    if (args[1] === 'show') return JSON.stringify({ thread: { archived: false, pendingRequestCount: waiting.includes(thread) ? 1 : 0 } });
    if (failSend.includes(thread)) throw new Error('down');
    return '';
  };
  return { calls, sent: () => calls.filter((a) => a[1] === 'send'), waiting, failSend, options: { t3Cli: 't3', nudgeIo: { run, log: () => {} } } };
}

test('an answer is unread until get_card reads it, and a changed answer is unread again', async (t) => {
  const { call, make, answer, receipt, unread } = await setup(t);
  const id = await make();
  assert.equal(receipt(id), undefined);
  assert.equal((await call('get_card', { card_id: id })).status, 'open');
  answer(id);
  assert.deepEqual(receipt(id), { unread: true });
  assert.deepEqual(await unread(), [id]);
  assert.equal((await call('list_cards', {})).cards[0].unread, true);
  assert.equal(receipt(id).unread, true, 'list_cards does not count as reading');

  const read = await call('get_card', { card_id: id });
  assert.equal(read.receipt, undefined);
  assert.equal(receipt(id).unread, false);
  assert.ok(receipt(id).read_at);
  assert.deepEqual(await unread(), []);

  answer(id, 'reject');
  assert.equal(receipt(id).unread, true);
  assert.equal(receipt(id).read_previous, true);
});

test('an answer that can still be undone is not marked as read', async (t) => {
  const { call, make, answer, receipt } = await setup(t, { undoSeconds: 30 });
  const id = await make();
  answer(id);
  assert.ok(receipt(id).ready_at > Date.now());
  assert.equal((await call('get_card', { card_id: id })).status, 'open');
  assert.equal(receipt(id).unread, true);
});

test('settle ends the undo time and sends the notification', async (t) => {
  const t3 = fakeT3();
  const { app, call, make, answer, nudge, receipt } = await setup(t, { ...t3.options, undoSeconds: 30 });
  const id = await make({ t3_thread: 'thread-1' });
  const other = await make();
  const { response_id: responseId } = answer(id);
  answer(other);
  assert.deepEqual((await nudge([id])).skipped, [{ card_id: id, reason: 'not_target' }]);
  assert.ok(receipt(id).ready_at, 'not settled without settle: true');

  assert.deepEqual((await nudge([id, other], { settle: true })).sent, [id]);
  assert.equal(t3.sent().length, 1);
  assert.equal(receipt(id).ready_at, undefined);
  assert.ok(receipt(other).ready_at, 'a card without a thread is left alone');
  assert.throws(() => app.store.undo(id, responseId), /./);
  assert.equal((await call('get_card', { card_id: id })).status, 'answered');
});

test('settle also ends the undo time of the answer that was changed before it', async (t) => {
  const t3 = fakeT3();
  const { app, call, make, answer, nudge } = await setup(t, { ...t3.options, undoSeconds: 30 });
  const id = await make({ t3_thread: 'thread-1' });
  const { response_id: first } = answer(id, 'reject');
  answer(id);
  assert.deepEqual((await nudge([id], { settle: true })).sent, [id]);
  const read = await call('get_card', { card_id: id });
  assert.equal(read.verdict.changing, undefined);
  assert.equal(read.verdict.approved, true);
  assert.equal(app.store.getCard(id, 'human').receipt.unread, false);
  assert.throws(() => app.store.undo(id, first), /./);
});

test('settle does nothing once the answer was undone, replaced or the card was closed', async (t) => {
  const { app, make, answer, receipt } = await setup(t, { ...fakeT3().options, undoSeconds: 30 });
  const id = await make({ t3_thread: 'thread-1' });
  const { response_id: first } = answer(id, 'reject');
  const { response_id: second } = answer(id);
  app.store.settle(id, first);
  assert.ok(receipt(id).ready_at, 'an answer that was replaced');
  app.store.undo(id, second);
  app.store.settle(id, second);
  assert.ok(receipt(id).ready_at, 'an answer that was undone');

  const other = await make({ t3_thread: 'thread-1' });
  app.store.settle(id, answer(other).response_id);
  assert.ok(receipt(id).ready_at, 'an answer of another card');

  app.store.updateCard({ card_id: id, close_reason: 'gone' });
  app.store.settle(id, first);
  assert.equal(app.store.getCard(id).verdict ?? null, null, 'a closed card keeps the answer unconfirmed');
});

test('answers from before read receipts are not unread', async (t) => {
  const { app, make, answer, receipt } = await setup(t);
  const id = await make();
  answer(id);
  app.store.db.prepare("UPDATE settings SET value = '9999' WHERE key = 'receipts_since'").run();
  const dataDir = path.dirname(app.store.db.location());
  const { createStore } = await import('../src/store.mjs');
  const again = createStore({ dataDir, lang: 'en' });
  t.after(() => again.close());
  assert.equal(again.getCard(id, 'human').receipt.unread, false);
  assert.equal(receipt(id).unread, true);
});

test('t3_thread and the notify route are off unless the server has a t3 command', async (t) => {
  const { client, call, web, make, nudge } = await setup(t);
  assert.match((await call('create_card', card({ t3_thread: 'thread-1' }))).error, /--t3-cli/);
  const { tools } = await client.listTools();
  assert.equal(tools.find((x) => x.name === 'create_card').inputSchema.properties.t3_thread, undefined);
  assert.equal((await nudge([await make()])).status, 404);
  assert.equal((await (await fetch(`${web}/api/state`)).json()).server.t3_notify_available, undefined);
});

test('a thread id that could be read as an option is refused', async (t) => {
  const t3 = fakeT3();
  const { call } = await setup(t, t3.options);
  for (const bad of ['--help', '-x', 'a b', 'a;b', 'a\nb']) {
    assert.match((await call('create_card', card({ t3_thread: bad }))).error, /t3_thread/, bad);
  }
  assert.equal(t3.calls.length, 0, 'never passed to the t3 command');
});

test('a thread id that T3 Code does not know is refused when a card is saved', async (t) => {
  const { app, call, make } = await setup(t, fakeT3({ missing: ['gone'] }).options);
  assert.match((await call('create_card', card({ t3_thread: 'gone' }))).error, /T3CODE_THREAD_ID/);
  const { project, guidelines_rev, asker, ...one } = card();
  const batch = await call('create_cards', {
    project, guidelines_rev, asker, cards: [{ ...one, t3_thread: 'here' }, { ...one, t3_thread: 'gone' }],
  });
  assert.match(batch.error, /2.*T3CODE_THREAD_ID/s);
  assert.equal((await call('list_cards', {})).cards.length, 0, 'nothing is created');

  const id = await make({ t3_thread: 'here' });
  assert.match((await call('update_card', { card_id: id, patch: { t3_thread: 'gone' } })).error, /T3CODE_THREAD_ID/);
  assert.equal(app.store.getCard(id).t3_thread, 'here');
  assert.equal((await call('update_card', { card_id: id, patch: { t3_thread: 'there' } })).error, undefined);
  assert.equal(app.store.getCard(id).t3_thread, 'there');
});

test('a card is accepted when the t3 command cannot tell whether the thread exists', async (t) => {
  const run = async () => { throw new Error('connect ECONNREFUSED'); };
  const { make } = await setup(t, { t3Cli: 't3', nudgeIo: { run, log: () => {} } });
  assert.ok(await make({ t3_thread: 'one' }));
});

test('unread card ids are sent once to each thread, with a cooldown', async (t) => {
  const t3 = fakeT3();
  const { app, call, make, answer, nudge, receipt } = await setup(t, t3.options);
  const first = await make({ t3_thread: 'mcp:launch:one' });
  const second = await make({ t3_thread: 'mcp:launch:one' });
  const other = await make({ t3_thread: 'two' });
  const none = await make();
  for (const id of [first, second, other, none]) answer(id);
  await call('get_card', { card_id: other });

  const [a, b] = await Promise.all([nudge([first, second, other, none]), nudge([first, second])]);
  assert.equal(a.status, 200);
  assert.deepEqual([...a.sent, ...b.sent].sort(), [first, second].sort());
  assert.equal(t3.sent().length, 1);
  const [, , thread, message] = t3.sent()[0];
  assert.equal(thread, 'mcp:launch:one');
  assert.ok(message.includes(first) && message.includes(second) && !message.includes(other) && !message.includes(none));
  assert.ok(receipt(first).nudged_at);
  assert.deepEqual((await nudge([first])).skipped, [{ card_id: first, reason: 'cooldown' }]);

  app.store.db.prepare('UPDATE receipts SET nudged_at = 1').run();
  assert.deepEqual((await nudge([first])).sent, [first]);
});

test('a thread waiting for a reply gets nothing, and a failed send can be retried', async (t) => {
  const t3 = fakeT3({ waiting: ['busy'], failSend: ['down'] });
  const { make, answer, nudge, receipt } = await setup(t, t3.options);
  const busy = await make({ t3_thread: 'busy' });
  const down = await make({ t3_thread: 'down' });
  for (const id of [busy, down]) answer(id);
  const { sent, skipped } = await nudge([busy, down]);
  assert.deepEqual(sent, []);
  assert.deepEqual(Object.fromEntries(skipped.map((s) => [s.card_id, s.reason])), { [busy]: 'waiting', [down]: 'failed' });
  assert.equal(t3.sent().length, 1);
  assert.equal(receipt(busy).nudged_at, undefined);

  t3.failSend.length = 0;
  t3.waiting.length = 0;
  assert.deepEqual((await nudge([busy, down])).sent.sort(), [busy, down].sort());
});

test('nothing runs when the thread state cannot be read', async (t) => {
  const calls = [];
  const run = async (command, args) => {
    calls.push(args[1]);
    return JSON.stringify({ thread: {} });
  };
  const { make, answer, nudge } = await setup(t, { t3Cli: 't3', nudgeIo: { run, log: () => {} } });
  const id = await make({ t3_thread: 'one' });
  answer(id);
  calls.length = 0;
  assert.deepEqual((await nudge([id])).skipped, [{ card_id: id, reason: 'failed' }]);
  assert.deepEqual(calls, ['show']);
});

test('at most four t3 commands run at once, and a second request is refused meanwhile', async (t) => {
  let running = 0;
  let most = 0;
  const run = async (command, args) => {
    most = Math.max(most, ++running);
    await new Promise((resolve) => setTimeout(resolve, 20));
    running -= 1;
    return args[1] === 'show' ? JSON.stringify({ thread: { archived: false, pendingRequestCount: 0 } }) : '';
  };
  const { make, answer, nudge } = await setup(t, { t3Cli: 't3', nudgeIo: { run } });
  const ids = [];
  for (let i = 0; i < 9; i += 1) ids.push(await make({ t3_thread: `thread-${i}` }));
  for (const id of ids) answer(id);
  const [a, b] = await Promise.all([nudge(ids), nudge(ids)]);
  assert.equal(a.sent.length + b.sent.length, 9);
  assert.ok(most <= 4, String(most));
});

test('a new revision does not count earlier reads as the previous answer', async (t) => {
  const { call, make, answer, receipt } = await setup(t);
  const id = await make();
  answer(id);
  await call('get_card', { card_id: id });
  await call('update_card', { card_id: id, patch: { question: 'again?' } });
  answer(id);
  assert.deepEqual(receipt(id), { unread: true });
});

test('the notify route needs a login when auth is on', async (t) => {
  const t3 = fakeT3();
  const { make, answer, nudge } = await setup(t, { ...t3.options, auth: 'on' });
  const id = await make({ t3_thread: 'one' });
  answer(id);
  t3.calls.length = 0; // カードの作成で呼んだ show は数えない
  assert.equal((await nudge([id])).status, 401);
  assert.equal(t3.calls.length, 0);
});

test('bad requests are refused', async (t) => {
  const { nudge } = await setup(t, fakeT3().options);
  assert.equal((await nudge([])).status, 400);
  assert.equal((await nudge('c_1')).status, 400);
  assert.equal((await nudge(Array(101).fill('c_00'))).status, 400);
  assert.equal((await nudge(['c_00ff'])).status, 404);
});

test('list_cards narrows by project, tag and limit, and leaves closed cards out', async (t) => {
  const { app, call, make, answer } = await setup(t);
  const ids = [];
  for (const tag of ['a', 'a', 'b']) ids.push(await make({ tag }));
  const project = app.store.getCard(ids[0]).project;
  await call('update_card', { card_id: ids[0], close_reason: 'done' });
  const list = async (args) => {
    const { cards, ...rest } = await call('list_cards', args);
    return { ids: cards.map((c) => c.card_id).sort(), ...rest };
  };
  assert.deepEqual(await list({ project }), { ids: [ids[1], ids[2]].sort(), closed_omitted: 1 });
  assert.deepEqual(await list({ project, tag: 'b' }), { ids: [ids[2]] });
  assert.deepEqual(await list({ project, status: 'closed' }), { ids: [ids[0]] });
  const first = await list({ project, limit: 1 });
  assert.equal(first.ids.length, 1);
  assert.equal(first.more, 1);
  assert.deepEqual(await list({ project, tag: '' }), { ids: [ids[1], ids[2]].sort(), closed_omitted: 1 });
  await new Promise((done) => setTimeout(done, 5));
  answer(ids[1]);
  assert.deepEqual((await list({ project, limit: 1 })).ids, [ids[1]], 'an old card that was just answered comes first');
  for (const bad of [{ limit: 0 }, { limit: 501 }, { limit: 'x' }, { projects: project }]) {
    assert.ok((await call('list_cards', bad)).error, JSON.stringify(bad));
  }
});
