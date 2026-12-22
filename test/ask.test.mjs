import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startApp } from '../src/app.mjs';
import { buildGateCard, displayCommand, gateVerdict, resolveCommand } from '../src/ask.mjs';
import { callTool, connect } from '../src/client.mjs';
import { canAct } from '../src/push.mjs';
import { limitsFor } from '../src/rules.mjs';
import { translator } from '../src/web/i18n.js';

const CLI = fileURLToPath(new URL('../bin/cli.mjs', import.meta.url));
const NODE = process.execPath;

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-ask-'));
  const apiKeyFile = path.join(dir, 'keys');
  fs.writeFileSync(apiKeyFile, 'test-key\n');
  const app = await startApp({
    dataDir: path.join(dir, 'data'), apiKeyFile, mcpPort: 0, webPort: 0, undoSeconds: 0, lang: 'en', auth: 'off',
  });
  let open = true;
  const stop = async () => {
    if (!open) return;
    open = false;
    await app.close();
  };
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${app.mcpPort}`;
  const conn = connect({ url, apiKeyFile });
  await callTool(conn, 'update_project', { project: 'game', name: 'Game' });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CARDS_')));
  const run = (args) => {
    const child = spawn(NODE, [CLI, ...args], { env: { ...env, CARDS_URL: url, CARDS_API_KEY_FILE: apiKeyFile }, cwd: dir });
    const out = { stdout: '', stderr: '', child };
    child.stdout.on('data', (d) => { out.stdout += d; });
    child.stderr.on('data', (d) => { out.stderr += d; });
    child.stdin.end();
    const guard = setTimeout(() => child.kill('SIGKILL'), 30_000);
    out.exited = new Promise((resolve) => child.on('close', (code) => { clearTimeout(guard); resolve(code); }));
    return out;
  };
  // このテストで次に作られる、回答待ちのカード
  const seen = new Set();
  const nextCard = async () => {
    for (let i = 0; i < 300; i += 1) {
      const card = app.store.listCards().find((c) => !seen.has(c.id));
      if (card) {
        seen.add(card.id);
        return card;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('no card');
  };
  const answer = (card, decision, extra = {}) => app.store.answer(card.id, { rev: card.rev, decision, method: 'sheet', ...extra });
  return { app, dir, url, apiKeyFile, run, nextCard, answer, stop };
}

const ASK = ['ask', '--project', 'game', '--title', 'T', '--question', 'Build it?', '--yes', 'Build', '--no', 'Skip'];
const lastLine = (text) => JSON.parse(text.trim().split('\n').at(-1));

test('ask は答えを終了コードで返し、stdout は JSON 1行だけ', async (t) => {
  const { run, nextCard, answer, app } = await setup(t);
  const cases = [
    [0, (c) => answer(c, 'approve')],
    [3, (c) => answer(c, 'reject')],
    [4, (c) => answer(c, 'approve', { note: 'only today' })],
    [5, (c) => answer(c, 'other', { reasons: ['On hold'] })],
    [5, (c) => answer(c, 'other', { note: 'which one?' })],
    [6, (c) => app.store.updateCard({ card_id: c.id, close_reason: 'gone' })],
    [6, (c) => app.store.updateCard({ card_id: c.id, patch: { question: 'Changed?' } })],
  ];
  for (const [code, act] of cases) {
    const out = run(ASK);
    const card = await nextCard();
    act(card);
    assert.equal(await out.exited, code, out.stderr);
    assert.equal(out.stdout.trim().split('\n').length, 1);
    assert.equal(JSON.parse(out.stdout).card_id, card.id);
    assert.ok(out.stderr.includes(card.id));
  }

  const choice = run([...ASK, '--option', 'a=Alpha', '--option', 'b=Beta', '--predicted', 'a', '--risk', 'high']);
  const card = await nextCard();
  assert.deepEqual([card.kind, card.risk, card.asker], ['choice', 'high', 'ask']);
  answer(card, 'approve', { selected: ['b'] });
  assert.equal(await choice.exited, 0, choice.stderr);
  assert.deepEqual(JSON.parse(choice.stdout).verdict.selected, ['b']);

  const late = run([...ASK, '--timeout', '0.02']);
  const kept = await nextCard();
  assert.equal(await late.exited, 2, late.stderr);
  assert.equal(app.store.getCard(kept.id).status, 'open');
});

test('ask は、一時停止中、鍵の誤り、指定の不足では作らずに 1', async (t) => {
  const { run, app, dir } = await setup(t);
  const wrong = path.join(dir, 'wrong');
  fs.writeFileSync(wrong, 'nope\n');
  for (const args of [[...ASK, '--api-key-file', wrong], ASK.slice(0, -2)]) {
    const out = run(args);
    assert.equal(await out.exited, 1, out.stderr);
  }
  app.store.updateProject({ project: 'game', paused: true });
  const paused = run(ASK);
  assert.equal(await paused.exited, 1);
  assert.match(paused.stderr, /paused/);
  assert.equal(app.store.listCards().length, 0);
});

test('gate は条件なしの承認だけ実行し、終了コードを引き継ぐ', async (t) => {
  const { run, nextCard, answer, app, dir } = await setup(t);
  const marker = path.join(dir, 'ran');
  const script = `require('fs').writeFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(1))); process.exit(7)`;
  const args = ['a b', "it's", '$(id)', 'x\\ny', 'bi\u202edi', ''];
  const gate = (extra = []) => run(['gate', '--project', 'game', ...extra, '--', NODE, '-e', script, '--', ...args]);

  const approved = gate(['--supplement', 'why']);
  const card = await nextCard();
  assert.deepEqual([card.kind, card.risk, card.asker, card.urgency], ['yesno', 'high', 'gate', 'urgent']);
  assert.equal(canAct({ ...card, urgency: 'normal' }), false);
  assert.ok(card.question.startsWith('Run this command?\n'));
  assert.ok(card.supplement.includes("'it'\\''s'") && card.supplement.includes('\\u{202e}') && !card.supplement.includes('\u202e'));
  assert.ok(card.supplement.includes('Explanation from the caller\nwhy'));
  assert.ok(!fs.existsSync(marker));
  answer(card, 'approve');
  assert.equal(await approved.exited, 7, approved.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(marker, 'utf8')), args);
  assert.doesNotMatch(approved.stderr, /"ran":false/);
  fs.rmSync(marker);

  const refused = [
    ['rejected', (c) => answer(c, 'reject')],
    ['conditions', (c) => answer(c, 'approve', { reasons: ['Only part of it'] })],
    ['conditions', (c) => answer(c, 'approve', { note: 'later' })],
    ['hold', (c) => answer(c, 'other', { reasons: ['On hold'] })],
    ['closed', (c) => app.store.updateCard({ card_id: c.id, close_reason: 'gone' })],
    // 承認の直後に内容を差し替えても、返事で説明を足しても、実行しない
    ['changed', (c) => { answer(c, 'approve'); app.store.updateCard({ card_id: c.id, patch: { title: 'x' } }); }],
    ['message', (c) => { answer(c, 'approve'); app.store.replyCard({ card_id: c.id, text: 'also this', reopen: false }); }],
  ];
  for (const [reason, act] of refused) {
    const out = gate();
    const next = await nextCard();
    act(next);
    assert.equal(await out.exited, 125, `${reason}: ${out.stderr}`);
    assert.deepEqual(lastLine(out.stderr), { gate: 'swipe-decision-cards', ran: false, reason, card_id: next.id });
    assert.equal(app.store.getCard(next.id).status, 'closed');
    assert.ok(!fs.existsSync(marker), reason);
  }
});

test('gate は時間切れ、中断、通信断で実行せず、カードを閉じる', async (t) => {
  const { run, nextCard, app, dir, stop } = await setup(t);
  const marker = path.join(dir, 'ran');
  const gate = (timeout) => run(['gate', '--project', 'game', '--timeout', timeout, '--', NODE, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, '')`]);

  const late = gate('0.02');
  const first = await nextCard();
  assert.equal(await late.exited, 124, late.stderr);
  assert.equal(app.store.getCard(first.id).status, 'closed');

  const interrupted = gate('1');
  const second = await nextCard();
  interrupted.child.kill('SIGTERM');
  assert.equal(await interrupted.exited, 125, interrupted.stderr);
  assert.equal(lastLine(interrupted.stderr).reason, 'interrupted');
  assert.equal(app.store.getCard(second.id).status, 'closed');

  const offline = gate('0.05');
  await nextCard();
  await stop();
  assert.equal(await offline.exited, 125, offline.stderr);
  assert.equal(lastLine(offline.stderr).ran, false);
  assert.ok(!fs.existsSync(marker));
});

