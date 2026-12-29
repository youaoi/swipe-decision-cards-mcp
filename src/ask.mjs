// ask と gate：シェルからカードを作り、答えを終了コードで受け取る。
// カードは必ず動作中のサーバー経由で作る。ここからは回答を作れない
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { callTool, connect, createCards, waitRemote } from './client.mjs';
import { limitsFor } from './rules.mjs';
import { quote } from './wait.mjs';
import { visible } from './web/danger.js';
import { translator } from './web/i18n.js';
import { COMMAND_MAX } from './web/kinds.js';

export const ASK_EXIT = { approved: 0, error: 1, timeout: 2, rejected: 3, conditions: 4, held: 5, changed: 6 };
export const GATE_EXIT = { timeout: 124, notRun: 125, cannotRun: 126, notFound: 127 };

// ---- ask ----

// 待った結果から終了コードを決める。条件付きの承認は、`if ask …` で条件を見落とさないように 0 と分ける
export function exitCodeFor(result, rev) {
  if (result.rev !== rev || result.status === 'closed') return ASK_EXIT.changed;
  if (!result.done) return ASK_EXIT.timeout;
  if (result.status === 'hold' || result.status === 'returned') return ASK_EXIT.held;
  if (result.status !== 'answered') return ASK_EXIT.error;
  if (result.verdict?.approved === false) return ASK_EXIT.rejected;
  if (result.verdict?.approved !== true) return ASK_EXIT.error;
  return result.verdict.has_conditions === false ? ASK_EXIT.approved : ASK_EXIT.conditions;
}

// サーバーに接続して、カードを作れる状態か確かめる
async function prepare({ url, apiKeyFile, project }) {
  const conn = connect({ url, apiKeyFile });
  const info = await callTool(conn, 'get_project', { project });
  const t = translator(info.language.code);
  if (info.project.paused) throw new Error(t('cli.ask.paused', { project }));
  // 端末がないと誰も回答できないので、待たずに終わる
  if (info.setup_notice) throw new Error(info.setup_notice);
  return { conn, info, t };
}

async function createCard(conn, info, card) {
  const { cards } = await createCards(conn, {
    project: info.project.slug, guidelines_rev: info.project.guidelines_rev, asker: card.asker, cards: [card],
  });
  return cards[0];
}

// 版が変わったら（内容の差し替え）、回答を待たずに返る
async function waitAnswer(conn, { card_id: cardId, rev }, options) {
  const result = await waitRemote(conn, { cardIds: [cardId] }, {
    ...options,
    stopWhen: (r) => r.pending_cards?.[0] !== undefined && r.pending_cards[0].rev !== rev,
  });
  if (result.cards[0]) {
    const { card_id, rev: current, status, verdict } = result.cards[0];
    return { done: true, card_id, rev: current, status, verdict };
  }
  return { done: false, ...result.pending_cards[0] };
}

export function askCard(values, t) {
  const options = (values.option ?? []).map((item) => {
    const at = item.indexOf('=');
    if (at < 1) throw new Error('--option must be value=label');
    return { value: item.slice(0, at), label: item.slice(at + 1) };
  });
  return {
    asker: values.asker ?? 'ask',
    title: values.title,
    question: values.question,
    supplement: values.supplement,
    kind: options.length ? 'choice' : 'yesno',
    yes_label: values.yes,
    no_label: values.no,
    yes_reason: values['yes-reason'] ?? t('ask.yesReason'),
    ...(options.length ? { options, predicted: values.predicted, multi: Boolean(values.multi) } : {}),
    risk: values.risk,
    urgency: values.urgency,
    tag: values.tag,
    blocking: true,
  };
}

// stdout には結果の JSON を1行だけ出す
export async function runAsk(values, { url, apiKeyFile, timeoutMs }) {
  try {
    const { conn, info, t } = await prepare({ url, apiKeyFile, project: values.project });
    const created = await createCard(conn, info, askCard(values, t));
    console.error(t('cli.ask.waiting', { id: created.card_id, url: created.url ?? '' }));
    const result = await waitAnswer(conn, created, { timeoutMs });
    console.log(JSON.stringify(result));
    process.exitCode = exitCodeFor(result, created.rev);
  } catch (error) {
    console.error(error.message);
    process.exitCode = ASK_EXIT.error;
  }
}

// ---- gate ----

