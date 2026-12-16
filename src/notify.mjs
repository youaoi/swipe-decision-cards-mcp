// ntfy・Slack・Discord への通知（開くリンクのみ）。urgent は即時、normal は一定間隔でまとめて、low は送らない。
import { fail } from './errors.mjs';
import { translator } from './web/i18n.js';

// ヘッダーに ASCII 以外を入れるときは RFC 2047（Base64）で表す
export function encodeRfc2047Header(value) {
  const clean = String(value || '').replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

const DISCORD_LIMIT = 2000;

// カードの文は AI が書くので、Slack のメンションやリンク記法、Discord の偽装リンクにならないようにする
const slackText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const discordText = (s) => String(s).replace(/\]\(/g, ']​(');

const jsonRequest = (body) => ({ headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// 送る形式は通知先の URL で決める。Slack と Discord は専用の形、?format=json は汎用の JSON、ほかは ntfy
export function notifyRequest(target, { title, message, url }) {
  const { hostname, searchParams } = new URL(target);
  // 本文に URL がある場合は、二重に付けない
  const link = url && !message.includes(url) ? `\n${url}` : '';
  if (hostname === 'hooks.slack.com') {
    return jsonRequest({ text: `*${slackText(title)}*\n${slackText(message)}${link}` });
  }
  if (/(^|\.)discord(app)?\.com$/.test(hostname)) {
    let head = `**${discordText(title)}**\n${discordText(message)}`;
    // 上限を超えると送れないので、本文を切ってリンクは残す
    const room = DISCORD_LIMIT - link.length;
    if (head.length > room) head = `${head.slice(0, room - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
    return jsonRequest({ content: head + link, allowed_mentions: { parse: [] } });
  }
  if (searchParams.get('format') === 'json') {
    const text = `${title}\n${message}${link}`;
    return jsonRequest({ title, message, url, text, content: text });
  }
  return {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      Title: encodeRfc2047Header(title),
      ...(url ? { Click: url } : {}),
    },
    body: message,
  };
}

const DAY = 24 * 60;
const TEST_COOLDOWN = 10_000;

// 0時 offset 分から数えて minutes 分ごとの区切り（30分・10分なら毎時 10分 と 40分）
export function nextDigestTime(minutes, from = new Date(), offset = 0) {
  const base = offset % minutes;
  const elapsed = from.getHours() * 60 + from.getMinutes();
  const next = base + (Math.floor((elapsed - base) / minutes) + 1) * minutes;
  const at = new Date(from);
  // 日をまたぐ場合は、翌日の最初の区切りに送る
  at.setHours(0, next >= DAY ? DAY + base : next, 0, 0);
  return at.getTime();
}

// 通知しない時間帯の中なら、明ける時刻を返す（日をまたぐ指定にも対応する）
export function quietUntil({ quiet_start: start, quiet_end: end }, from = new Date()) {
  if (!start || !end) return null;
  const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
  const [s, e, t] = [minutes(start), minutes(end), from.getHours() * 60 + from.getMinutes()];
  const quiet = s < e ? t >= s && t < e : t >= s || t < e;
  if (!quiet) return null;
  const at = new Date(from);
  at.setHours(0, t < e ? e : DAY + e, 0, 0);
  return at.getTime();
}

export function createNotifier({ store, ntfyUrl, webUrl, fetchImpl = fetch, now = () => Date.now(), log = console.error }) {
  const t = (key, params) => translator(store.language())(key, params);

  async function send(notification) {
    const res = await fetchImpl(ntfyUrl, {
      method: 'POST',
      ...notifyRequest(ntfyUrl, notification),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`notification HTTP ${res.status}`);
  }

  // 一時停止中や、その種類の通知がオフのプロジェクトは知らせない
  const muted = (project, urgency) =>
    project.paused || !(urgency === 'urgent' ? project.notify_urgent : project.notify_normal);
  const digestTime = (project) => nextDigestTime(project.digest_minutes, new Date(now()), project.digest_offset);

  function schedule(card) {
    if (!ntfyUrl || card.urgency === 'low') return;
    const project = store.getProject(card.project);
    if (muted(project, card.urgency)) return;
    store.enqueue(card.id, card.rev, card.urgency === 'urgent' ? now() : digestTime(project));
    if (card.urgency === 'urgent') void flush();
  }

  // まとめ通知の時刻を計算し直す。slug があれば、そのプロジェクトの間隔か「毎時何分」が変わった場合。
  // なければ時間帯の変更で、今の予定より遅くしない
  function reschedule(slug) {
    for (const item of store.pendingNotifications()) {
      const card = store.getCard(item.card_id);
      // 急ぎ、再送中、送る時刻を過ぎて次の処理を待つ分は動かさない
      if (card.urgency === 'urgent' || item.attempts || item.due_at <= now()) continue;
      if (slug && card.project !== slug) continue;
      const next = digestTime(store.getProject(card.project));
      store.postpone(item.id, slug ? next : Math.min(item.due_at, next));
    }
  }

  let lastTest = -TEST_COOLDOWN;
  async function test() {
    if (!ntfyUrl) fail('error.notifyNotConfigured');
    if (now() - lastTest < TEST_COOLDOWN) fail('error.testCooldown', {}, 429);
    lastTest = now();
    try {
      await send({ title: t('notify.testTitle'), message: t('notify.testBody'), url: webUrl ? `${webUrl}/` : '' });
    } catch (error) {
      log(`[swipe-decision-cards] test notification failed: ${error.message}`);
      fail('error.notifyFailed', {}, 502);
    }
    return { sent: true };
  }

  // 認証の操作と変更リクエストは、通知の停止に関係なく送る
  async function sendNotices() {
    for (const notice of store.dueNotices()) {
      // 通知先を後から設定した場合に、古いお知らせをまとめて送らない
      if (now() - Date.parse(notice.at) > DAY * 60_000) {
        store.markNotice(notice.id);
        continue;
      }
      let message = t(`notice.${notice.kind}`, notice.params);
      let title = t('appName');
      if (notice.kind === 'change') {
        const { project, field } = notice.params;
        const found = project && store.listProjects().find((p) => p.slug === project);
        title = message;
        message = `${found ? `${found.emoji} ${found.name}: ` : ''}${t(`change.field.${field}`)}`;
      }
      // コードは載せない。別の端末で開く URL だけを添える
      if (notice.kind === 'auth.code' && webUrl?.startsWith('https:')) message = `${message}\n${t('notify.otherDevice')}\n${webUrl}/`;
      try {
        await send({ title, message, url: webUrl ? `${webUrl}/${notice.kind === 'change' ? '#requests' : ''}` : '' });
        store.markNotice(notice.id);
      } catch (error) {
        log(`[swipe-decision-cards] notification failed: ${error.message}`);
        store.retryNotice(notice.id, error.message);
      }
    }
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
      await sendNotices();
      const due = store.dueNotifications();
      const pending = [];
      for (const item of due) {
        const card = store.getCard(item.card_id);
        // 回答済み・更新済みのカードは知らせない
        if (card.status !== 'open' || card.rev !== item.rev) {
          store.markNotified(item.id);
          continue;
        }
        const project = store.getProject(card.project);
        const until = card.urgency === 'urgent' ? null : quietUntil(store.getSettings(), new Date(now()));
        if (muted(project, card.urgency)) store.markNotified(item.id);
        else if (until) store.postpone(item.id, until);
        else pending.push({ item, card, project });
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
              : t('notify.digestTitle', { count: batch.length }),
            message: single
              ? first.card.question
              : batch.map((p) => `${p.project.emoji} ${p.card.title}`).join('\n'),
            url: webUrl ? `${webUrl}/${single ? `#card=${first.card.id}` : ''}` : '',
          });
          for (const p of batch) store.markNotified(p.item.id);
        } catch (error) {
          log(`[swipe-decision-cards] notification failed: ${error.message}`);
          for (const p of batch) store.retryNotification(p.item.id, error.message);
        }
      }
    } catch (error) {
      // 定期処理から呼ぶので、例外でプロセスを落とさない
      log(`[swipe-decision-cards] notification job failed: ${error.message}`);
    } finally {
      running = false;
    }
    if (again) {
      again = false;
      await flush();
    }
  }

  return { schedule, reschedule, flush, test };
}