test('gate の使い方の誤り、コマンドがない、長すぎる場合は、カードを作らない', async (t) => {
  const { run, app, dir } = await setup(t);
  const plain = path.join(dir, 'plain');
  fs.writeFileSync(plain, 'x', { mode: 0o600 });
  const cases = [
    [125, ['gate', '--project', 'game', 'true']],
    [125, ['gate', '--project', 'game', '--']],
    [125, ['gate', '--', 'true']],
    [125, ['gate', '--help', '--', 'true']],
    [125, ['gate', '--project', 'game', '--nope', '--', 'true']],
    [125, ['gate', '--project', 'game', '--urgency', 'low', '--', 'true']],
    [125, ['gate', '--project', 'none', '--', 'true']],
    [125, ['gate', '--project', 'game', '--', 'true', 'x'.repeat(10_000)]],
    [127, ['gate', '--project', 'game', '--', 'no-such-command-here']],
    [126, ['gate', '--project', 'game', '--', plain]],
  ];
  for (const [code, args] of cases) {
    const out = run(args);
    assert.equal(await out.exited, code, `${args.slice(0, 6).join(' ')}: ${out.stderr}`);
  }
  assert.equal(app.store.listCards().length, 0);
});

test('gate の実行条件は、1つでも欠けたら実行しない', () => {
  const sent = { rev: 1, kind: 'yesno', risk: 'high', question: 'q', supplement: 's', due_at: '2026-01-01T00:10:00.000Z' };
  const verdict = { approved: true, has_conditions: false, answered_rev: 1 };
  const card = { status: 'answered', ...sent, messages: [], verdict };
  const now = Date.parse(sent.due_at);
  const check = (patch, at = now) => gateVerdict({ ...card, ...patch }, sent, at);
  assert.equal(check({}), null);
  assert.equal(check({ status: 'open', verdict: null }), 'open');
  assert.equal(check({ status: 'hold' }), 'hold');
  assert.equal(check({ status: 'returned' }), 'returned');
  assert.equal(check({ status: 'closed' }), 'closed');
  assert.equal(check({ rev: 2 }), 'changed');
  assert.equal(check({ verdict: { ...verdict, answered_rev: 2 } }), 'changed');
  for (const key of ['kind', 'risk', 'question', 'supplement']) assert.equal(check({ [key]: 'other' }), 'changed', key);
  assert.equal(check({ messages: [{ text: 'x' }] }), 'message');
  assert.equal(check({ messages: undefined }), 'message');
  assert.equal(check({ verdict: null }), 'rejected');
  assert.equal(check({ verdict: { ...verdict, approved: false } }), 'rejected');
  assert.equal(check({ verdict: { ...verdict, approved: 'true' } }), 'rejected');
  assert.equal(check({ verdict: { ...verdict, has_conditions: true } }), 'conditions');
  assert.equal(check({ verdict: { ...verdict, has_conditions: undefined } }), 'conditions');
  assert.equal(check({ verdict: { ...verdict, changing: true } }), 'changing');
  assert.equal(check({}, now + 1), 'expired');
  assert.equal(gateVerdict({ ...card, due_at: undefined }, { ...sent, due_at: undefined }, now), 'expired');
});

