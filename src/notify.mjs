// ntfy・Slack・Discord への通知（開くリンクのみ）。urgent は即時、normal は一定間隔でまとめて、low は送らない。
import { fail } from './errors.mjs';
import { canAct } from './push.mjs';
import { translator } from './web/i18n.js';
import { titleText } from './web/kinds.js';

// ヘッダーに ASCII 以外を入れるときは RFC 2047（Base64）で表す
export function encodeRfc2047Header(value) {
  const clean = String(value || '').replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

const DISCORD_LIMIT = 2000;
const PUSH_BODY_BYTES = 2500;

// カードの文は AI が書くので、Slack のメンションやリンク記法、Discord の偽装リンクにならないようにする
export const slackText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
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

// 購読を受け取る人の範囲。指定がなければ、Slack ログインの購読（所有者が slack:）には送らない
const DEFAULT_AUDIENCE = {
  owns: (sub) => !sub.credential_id.startsWith('slack:'), // このモードで有効な購読か
  canSee: async () => true, // その購読の人に、このプロジェクトの役割があるか
};

export function createNotifier({ store, ntfyUrl, webUrl, push, audience = DEFAULT_AUDIENCE, fetchImpl = fetch, now = () => Date.now(), log = console.error }) {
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
  const subscriptions = () => (push ? store.listPushSubscriptions().filter((s) => audience.owns(s)) : []);
  const pushChannel = (sub) => `push:${sub.id}`;

  function schedule(card) {
    if (card.urgency === 'low') return;
    const project = store.getProject(card.project);
    if (muted(project, card.urgency)) return;
    const urgent = card.urgency === 'urgent';
    let immediate = false;
    // 送り先ごとに待ち行列へ入れる。ntfy と Web Push は互いに独立している
    if (ntfyUrl) {
      store.enqueue(card.id, card.rev, urgent ? now() : digestTime(project));
      immediate ||= urgent;
    }
    for (const sub of subscriptions()) {
      if (urgent || sub.normal_mode === 'each') {
        store.enqueue(card.id, card.rev, now(), pushChannel(sub));
        immediate = true;
      } else if (sub.normal_mode === 'digest') {
        store.enqueue(card.id, card.rev, digestTime(project), pushChannel(sub));
      }
    }
    if (immediate) void flush();
  }

  // まとめ通知の時刻を計算し直す。slug があれば、そのプロジェクトの間隔か「毎時何分」が変わった場合。
  // なければ全体の設定の変更で、今の予定より遅くしない（1枚ずつ受ける端末の分はすぐ見直す）。
  // digest は全体の間隔が変わったとき。全体に合わせるプロジェクトの分は、新しい区切りにする
  function reschedule(slug, { digest = false } = {}) {
    const modes = new Map(subscriptions().map((sub) => [pushChannel(sub), sub.normal_mode]));
    let immediate = false;
    for (const item of store.pendingNotifications()) {
      const card = store.getCard(item.card_id);
      // 急ぎ、再送中、送る時刻を過ぎて次の処理を待つ分は動かさない
      if (card.urgency === 'urgent' || item.attempts || item.idle || item.due_at <= now()) continue;
      if (modes.get(item.channel) === 'each') {
        if (!slug) {
          store.postpone(item.id, now());
          immediate = true;
        }
        continue;
      }
      if (slug && card.project !== slug) continue;
      const project = store.getProject(card.project);
      const next = digestTime(project);
      store.postpone(item.id, slug || (digest && project.digest_inherit) ? next : Math.min(item.due_at, next));
    }
    if (immediate) void flush();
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

  // 回答待ちのカード。一時停止中のプロジェクトは数えない
  const openCards = () => {
    const paused = new Set(store.listProjects().filter((p) => p.paused).map((p) => p.slug));
    return store.listCards({ status: 'open' }, 'human').filter((c) => !paused.has(c.project));
  };
  // 回答待ちの枚数（アプリのバッジ）
  const openCount = () => openCards().length;

  // true は見せる、false は役割がない、null は確かめられない（送らずに、後でやり直す）
  async function canSee(sub, slug) {
    try {
      return (await audience.canSee(sub, slug)) === true;
    } catch (error) {
      log(`[swipe-decision-cards] push permission check failed: ${error.message}`);
      return null;
    }
  }

  // 購読の人が見られるプロジェクトのうち、slugs に含まれるものを返す
  async function visible(sub, slugs) {
    const unique = [...new Set(slugs)];
    const results = await Promise.all(unique.map((slug) => canSee(sub, slug)));
    return {
      allowed: new Set(unique.filter((_, i) => results[i])),
      unknown: new Set(unique.filter((_, i) => results[i] === null)),
    };
  }

  // 端末ごとのバッジの枚数
  async function badgeFor(sub) {
    if (!audience.owns(sub)) return 0;
    const cards = openCards();
    const { allowed, unknown } = await visible(sub, cards.map((c) => c.project));
    if (unknown.size) return undefined;
    return cards.filter((c) => allowed.has(c.project)).length;
  }

  // 確認を待つ間に、購読が消えたり持ち主が変わったりしていないか。変わっていなければ今の内容を返す
  function current(sub) {
    const latest = store.getPushSubscription(sub.id);
    return latest && latest.credential_id === sub.credential_id && audience.owns(latest) ? latest : null;
  }

  let lastPushTest = -TEST_COOLDOWN;
  async function testPush(id) {
    const sub = store.getPushSubscription(id);
    if (!push || !sub || !audience.owns(sub)) fail('error.pushNotFound', {}, 404);
    if (now() - lastPushTest < TEST_COOLDOWN) fail('error.testCooldown', {}, 429);
    lastPushTest = now();
    const badge = await badgeFor(sub);
    const target = current(sub);
    if (!target) fail('error.pushNotFound', {}, 404);
    try {
      await push.send(target, { title: t('notify.testTitle'), body: t('notify.testBody'), url: '/', badge });
    } catch (error) {
      if (error.gone) store.deletePushSubscription(sub.id);
      log(`[swipe-decision-cards] test push failed: ${error.message}`);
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

  // 送る時刻が来た分を集める。回答済みや、止めている分は捨て、通知しない時間帯の分は先送りする
  function collect(channel, mode) {
    const pending = [];
    for (const item of store.dueNotifications(channel)) {
      const card = store.getCard(item.card_id);
      // 回答済み・更新済みのカードは知らせない
      if (card.status !== 'open' || card.rev !== item.rev) {
        store.markNotified(item.id);
        continue;
      }
      const project = store.getProject(card.project);
      const urgent = card.urgency === 'urgent';
      const until = urgent ? null : quietUntil(store.getSettings(), new Date(now()));
      if (muted(project, card.urgency) || (!urgent && mode === 'off')) store.markNotified(item.id);
      else if (until) store.hold(item.id, until);
      else pending.push({ item, card, project });
    }
    return pending;
  }

  // 急ぎは1枚ずつ。通常は、個別に受けるなら1枚ずつ、そうでなければ1通にまとめる
  function batchesOf(pending, mode) {
    const urgent = pending.filter((p) => p.card.urgency === 'urgent');
    const rest = pending.filter((p) => p.card.urgency !== 'urgent');
    const single = mode === 'each' ? rest.map((p) => [p]) : [];
    const digest = mode === 'each' || !rest.length ? [] : [rest];
    return [...urgent.map((p) => [p]), ...single, ...digest];
  }

  async function flushNtfy() {
    await sendNotices();
    for (const batch of batchesOf(collect('ntfy', 'digest'), 'digest')) {
      const [first] = batch;
      const single = batch.length === 1;
      const idle = batch.some((p) => p.item.idle);
      try {
        await send({
          title: single
            ? `${first.project.emoji} ${first.project.name}: ${titleText(first.card)}`
            : t(idle ? 'notify.idleTitle' : 'notify.digestTitle', { count: batch.length }),
          message: single
            ? `${idle ? `${t('notify.idle')}\n` : ''}${first.card.question}`
            : batch.map((p) => `${p.project.emoji} ${titleText(p.card)}`).join('\n'),
          url: webUrl ? `${webUrl}/${single ? `#card=${first.card.id}` : ''}` : '',
        });
        for (const p of batch) store.markNotified(p.item.id);
      } catch (error) {
        log(`[swipe-decision-cards] notification failed: ${error.message}`);
        for (const p of batch) store.retryNotification(p.item.id, error.message);
      }
    }
  }

  // Web Push は 4KB の上限があるので、まとめの本文を上限内に収める
  function pushDigestBody(batch) {
    const lines = [];
    let bytes = 0;
    for (let i = 0; i < batch.length; i += 1) {
      const line = `${batch[i].project.emoji} ${titleText(batch[i].card)}`;
      const next = bytes + (lines.length ? 1 : 0) + Buffer.byteLength(line, 'utf8');
      if (lines.length && next > PUSH_BODY_BYTES) {
        lines.push(`… (+${batch.length - i})`);
        break;
      }
      lines.push(line);
      bytes = next;
    }
    return lines.join('\n');
  }

  // Web Push は件名だけを送る。質問文は載せない
  function pushPayload(batch, sub, badge) {
    const mode = sub.normal_mode;
    const [first] = batch;
    const single = batch.length === 1;
    const idle = batch.some((p) => p.item.idle);
    if (!single) {
      return {
        title: t(idle ? 'notify.idleTitle' : 'notify.digestTitle', { count: batch.length }),
        body: pushDigestBody(batch),
        url: '/', tag: 'digest', badge,
      };
    }
    const { card, project } = first;
    const payload = { title: `${project.emoji} ${project.name}`, body: `${idle ? `${t('notify.idle')}\n` : ''}${titleText(card)}`, url: `/#card=${card.id}`, tag: card.id, badge };
    // 操作ボタンは、1枚ずつ受ける通常カードだけに付ける
    if (mode === 'each' && audience.actions !== false && canAct(card)) {
      payload.token = push.actionToken(card.id, card.rev, sub.id);
      payload.messages = { approve: t('push.approved'), reject: t('push.rejected'), failed: t('push.actionFailed') };
      payload.actions = [{ action: 'approve', title: card.yes_label }, { action: 'reject', title: card.no_label }];
    }
    return payload;
  }

  async function flushPush(sub) {
    for (const pending of batchesOf(collect(pushChannel(sub), sub.normal_mode), sub.normal_mode)) {
      const badge = await badgeFor(sub);
      // 役割は送る直前に確かめる。見られない分は、件名も枚数も載せずに済みにする
      const { allowed, unknown } = await visible(sub, pending.map((p) => p.project.slug));
      const target = current(sub);
      if (!target) return;
      const batch = [];
      for (const p of pending) {
        // 確認を待つ間に回答・更新されたカードは知らせない
        const card = store.getCard(p.card.id);
        if (card.status !== 'open' || card.rev !== p.item.rev) store.markNotified(p.item.id);
        else if (allowed.has(p.project.slug)) batch.push(p);
        // 確かめられない分は、再送の回数に数えず、後でもう一度確かめる
        else if (unknown.has(p.project.slug)) store.postpone(p.item.id, now() + 60_000);
        else store.markNotified(p.item.id);
      }
      if (!batch.length) continue;
      try {
        await push.send(target, pushPayload(batch, target, badge), { urgent: batch.some((p) => p.card.urgency === 'urgent') });
        for (const p of batch) store.markNotified(p.item.id);
      } catch (error) {
        // 端末側で購読が消えていたら、この購読を消して終わる
        if (error.gone) {
          store.deletePushSubscription(sub.id);
          return;
        }
        log(`[swipe-decision-cards] push failed: ${error.message}`);
        if (!current(sub)) return;
        for (const p of batch) store.retryNotification(p.item.id, error.message);
      }
    }
  }

  let running = false;
  let again = false;
  // 呼び出し側は結果を待たない（void flush()）ので、例外は必ずここで受ける
  async function flush() {
    try {
      await runFlush();
    } catch (error) {
      log(`[swipe-decision-cards] notification job failed: ${error.message}`);
    }
  }

  async function runFlush() {
    if (!ntfyUrl && !subscriptions().length) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      // 送り先ごとに分けて処理し、1つが失敗しても他の送り先は送る
      if (ntfyUrl) await flushNtfy().catch((error) => log(`[swipe-decision-cards] notification job failed: ${error.message}`));
      for (const sub of subscriptions()) {
        await flushPush(sub).catch((error) => log(`[swipe-decision-cards] push job failed: ${error.message}`));
      }
    } finally {
      running = false;
    }
    if (again) {
      again = false;
      await runFlush();
    }
  }

  // 受け方を変えた端末の、送信待ちの予定を合わせる（1枚ずつなら、まとめの時刻を待たずにすぐ送る）
  function pushModeChanged(id) {
    const channel = `push:${id}`;
    if (store.getPushSubscription(id)?.normal_mode === 'each') {
      for (const item of store.pendingNotifications()) {
        if (item.channel === channel && !item.attempts && item.due_at > now()) store.postpone(item.id, now());
      }
    }
    void flush();
  }

  return { schedule, reschedule, flush, test, testPush, openCount, badgeFor, pushModeChanged };
}
