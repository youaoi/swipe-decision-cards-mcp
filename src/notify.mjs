// ntfy への通知（開くリンクのみ）。urgent は即時、normal は次のまとめ時刻、low は送らない。

// playwright-mcp-dualhead の src/remote-tunnel.mjs と同じ方式
export function encodeRfc2047Header(value) {
  const clean = String(value || '').replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

export function nextDigestTime(hours, from = new Date()) {
  if (!hours.length) return null;
  for (let day = 0; day < 2; day += 1) {
    for (const hour of hours) {
      const at = new Date(from);
      at.setDate(at.getDate() + day);
      at.setHours(hour, 0, 0, 0);
      if (at > from) return at.getTime();
    }
  }
  return null;
}

export function createNotifier({ store, ntfyUrl, webUrl, fetchImpl = fetch, log = console.error }) {
  async function send({ title, message, url }) {
    const res = await fetchImpl(ntfyUrl, {
      method: 'POST',
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        Title: encodeRfc2047Header(title),
        ...(url ? { Click: url } : {}),
      },
      body: message,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`ntfy HTTP ${res.status}`);
  }

  function schedule(card) {
    if (!ntfyUrl || card.urgency === 'low') return;
    const due = card.urgency === 'urgent'
      ? Date.now()
      : nextDigestTime(store.getProject(card.project).digest_hours);
    if (due === null) return;
    store.enqueue(card.id, card.rev, due);
    if (card.urgency === 'urgent') void flush();
  }

  let running = false;
  let again = false;
  async function flush() {
    if (!ntfyUrl) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      const due = store.dueNotifications();
      const pending = [];
      for (const item of due) {
        const card = store.getCard(item.card_id);
        // 回答済み・更新済みのカードは知らせない
        if (card.status !== 'open' || card.rev !== item.rev) store.markNotified(item.id);
        else pending.push({ item, card, project: store.getProject(card.project) });
      }
      const urgent = pending.filter((p) => p.card.urgency === 'urgent');
      const digest = pending.filter((p) => p.card.urgency !== 'urgent');
      const batches = urgent.map((p) => [p]).concat(digest.length ? [digest] : []);
      for (const batch of batches) {
        const [first] = batch;
        const single = batch.length === 1;
        try {
          await send({
            title: single
              ? `${first.project.emoji} ${first.project.name}: ${first.card.title}`
              : `判断待ちが${batch.length}件あります`,
            message: single
              ? first.card.question
              : batch.map((p) => `${p.project.emoji} ${p.card.title}`).join('\n'),
            url: webUrl ? `${webUrl}/${single ? `#card=${first.card.id}` : ''}` : '',
          });
          for (const p of batch) store.markNotified(p.item.id);
        } catch (error) {
          log(`[swipe-decision-cards] 通知に失敗: ${error.message}`);
          for (const p of batch) store.retryNotification(p.item.id, error.message);
        }
      }
    } catch (error) {
      // 定期処理から呼ぶので、例外でプロセスを落とさない
      log(`[swipe-decision-cards] 通知の処理に失敗: ${error.message}`);
    } finally {
      running = false;
    }
    if (again) {
      again = false;
      await flush();
    }
  }

  return { schedule, flush };
}