test('gate のカードは、見えない文字を示し、長いコマンドは質問では省いて補足に全文を出す', () => {
  assert.equal(displayCommand(['git', 'commit', '-m', 'a\nb\u00a0c\u200b']), "git commit -m 'a\\u{a}b\\u{a0}c\\u{200b}'");
  const limits = limitsFor('ja');
  const long = 'y'.repeat(500);
  const card = buildGateCard({
    t: translator('ja'), limits, argv: ['echo', long], file: '/bin/echo', cwd: '/w', host: 'h', dueAt: '2026-01-01T00:00:00.000Z',
  });
  assert.equal([...card.question].length, limits.question);
  assert.match(card.question, /全文は補足/);
  assert.ok(card.supplement.includes(long));
  assert.doesNotMatch(card.supplement, /見えない文字/);
  assert.throws(() => resolveCommand('', {}), /not found/);
  assert.equal(resolveCommand(NODE), NODE);
});

test('gate は、シグナルで終わったコマンドを 128+n にし、実行中の SIGTERM は子に渡す', async (t) => {
  const { run, nextCard, answer, dir } = await setup(t);
  const ready = path.join(dir, 'ready');
  const gate = (script) => run(['gate', '--project', 'game', '--', NODE, '-e', script]);

  const killed = gate("process.kill(process.pid, 'SIGKILL')");
  answer(await nextCard(), 'approve');
  assert.equal(await killed.exited, 137, killed.stderr);

  const forwarded = gate(`process.on('SIGTERM', () => process.exit(9)); require('fs').writeFileSync(${JSON.stringify(ready)}, ''); setInterval(() => {}, 1000)`);
  answer(await nextCard(), 'approve');
  while (!fs.existsSync(ready)) await new Promise((r) => setTimeout(r, 50));
  forwarded.child.kill('SIGTERM');
  assert.equal(await forwarded.exited, 9, forwarded.stderr);
});
