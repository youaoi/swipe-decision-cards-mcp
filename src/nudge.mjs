// 回答したのに AI がまだ読んでいないカードを、T3 Code のスレッドに知らせる。
// 起動オプションで t3 コマンドを指定したときだけ有効。シェルは通さず、本文は固定で、カード ID しか入れない
import { execFile } from 'node:child_process';
import { translator } from './web/i18n.js';

export const NUDGE_COOLDOWN_MS = 10 * 60_000;
export const MAX_NUDGE_CARDS = 100;

export const runFile = (command, args, { timeout = 30_000 } = {}) => new Promise((resolve, reject) => {
  execFile(command, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
    if (error) reject(error);
    else resolve(stdout);
  });
});

// 同時に動かす t3 の数
const PARALLEL = 4;

// カードを作るときに、宛先のスレッドがないことだけを見分ける。T3 が停止中などで確かめられないときは、
// カードを作れるように false を返す。形の悪い ID は、t3 に渡さず保存の検査に任せる
export function createThreadCheck({ command, run = runFile }) {
  return async (thread) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:%-]{0,299}$/.test(thread)) return false;
    try {
      await run(command, ['thread', 'show', '--json', '--messages', '0', thread], { timeout: 10_000 });
      return false;
    } catch (error) {
      return /is no longer available/.test(error.message);
    }
  };
}

export function createNudger({ store, command, run = runFile, log = console.error }) {
  let busy = false;

  // スレッドが質問や承認を待っていると、送った文がその答えになるので、送らない。
  // 状態が読み取れないときも送らない
  async function blocked(thread) {
    const shown = JSON.parse(await run(command, ['thread', 'show', '--json', '--messages', '0', thread]))?.thread;
    if (typeof shown?.archived !== 'boolean' || typeof shown.pendingRequestCount !== 'number') {
      throw new Error('unexpected output of "t3 thread show"');
    }
    if (shown.archived) return 'archived';
    return shown.pendingRequestCount > 0 ? 'waiting' : null;
  }

  async function sendAll(cards, signal) {
    const sent = [];
    const skipped = [];
    const threads = new Map();
    // 送る前に、待たずにまとめて予約する。権限の確認の間に読まれたり変わったりするので、ここで読み直す
    for (const { id, verdict } of cards) {
      try {
        const card = store.getCard(id, 'human');
        // 待っている間に別の回答に変わったものは、頼まれた回答ではない
        if (!card.t3_thread || !card.receipt?.unread || card.receipt.ready_at || card.verdict.response_id !== verdict?.response_id) {
          skipped.push({ card_id: id, reason: 'not_target' });
          continue;
        }
        const reservation = store.reserveNudge(id, card.verdict.response_id, NUDGE_COOLDOWN_MS);
        if (!reservation) {
          skipped.push({ card_id: id, reason: 'cooldown' });
          continue;
        }
        if (!threads.has(card.t3_thread)) threads.set(card.t3_thread, []);
        threads.get(card.t3_thread).push({ id, reservation });
      } catch (error) {
        // 1枚を読めなくても、ほかのカードは送る
        log(`[swipe-decision-cards] cannot notify about ${id}: ${error.message}`);
        skipped.push({ card_id: id, reason: 'failed' });
      }
    }

    async function send([thread, list]) {
      let reason = null;
      try {
        // 止め始めたら、残りのスレッドには送らず、予約を戻す
        reason = signal?.aborted ? 'stopped' : await blocked(thread);
        if (!reason && signal?.aborted) reason = 'stopped';
        if (!reason) {
          const message = translator(store.language())('nudge.message', { ids: list.map((c) => c.id).join(', ') });
          await run(command, ['thread', 'send', thread, message]);
        }
      } catch (error) {
        log(`[swipe-decision-cards] cannot notify a T3 thread: ${error.message}`);
        reason = 'failed';
      }
      for (const { id, reservation } of list) {
        if (!reason) sent.push(id);
        else {
          skipped.push({ card_id: id, reason });
          try {
            reservation.release();
          } catch (error) {
            log(`[swipe-decision-cards] cannot release a notification: ${error.message}`);
          }
        }
      }
    }

    const queue = [...threads];
    await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
      while (queue.length) await send(queue.shift());
    }));
    return { sent, skipped };
  }

  // cards は、呼び出し側で閲覧できることを確かめたもの。送っている間の次の依頼は受けない（連打で t3 を増やさない）
  async function notify(cards, { signal } = {}) {
    if (busy) return { sent: [], skipped: cards.map((card) => ({ card_id: card.id, reason: 'busy' })) };
    busy = true;
    try {
      return await sendAll(cards, signal);
    } finally {
      busy = false;
    }
  }

  return { notify };
}