// 1行で見せる値は、改行とタブも番号にする（偽の行を作れないように）
const oneLine = (text) => visible(text).replace(/[\n\t]/g, (c) => (c === '\n' ? '⟨U+000A⟩' : '⟨U+0009⟩'));

const PLAIN = /^[A-Za-z0-9_@%+=:,./-]+$/;

// カードに載せるコマンド。原文のまま、引数の区切りがわかるように引用符で囲む。
// 見えない文字は置き換えず、回答画面が印を付けて見せる。実行には使わない（実行は file と argv）
export const displayCommand = (argv) => argv.map((arg) => (PLAIN.test(arg) ? arg : quote(arg))).join(' ');

const exitError = (message, exitCode) => Object.assign(new Error(message), { exitCode });

// PATH から絶対パスを決める。表示したパスをそのまま起動する（symlink は解決しない）
export function resolveCommand(name, { cwd = process.cwd(), pathEnv = process.env.PATH ?? '' } = {}) {
  const candidates = name.includes('/') ? [path.resolve(cwd, name)] : pathEnv.split(path.delimiter).map((dir) => path.resolve(cwd, dir, name));
  let found = false;
  for (const file of name ? candidates : []) {
    try {
      if (!fs.statSync(file).isFile()) {
        found ||= name.includes('/');
        continue;
      }
      found = true;
      fs.accessSync(file, fs.constants.X_OK);
      return file;
    } catch {
      // 次の候補
    }
  }
  throw exitError(`${found ? 'Cannot execute' : 'Command not found'}: ${oneLine(name)}`, found ? GATE_EXIT.cannotRun : GATE_EXIT.notFound);
}

// gate のカードはここで組み立てる。質問文は固定で、呼び出し側は変えられない
// gate を動かしたコンピューターの時刻で、時差を付けて書く
export function localTime(iso) {
  const date = new Date(iso);
  const offset = -date.getTimezoneOffset();
  const two = (n) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  const local = new Date(date.getTime() + offset * 60_000).toISOString().slice(0, 16).replace('T', ' ');
  return `${local} (UTC${offset < 0 ? '-' : '+'}${two(offset / 60)}:${two(offset % 60)})`;
}

export function buildGateCard({ t, limits, argv, file, cwd, host, dueAt, title, supplement, urgency = 'urgent' }) {
  // 全部を見せられないコマンドは承認させない。切らずに断る
  const command = displayCommand(argv);
  if ([...command].length > COMMAND_MAX) throw new Error(t('cli.gate.tooLong', { max: COMMAND_MAX }));
  // サーバーは cwd の前後の空白を落とすので、表示が実際とずれる
  if (cwd !== cwd.trim() || [...cwd].length > 500) throw new Error(t('cli.gate.badCwd', { max: 500 }));
  const details = [
    t('gate.file', { file: oneLine(file) }),
    t('gate.host', { host: oneLine(host) }),
    t('gate.due', { at: localTime(dueAt) }),
    ...(supplement?.trim() ? ['', t('gate.caller'), visible(supplement.replace(/\r\n/g, '\n')).trim()] : []),
  ].join('\n');
  if ([...details].length > limits.supplement) throw new Error(t('cli.gate.supplementTooLong', { max: limits.supplement }));
  return {
    asker: 'gate',
    title: title?.trim() ? oneLine(title.trim()) : t('gate.title'),
    question: t('gate.question'),
    supplement: details,
    kind: 'command',
    command,
    cwd,
    risk: 'high',
    urgency,
    blocking: true,
    yes_label: t('gate.yes'),
    no_label: t('gate.no'),
    yes_reason: t('gate.yesReason'),
    due_at: dueAt,
  };
}

// 実行してよいかを決める。null なら実行してよい。そうでなければ、実行しない理由。
// sent は送った内容と、作成時の rev
export function gateVerdict(card, sent, now) {
  if (card.status === 'closed') return 'closed';
  if (card.rev !== sent.rev) return 'changed';
  if (['kind', 'risk', 'question', 'supplement', 'command', 'cwd'].some((key) => card[key] !== sent[key])) return 'changed';
  // reopen: false の返事は rev を上げずに説明を足せる
  if (!Array.isArray(card.messages) || card.messages.length) return 'message';
  if (card.status !== 'answered') return card.status;
  const { verdict } = card;
  if (verdict?.approved !== true) return 'rejected';
  if (verdict.has_conditions !== false) return 'conditions';
  if (verdict.changing) return 'changing';
  if (verdict.answered_rev !== sent.rev) return 'changed';
  // 実時計で比べる（スリープから戻った後の古い承認では動かさない）
  if (!(now <= Date.parse(sent.due_at))) return 'expired';
  return null;
}

