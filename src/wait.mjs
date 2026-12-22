import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../bin/cli.mjs', import.meta.url));

export const quote = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

// create_card の戻り値に付ける、回答を待つコマンド。エージェントがバックグラウンドで実行する
export function waitCommandFor({ cardId, dataDir }) {
  return [quote(process.execPath), quote(CLI), 'wait', '--card', quote(cardId), '--data-dir', quote(path.resolve(dataDir))].join(' ');
}

// カードが回答待ちでなくなるまで待つ。回答・保留・差し戻し・クローズのどれでも返る
export async function waitForCard({ store, cardId, timeoutMs, intervalMs = 2000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now }) {
  const until = now() + timeoutMs;
  for (;;) {
    const card = store.getCard(cardId);
    // 答え直している途中は、確定するまで待つ
    if (card.status !== 'open' && !card.verdict?.changing) {
      return { done: true, card_id: card.id, rev: card.rev, status: card.status, verdict: card.verdict };
    }
    if (now() >= until) return { done: false, card_id: card.id, rev: card.rev, status: card.status };
    await sleep(Math.min(intervalMs, Math.max(0, until - now())));
  }
}
