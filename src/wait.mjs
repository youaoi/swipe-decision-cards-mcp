import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { fail } from './errors.mjs';

const CLI = fileURLToPath(new URL('../bin/cli.mjs', import.meta.url));

export const MAX_WAIT_CARDS = 20;
export const WAIT_MODES = ['all', 'any'];
export const WAIT_COMMAND_FORMATS = ['path', 'npx', 'name'];
// 同じミリ秒や、書き込み途中の回答を落とさないための余裕
const CURSOR_MARGIN_MS = 1000;

export const quote = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

// 作成の戻り値に付ける、回答を待つコマンド。エージェントがバックグラウンドで実行する。
// npx と name は、このコンピューターのパスを出さない（データの場所や接続先は、実行する側の環境変数で指定する）
export function waitCommandFor({ cardIds, dataDir, format = 'path', version }) {
  const args = ['wait', ...cardIds.flatMap((id) => ['--card', quote(id)])];
  if (format === 'npx') return ['npx', '-y', `swipe-decision-cards-mcp@${version}`, ...args].join(' ');
  if (format === 'name') return ['swipe-decision-cards-mcp', ...args].join(' ');
  return [quote(process.execPath), quote(CLI), ...args, '--data-dir', quote(path.resolve(dataDir))].join(' ');
}

// 待つ対象の指定を確かめる。CLI と GET /wait で共通
export function waitQuery({ cardIds = [], mode, project, since, idle }) {
  const ids = [...new Set(cardIds)];
  if (Boolean(ids.length) === (project !== undefined)) fail('error.waitTarget');
  if (project !== undefined) {
    // 手が空いた知らせは、待つカードが決まっているときだけ
    if (mode !== undefined || idle) fail('error.waitTarget');
    if (since === undefined) return { project };
    if (!/^\d{1,15}$/.test(String(since))) fail('error.waitSince');
    return { project, since: Number(since) };
  }
  if (since !== undefined) fail('error.waitTarget');
  if (ids.length > MAX_WAIT_CARDS) fail('error.waitCards', { max: MAX_WAIT_CARDS });
  if (mode !== undefined && !WAIT_MODES.includes(mode)) fail('error.oneOf', { name: 'mode', allowed: WAIT_MODES.join(' / ') });
  return { cardIds: ids, mode: mode ?? 'all', ...(idle ? { idle: true } : {}) };
}

// 答え直している途中は、確定するまで待つ
const isWaiting = (card) => card.status === 'open' || Boolean(card.verdict?.changing);

const resolved = (card) => ({
  card_id: card.id, rev: card.rev, status: card.status, verdict: card.verdict, asker: card.asker, title: card.title,
});

// 1回だけ調べる。done は「回答待ちでなくなった」であって、承認ではない。
// カード指定：cards は回答待ちでなくなったもの、pending は残りの id（pending_cards はその版と状態）。
// プロジェクト指定：since より後に確定した回答・保留・差し戻し（クローズは数えない）。cursor は次の since
export function checkWait(store, query) {
  if (query.project !== undefined) {
    const since = query.since ?? store.now();
    const now = store.now();
    let until = now - CURSOR_MARGIN_MS;
    const found = [];
    // カードごとの一番新しい回答の順。余裕の時間内の回答があるカードは、次の回にする
    for (const { card, effective_at: at } of store.answeredSince(query.project, since, now)) {
      if (at > until) break;
      // 答え直し中のカードの手前で区切る。それより後は次の回にして、同じ回答を繰り返し返さない。
      // 取り消されたら前の回答を拾えるように、cursor もその手前に止める
      if (card.verdict?.changing) {
        until = at - 1;
        break;
      }
      // 回答した後に閉じたカードは返す。回答のないクローズは数えない
      if (card.verdict) found.push({ card, at });
    }
    const cards = found.filter(({ at }) => at <= until).map(({ card }) => resolved(card));
    return { done: cards.length > 0, project: query.project, cards, cursor: Math.max(since, until) };
  }
  const all = query.cardIds.map((id) => store.getCard(id));
  const waiting = all.filter(isWaiting);
  const cards = all.filter((card) => !isWaiting(card)).map(resolved);
  const mode = query.mode ?? 'all';
  return {
    done: mode === 'any' ? cards.length > 0 : waiting.length === 0,
    mode,
    cards,
    pending: waiting.map((card) => card.id),
    pending_cards: waiting.map((card) => ({ card_id: card.id, rev: card.rev, status: card.status })),
  };
}

// 繰り返し調べる関数。プロジェクトを待つときは、調べ終えた分を次から読まない
export function createCheck(store, query) {
  let current = query;
  return () => {
    const result = checkWait(store, current);
    if (result.cursor !== undefined) current = { ...current, since: result.cursor };
    return result;
  };
}

// done になるか、時間切れか、中断まで、check を繰り返す。中断した後は check を呼ばない
export async function waitFor({ check, timeoutMs, intervalMs = 2000, sleep, now = Date.now, signal }) {
  const pause = sleep ?? ((ms) => delay(ms, undefined, { signal }).catch(() => {}));
  const until = now() + timeoutMs;
  for (;;) {
    const result = await check();
    if (result.done || now() >= until || signal?.aborted) return result;
    await pause(Math.min(intervalMs, Math.max(0, until - now())));
    if (signal?.aborted) return result;
  }
}

// 1枚だけを待つときの結果の形
export function singleResult({ done, cards, pending_cards: waiting }) {
  if (!done) return { done, ...waiting[0] };
  const { card_id, rev, status, verdict } = cards[0];
  return { done, card_id, rev, status, verdict };
}

// カードが回答待ちでなくなるまで待つ。回答・保留・差し戻し・クローズのどれでも返る
export async function waitForCard({ store, cardId, ...options }) {
  return waitFor({
    ...options,
    check: () => {
      const card = store.getCard(cardId);
      const base = { done: !isWaiting(card), card_id: card.id, rev: card.rev, status: card.status };
      return base.done ? { ...base, verdict: card.verdict } : base;
    },
  });
}