// 標準入出力はコマンドにそのまま渡す。戻り値はコマンドの終了コード（シグナルは 128+n）
function execute(file, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { shell: false, stdio: 'inherit' });
    // 端末の Ctrl-C は子にも届くので、gate は先に終わらない。SIGTERM と SIGHUP は子に渡す
    const forward = (signal) => child.kill(signal);
    const handlers = { SIGINT: () => {}, SIGTERM: forward, SIGHUP: forward };
    for (const [signal, handler] of Object.entries(handlers)) process.on(signal, handler);
    const done = () => {
      for (const [signal, handler] of Object.entries(handlers)) process.off(signal, handler);
    };
    child.on('error', (error) => {
      done();
      reject(error);
    });
    child.on('exit', (code, signal) => {
      done();
      resolve(signal ? 128 + os.constants.signals[signal] : code);
    });
  });
}

// 実行しないときは、理由を stderr の最後の1行に JSON で出す（コマンド自身の終了コードと区別するため）
function refuse(exitCode, reason, cardId = null) {
  console.error(JSON.stringify({ gate: 'swipe-decision-cards', ran: false, reason, card_id: cardId }));
  process.exitCode = exitCode;
}

export async function runGate(values, argv, { url, apiKeyFile, timeoutMs }) {
  const abort = new AbortController();
  const stop = () => abort.abort();
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  let conn;
  let t;
  let created;
  // 実行しないまま終わったカードは閉じる（後から承認されて、実行されたと誤解されないように）。
  // 人が先に終わらせたカードも閉じ直す（そのままだと、画面から戻して承認できる）
  const close = async (reason) => {
    if (!created) return;
    try {
      await callTool(conn, 'update_card', { card_id: created.card_id, close_reason: t('gate.closeReason', { reason }) });
    } catch (error) {
      console.error(t('cli.gate.closeFailed', { id: created.card_id, message: error.message }));
    }
  };
  const give = async (reason, exitCode = GATE_EXIT.notRun) => {
    await close(reason);
    if (t) console.error(t('cli.gate.notRun'));
    refuse(exitCode, reason, created?.card_id);
  };
  try {
    const file = resolveCommand(argv[0]);
    const prepared = await prepare({ url, apiKeyFile, project: values.project });
    ({ conn, t } = prepared);
    for (const signal of signals) process.on(signal, stop);
    const due = Date.now() + timeoutMs;
    const card = buildGateCard({
      // get_project は補足の上限を返さないので、同じ表から引く
      t, limits: limitsFor(prepared.info.language.code), argv, file, cwd: process.cwd(), host: os.hostname(),
      dueAt: new Date(due).toISOString(), title: values.title, supplement: values.supplement, urgency: values.urgency,
    });
    if (abort.signal.aborted) return await give('interrupted');
    created = await createCard(conn, prepared.info, card);
    const sent = { ...card, rev: created.rev };
    console.error(t('cli.ask.waiting', { id: created.card_id, url: created.url ?? '' }));
    const result = await waitAnswer(conn, created, { timeoutMs: Math.max(0, due - Date.now()), signal: abort.signal });
    if (!result.done && result.rev === created.rev) return await give('timeout', GATE_EXIT.timeout);
    // 起動の直前に読み直す
    const latest = await callTool(conn, 'get_card', { card_id: created.card_id });
    if (abort.signal.aborted) return await give('interrupted');
    const reason = gateVerdict(latest, sent, Date.now());
    if (reason) return await give(reason, reason === 'expired' ? GATE_EXIT.timeout : GATE_EXIT.notRun);
    for (const signal of signals) process.off(signal, stop);
    try {
      process.exitCode = await execute(file, argv.slice(1));
    } catch (error) {
      console.error(error.message);
      await give('spawn', GATE_EXIT.cannotRun);
    }
  } catch (error) {
    if (abort.signal.aborted) return await give('interrupted');
    console.error(error.message);
    await give('error', error.exitCode ?? GATE_EXIT.notRun);
  } finally {
    for (const signal of signals) process.off(signal, stop);
  }
}
