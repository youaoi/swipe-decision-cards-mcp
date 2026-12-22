// 回答が確定したことを、起動設定で決めた送り先へ知らせる（Standard Webhooks の形式）。
// 本文は ID と状態だけ。承認か否認かは、受け取る側が get_card で読む
import crypto from 'node:crypto';
import { LOOPBACK } from './client.mjs';
import { HOLD_REASONS } from './rules.mjs';

const MAX_AGE_MS = 24 * 3600_000;

// 閉じた後に送るときのために、状態は回答から決める
const statusOf = ({ decision, reasons }) => {
  if (decision !== 'other') return 'answered';
  return reasons.some((r) => HOLD_REASONS.includes(r)) ? 'hold' : 'returned';
};

// 両方そろうときだけ有効。不正な値では起動しない（URL と秘密の値は、エラーに出さない）
export function checkWebhook({ url, secret } = {}) {
  if (!url && !secret) return null;
  if (!url || !secret) throw new Error('Not starting: the answer webhook needs both the URL and CARDS_ANSWER_WEBHOOK_SECRET');
  const target = URL.parse(url);
  const allowed = target && (target.protocol === 'https:' || (target.protocol === 'http:' && LOOPBACK.has(target.hostname)));
  if (!allowed || target.username || target.password) {
    throw new Error('Not starting: the answer webhook URL must be https (or http on this computer) without a user name or password');
  }
  const encoded = /^whsec_([A-Za-z0-9+/]+={0,2})$/.exec(secret)?.[1] ?? '';
  const key = Buffer.from(encoded, 'base64');
  if (key.toString('base64').replace(/=+$/, '') !== encoded.replace(/=+$/, '') || key.length < 24 || key.length > 64) {
    throw new Error('Not starting: CARDS_ANSWER_WEBHOOK_SECRET must be whsec_ followed by the base64 of 24 to 64 bytes');
  }
  return { url: target.href, key };
}

export const signWebhook = (key, id, timestamp, body) =>
  `v1,${crypto.createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`;

export function createAnswerWebhook({ store, url, key, fetchImpl = fetch, now = () => Date.now(), log = console.error }) {
  const abort = new AbortController();
  const timers = new Set();
  let running = null;
  let again = false;

  async function send(event, body) {
    // 再送でも id は同じで、時刻と署名は作り直す
    const timestamp = Math.floor(now() / 1000);
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'webhook-id': event.id,
        'webhook-timestamp': String(timestamp),
        'webhook-signature': signWebhook(key, event.id, timestamp, body),
      },
      body,
      redirect: 'error',
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]),
    });
    // 応答の本文は読まない
    await res.body?.cancel();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  }

  async function deliver(event) {
    // 送る直前の内容で確かめる。取り消し、答え直し、内容の更新は送らない。
    // 確定前に閉じた分は、閉じたときに外している
    let card;
    try {
      card = store.getCard(event.card_id);
    } catch {
      return store.markAnswerEvent(event.id, 'skipped');
    }
    const { verdict } = card;
    // 答え直している途中は、確定か取り消しを待つ
    if (verdict?.changing && card.status !== 'closed') return store.postponeAnswerEvent(event.id, now() + 5000);
    if (card.rev !== event.rev || verdict?.response_id !== event.response_id) {
      return store.markAnswerEvent(event.id, 'skipped');
    }
    const body = JSON.stringify({
      type: 'card.answered',
      timestamp: verdict.answered_at,
      data: { card_id: card.id, project: card.project, rev: card.rev, response_id: event.response_id, status: statusOf(verdict) },
    });
    try {
      await send(event, body);
    } catch (error) {
      if (abort.signal.aborted) return undefined;
      // 送り先の URL が混ざらないように、状態コードか種類だけを残す
      const reason = /^HTTP \d+$/.test(error.message) ? error.message : error.name;
      log(`[swipe-decision-cards] answer webhook failed: ${reason}`);
      return store.retryAnswerEvent(event.id, reason);
    }
    if (abort.signal.aborted) return undefined;
    return store.markAnswerEvent(event.id);
  }

  async function run() {
    do {
      again = false;
      for (const event of store.dueAnswerEvents()) {
        if (abort.signal.aborted) return;
        await deliver(event);
      }
    } while (again && !abort.signal.aborted);
  }

  // 同時に2つ動かさない
  function flush() {
    if (abort.signal.aborted) return Promise.resolve();
    if (running) {
      again = true;
      return running;
    }
    running = run()
      .catch((error) => log(`[swipe-decision-cards] answer webhook failed: ${error.message}`))
      .finally(() => { running = null; });
    return running;
  }

  // 回答の取り消しができる間は送らない。定期処理は予備
  store.subscribe((cardId) => {
    const dueAt = store.queueAnswerEvent(cardId);
    if (dueAt === null) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      void flush();
    }, Math.max(0, dueAt - now()) + 10);
    timer.unref();
    timers.add(timer);
  });
  store.expireAnswerEvents(now() - MAX_AGE_MS);

  return {
    flush,
    async close() {
      abort.abort();
      for (const timer of timers) clearTimeout(timer);
      await running;
    },
  };
}
