// Slack にカードを出し、許可した人の回答だけを受け付ける。
// 受信は Socket Mode（こちらから Slack につなぐ）なので、外から受ける口は増えない。
import crypto from 'node:crypto';
import fs from 'node:fs';
import { UserError, fail } from './errors.mjs';
import { slackText } from './notify.mjs';
import { clip, compareChunks, messageFor, modalFor, parseValue, shownValues, supplementChunks } from './slack-view.mjs';
import { translator } from './web/i18n.js';
import { slackApprovable } from './web/kinds.js';

const ID = {
  user: /^[UW][A-Z0-9]{2,}$/,
  usergroup: /^S[A-Z0-9]{2,}$/,
  channel: /^[CDG][A-Z0-9]{2,}$/,
};
const HELLO_TIMEOUT = 30_000;
// 切れたことに気づけない接続が残らないように、定期的に張り直す
const REFRESH = 30 * 60_000;
// 入力画面の送信は3秒以内に返す必要があるので、権限の問い合わせはそれより短く切る
const CHECK_TIMEOUT = 2000;
const SUBMIT_DEADLINE = 2500;
// 権限のない人の連打で、Slack への問い合わせの上限を使い切らないようにする
const DENIED_COOLDOWN = 10_000;
// 張り直しのとき、古い接続で処理中の返事が届くまで待つ
const DRAIN = 5000;
// Web の表示と通常の操作（--auth slack）で、グループの所属を覚えておく時間
const MEMBERS_TTL = 30_000;
// Slack に問い合わせられない間、前の所属を使うのはここまで
const MEMBERS_STALE = 5 * 60_000;
// 何度も失敗したら、この間隔で試し続ける
const SLOW_RETRY = 30 * 60_000;
// 出したメッセージを直せなくなった場合。試し続けても直らない
const GONE = ['message_not_found', 'cant_update_message', 'channel_not_found', 'is_archived'];

const config = (message) => new Error(`Not starting: ${message}`);

function only(object, keys, where) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) throw config(`${where} must be an object`);
  const unknown = Object.keys(object).filter((key) => !keys.includes(key));
  if (unknown.length) throw config(`unknown keys in ${where}: ${unknown.join(', ')}`);
}

function ids(value, kind, where) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !ID[kind].test(v))) {
    throw config(`${where} must be an array of Slack ${kind} IDs`);
  }
  return value;
}

function role(value, where) {
  if (value === undefined) return { users: [], usergroups: [] };
  only(value, ['users', 'usergroups'], where);
  return { users: ids(value.users, 'user', `${where}.users`), usergroups: ids(value.usergroups, 'usergroup', `${where}.usergroups`) };
}

// 起動時だけ読む。MCP や Web からは変えられない。何も指定がなければ null（Slack は使わない）
export function readSlackConfig({ botToken, appToken, configPath }) {
  if (!botToken && !appToken && !configPath) return null;
  // トークンの値は、エラーにも出さない
  if (!botToken || !appToken || !configPath) {
    throw config('Slack needs CARDS_SLACK_BOT_TOKEN, CARDS_SLACK_APP_TOKEN and CARDS_SLACK_CONFIG together');
  }
  if (!/^xoxb-\S+$/.test(botToken)) throw config('CARDS_SLACK_BOT_TOKEN must be a bot token (xoxb-)');
  if (!/^xapp-\S+$/.test(appToken)) throw config('CARDS_SLACK_APP_TOKEN must be an app-level token (xapp-)');
  let file;
  try {
    file = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    throw config(`cannot read the Slack config ${configPath}: ${error.message}`);
  }
  only(file, ['admins', 'projects'], 'the Slack config');
  const admins = ids(file.admins, 'user', 'admins');
  if (!admins.length) throw config('the Slack config needs at least one user ID in admins');
  only(file.projects, Object.keys(file.projects ?? {}), 'projects');
  const projects = new Map(Object.entries(file.projects).map(([slug, value]) => {
    only(value, ['channel', 'approvers', 'high_risk_approvers'], `projects.${slug}`);
    if (typeof value.channel !== 'string' || !ID.channel.test(value.channel)) {
      throw config(`projects.${slug}.channel must be a Slack channel ID`);
    }
    return [slug, {
      channel: value.channel,
      normal: role(value.approvers, `projects.${slug}.approvers`),
      high: role(value.high_risk_approvers, `projects.${slug}.high_risk_approvers`),
    }];
  }));
  return { botToken, appToken, admins, projects };
}

export function createSlack({
  store, config: settings, webUrl, allowHighRisk = false, strict = false,
  fetchImpl = fetch, WebSocketImpl = WebSocket, now = () => Date.now(), pace = 1100, drain = DRAIN, log = console.error,
}) {
  const { botToken, appToken, admins, projects } = settings;
  const t = (key, params) => translator(store.language())(key, params);
  const report = (what, error) => log(`[swipe-decision-cards] Slack ${what}: ${error.message}`);
  const view = () => ({ lang: store.language(), webUrl, allowHighRisk, strict });
  const stopping = new AbortController();

  // ---- Web API ----

  async function api(method, params = {}, { token = botToken, timeout = 10_000 } = {}) {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) body.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    }
    const res = await fetchImpl(`https://slack.com/api/${method}`, {
      method: 'POST',
      // ログインの引換（openid.connect.token）はトークンなしで呼ぶ
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.any([AbortSignal.timeout(timeout), stopping.signal]),
    });
    if (res.status === 429) {
      throw Object.assign(new Error(`${method}: rate limited`), { retryAfter: Number(res.headers.get('retry-after')) || 30 });
    }
    if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
    const json = await res.json();
    if (!json.ok) throw Object.assign(new Error(`${method}: ${json.error}`), { code: json.error });
    return json;
  }

  const quiet = { unfurl_links: false, unfurl_media: false };

  // ---- 送信 ----

  let stopped = false;
  let flushing = null;
  let again = false;
  // Slack から回数制限を受けたら、全体を止める
  let pausedUntil = 0;
  const sleep = () => new Promise((resolve) => setTimeout(resolve, pace).unref());

  const thread = (channel, ts, text) => api('chat.postMessage', {
    channel, thread_ts: ts, text: slackText(text),
    blocks: [{ type: 'section', text: { type: 'plain_text', text } }], ...quiet,
  });

  async function sync(row) {
    const card = store.getCard(row.card_id, 'human');
    const project = store.getProject(card.project);
    const target = projects.get(card.project);
    if (!target) return store.slackGiveUp(row.card_id);
    // まだ出していないカードは、回答待ちのものだけ出す。一時停止中は出さない
    if (!row.ts && (card.status !== 'open' || project.paused)) return store.slackDrop(row.card_id);
    const { blocks, title } = messageFor(card, project, view());
    // text は通知の表示に使われ、記法が効くので、エスケープする
    const body = { text: slackText(title), blocks, ...quiet };
    let { channel, ts } = row;
    if (ts) {
      await api('chat.update', { channel, ts, ...body });
    } else {
      ({ channel, ts } = await api('chat.postMessage', { channel: target.channel, ...body }));
      store.slackPosted(card.id, channel, ts);
    }
    // スレッドの投稿まで終えた版を記録する。失敗したら、次の回でやり直す
    let { rev, detail } = row;
    const msgCount = row.msg_count ?? 0;
    if (card.status === 'open' && card.rev > row.rev) {
      if (row.rev > 0) {
        const reply = card.messages.length > msgCount ? card.messages.at(-1) : null;
        await thread(channel, ts, [t('slack.updated'), reply ? clip(t('slack.reply', { text: reply.text }), 2500) : ''].filter(Boolean).join('\n'));
      }
      // 長い補足や比較詳細は、変わったときだけ出し直す
      const chunks = [...supplementChunks(card), ...compareChunks(card)];
      const mark = chunks.length ? crypto.createHash('sha256').update(chunks.join('\0')).digest('hex') : '';
      if (mark !== detail) for (const chunk of chunks) await thread(channel, ts, chunk);
      [rev, detail] = [card.rev, mark];
    }
    store.slackSent(card.id, { rev, detail, msgCount: card.messages.length, dirty: row.dirty });
  }

  async function send() {
    const due = store.slackDue();
    for (const [i, row] of due.entries()) {
      if (i) await sleep();
      if (stopped || now() < pausedUntil) return;
      try {
        await sync(row);
      } catch (error) {
        if (stopped) return;
        report('update failed', error);
        if (error.retryAfter) pausedUntil = now() + error.retryAfter * 1000;
        // 1, 2, 4, 8分後に再送し、その後は30分ごと（チャンネルに招待した後などに出る）
        else if (row.ts && GONE.includes(error.code)) store.slackGiveUp(row.card_id);
        else store.slackRetry(row.card_id, now() + (row.attempts >= 4 ? SLOW_RETRY : 60_000 * 2 ** row.attempts));
      }
    }
  }

  // 同じメッセージを並行して送らないように、1本にまとめる
  function flush() {
    if (stopped) return Promise.resolve();
    if (flushing) {
      again = true;
      return flushing;
    }
    flushing = (async () => {
      do {
        again = false;
        await send();
      } while (again && !stopped);
    })().catch((error) => report('job failed', error)).finally(() => {
      flushing = null;
    });
    return flushing;
  }

  // 回答待ちなのに出していないカード（使い始め、一時停止の解除）を拾う
  function sweep() {
    for (const { slug, paused } of store.listProjects()) {
      if (paused || !projects.has(slug)) continue;
      // 1つのプロジェクトが読めなくても、残りは処理する
      try {
        for (const id of store.unclosedCardIds(slug)) {
          if (!store.slackPost(id) && store.getCard(id, 'human').status === 'open') store.slackTouch(id);
        }
      } catch (error) {
        report(`job failed (${slug})`, error);
      }
    }
  }

  // 定期処理から呼ぶ
  function tick() {
    try {
      sweep();
    } catch (error) {
      report('job failed', error);
    }
    return flush();
  }

  // 保存の操作の中から呼ばれるので、送信は後で行う
  function cardChanged(cardId) {
    if (!projects.has(store.getCard(cardId, 'human').project)) return;
    store.slackTouch(cardId);
    setImmediate(() => void flush());
  }

  // ---- 権限 ----

  let team = null;

  async function ownTeam(timeout) {
    team ??= (await api('auth.test', {}, { timeout })).team_id;
    return team;
  }

  const denied = new Map();

  function markDenied(key) {
    const current = now();
    if (denied.size >= 100) {
      for (const [entryKey, until] of denied) {
        if (until <= current) denied.delete(entryKey);
      }
    }
    if (denied.size >= 500) denied.delete(denied.keys().next().value);
    denied.set(key, current + DENIED_COOLDOWN);
  }

  // 名前で指定した人は、問い合わせずに通す。グループはまとめて問い合わせる（外した人がすぐ使えないように、結果は残さない）
  async function isMember(roles, userId) {
    if (roles.some((r) => r.users.includes(userId))) return true;
    const groups = [...new Set(roles.flatMap((r) => r.usergroups))];
    const found = await Promise.allSettled(groups.map((usergroup) => api('usergroups.users.list', { usergroup }, { timeout: CHECK_TIMEOUT })));
    if (found.some((r) => r.status === 'fulfilled' && (r.value.users ?? []).includes(userId))) return true;
    // 引けないグループがあると、所属していないとは言い切れない
    const failed = found.find((r) => r.status === 'rejected' && r.reason.code !== 'no_such_subteam');
    if (failed) throw failed.reason;
    return false;
  }

  // 通信せずにわかる範囲で、外部ワークスペースや無権限の操作を先に断る（trigger_id の3秒制限を守るため）
  function quickAuthorize(payload, target, highApproval) {
    const userId = payload.user?.id;
    const key = `${userId}:${target.channel}:${highApproval}`;
    const refusal = highApproval ? 'slack.notAllowedHigh' : 'slack.notAllowed';
    if (team && (payload.user?.team_id !== team || payload.team?.id !== team)) fail('slack.external', {}, 403);
    if ((denied.get(key) ?? 0) > now()) fail(refusal, {}, 403);
    const roles = highApproval ? [target.high] : [target.high, target.normal];
    if (roles.every((r) => !r.usergroups.length) && !admins.includes(userId) && !roles.some((r) => r.users.includes(userId))) {
      markDenied(key);
      fail(refusal, {}, 403);
    }
  }

  // 重要カードの回答（否認・差し戻しも）は、管理者と重要承認者だけ。通常カードは通常承認者もできる
  async function authorize(payload, target, highApproval) {
    const userId = payload.user?.id;
    const key = `${userId}:${target.channel}:${highApproval}`;
    const refusal = highApproval ? 'slack.notAllowedHigh' : 'slack.notAllowed';
    let allowed;
    try {
      const teamId = await ownTeam(CHECK_TIMEOUT);
      if (payload.user?.team_id !== teamId || payload.team?.id !== teamId) fail('slack.external', {}, 403);
      if ((denied.get(key) ?? 0) > now()) fail(refusal, {}, 403);
      allowed = admins.includes(userId) || await isMember(highApproval ? [target.high] : [target.high, target.normal], userId);
    } catch (error) {
      if (error instanceof UserError) throw error;
      report('permission check failed', error);
      fail('slack.checkFailed', {}, 502);
    }
    if (!allowed) {
      markDenied(key);
      fail(refusal, {}, 403);
    }
    return { id: userId, name: payload.user.username || payload.user.name || userId };
  }

  // ---- Web の権限（--auth slack） ----

  const members = new Map();

  // 読み込みのたびに問い合わせないように覚える。分からなければ null
  async function groupUsers(usergroup) {
    let entry = members.get(usergroup);
    if (!entry || now() - entry.tried >= MEMBERS_TTL) {
      const previous = entry;
      entry = { users: previous?.users ?? null, at: previous?.at ?? 0, tried: now() };
      entry.work = api('usergroups.users.list', { usergroup }, { timeout: CHECK_TIMEOUT })
        .then((res) => Object.assign(entry, { users: res.users ?? [], at: now() }))
        .catch((error) => {
          report('user group lookup failed', error);
          // 消されたグループは、何度引いても同じなので、誰もいないとして扱う
          if (error.code === 'no_such_subteam') Object.assign(entry, { users: [], at: now() });
        });
      members.set(usergroup, entry);
    }
    await entry.work;
    return entry.users && now() - entry.at <= MEMBERS_STALE ? entry.users : null;
  }

  // 所属していれば true、していなければ false、引けないグループがあって言い切れなければ null
  async function inRoles(roles, userId) {
    if (roles.some((r) => r.users.includes(userId))) return true;
    const found = await Promise.all([...new Set(roles.flatMap((r) => r.usergroups))].map(groupUsers));
    if (found.some((users) => users?.includes(userId))) return true;
    return found.includes(null) ? null : false;
  }

  // Web の操作の前の確認。fresh は覚えた値を使わない（重要な承認）。確かめられなければ例外
  async function permits(userId, slug, highApproval, { fresh = false } = {}) {
    if (admins.includes(userId)) return true;
    const found = projects.get(slug);
    if (!found) return false;
    const roles = highApproval ? [found.high] : [found.high, found.normal];
    if (fresh) return isMember(roles, userId);
    const result = await inRoles(roles, userId);
    if (result === null) throw new Error('user group lookup failed');
    return result;
  }

  // 何を見せるか・知らせるかに使う役割。役割がなければ null、確かめられなければ例外（役割なしとは扱いを分ける）
  async function roleFor(userId, slug) {
    if (admins.includes(userId)) return 'admin';
    const found = projects.get(slug);
    if (!found) return null;
    const high = await inRoles([found.high], userId);
    if (high) return 'high';
    const normal = await inRoles([found.normal], userId);
    if (normal) return 'normal';
    if (high === null || normal === null) throw new Error('user group lookup failed');
    return null;
  }

  // ---- 受信 ----

  const message = (error) => {
    if (error instanceof UserError) return t(error.key, error.params);
    report('action failed', error);
    return t('error.internal');
  };

  // ボタンを押したカードと、それを扱えるプロジェクトかを確かめる
  function target(cardId) {
    const card = store.getCard(cardId, 'human');
    const found = projects.get(card.project);
    const post = store.slackPost(cardId);
    if (!found || !post?.ts) fail('error.noCard', { id: cardId }, 404);
    return { card, found, post, project: store.getProject(card.project) };
  }

  function current(card, rev, responseId) {
    if (card.status === 'closed') fail('error.cardClosed', {}, 409);
    if (card.rev !== rev) fail('error.cardUpdated', {}, 409);
    if ((card.verdict?.response_id ?? null) !== responseId) fail('error.answeredByOther', {}, 409);
  }

  async function pressed(payload) {
    const action = payload.actions?.[0];
    if (!['approve', 'reject', 'details', 'change'].includes(action?.action_id)) return;
    const { cardId, rev, responseId } = parseValue(action.value);
    try {
      const { card, found, post, project } = target(cardId);
      if (payload.channel?.id !== post.channel) fail('error.noCard', { id: cardId }, 404);
      current(card, rev, responseId);
      // 更新前のメッセージに残ったボタンでも、中身を判断できないカードには回答させない
      if (!slackApprovable(card)) fail('slack.webOnlyContent', {}, 403);
      if (action.action_id === 'details' || action.action_id === 'change') {
        // trigger_id は3秒で切れるので、ここでは通信しない範囲だけ確認し、グループ権限は送信時に確かめる
        quickAuthorize(payload, found, card.risk === 'high');
        const initialDecision = action.action_id === 'details' && card.kind === 'compare' && (card.risk !== 'high' || allowHighRisk)
          ? 'approve'
          : undefined;
        await api('views.open', {
          trigger_id: payload.trigger_id,
          view: modalFor(card, project, { ...view(), decision: initialDecision, meta: { card: cardId, rev, response: responseId } }),
        }, { timeout: CHECK_TIMEOUT });
        return;
      }
      const decision = action.action_id;
      const actor = await authorize(payload, found, card.risk === 'high');
      store.answer(cardId, { rev, decision, method: 'button' }, 'slack', { actor, expected: responseId });
    } catch (error) {
      await api('chat.postEphemeral', {
        channel: payload.channel?.id, user: payload.user?.id, text: slackText(message(error)),
      }).catch((failure) => report('reply failed', failure));
    }
  }

  // 入力画面で回答の種類を選んだら、その理由の一覧に差し替える
  async function picked(payload) {
    const action = payload.actions?.[0];
    if (action?.action_id !== 'decision') return;
    const decision = action.selected_option?.value;
    if (!['approve', 'reject', 'other'].includes(decision)) return;
    let meta;
    try {
      meta = JSON.parse(payload.view.private_metadata);
    } catch {
      return;
    }
    let foundTarget;
    try {
      foundTarget = target(meta.card);
      quickAuthorize(payload, foundTarget.found, foundTarget.card.risk === 'high');
    } catch {
      return;
    }
    const { card, project } = foundTarget;
    if (card.rev !== meta.rev || !slackApprovable(card)) return;
    if (decision === 'approve' && card.risk === 'high' && strict) return;
    await api('views.update', {
      view_id: payload.view.id,
      view: modalFor(card, project, { ...view(), decision, meta }),
    });
  }

  // 入力画面の値を、回答の selected の形にする
  function selectedFrom(card, picks) {
    if (card.kind === 'number') return [picks.value ?? ''];
    if (card.kind === 'datetime') {
      if (!Number.isInteger(picks.selected_date_time)) return [];
      const picked = picks.selected_date_time * 1000;
      // 分の単位が変わっていなければ、見せていた値（秒を含む）のままとする
      const [shown] = shownValues(card);
      const same = Math.floor(picked / 60_000) === Math.floor(Date.parse(shown) / 60_000);
      return [same ? shown : new Date(picked).toISOString()];
    }
    return (picks.selected_options ?? [picks.selected_option].filter(Boolean)).map((o) => o.value);
  }

  // 戻り値は、ack に載せる応答。エラーは入力画面の中に出す
  async function submitted(payload) {
    const received = now();
    try {
      const meta = JSON.parse(payload.view.private_metadata);
      const { card, found } = target(meta.card);
      current(card, meta.rev, meta.response);
      if (!slackApprovable(card)) fail('slack.webOnlyContent', {}, 403);
      const values = payload.view?.state?.values ?? {};
      const decision = values.decision?.decision?.selected_option?.value;
      if (!['approve', 'reject', 'other'].includes(decision)) fail('slack.pickDecision');
      const actor = await authorize(payload, found, card.risk === 'high');
      // 承認の入力欄が出る前に送ると、見せていない値で承認してしまう。入力欄のない rank は、本文に出した順を使う
      if (decision === 'approve' && !values.selected && card.kind !== 'rank' && card.verdict?.approved
        && card.verdict.selected?.length) fail('notice.choose');
      // 期限を過ぎると画面は失敗と表示するので、保存もしない
      if (now() - received > SUBMIT_DEADLINE) fail('slack.checkFailed', {}, 502);
      const picks = values.selected?.value;
      store.answer(meta.card, {
        rev: meta.rev,
        decision,
        method: 'sheet',
        reasons: (values[`reasons_${decision}`]?.value?.selected_options ?? []).map((o) => o.value),
        note: values.note?.value?.value ?? '',
        selected: picks ? selectedFrom(card, picks)
          : card.kind === 'rank' && card.verdict?.approved ? card.verdict.selected : undefined,
      }, 'slack', { actor, expected: meta.response });
      return undefined;
    } catch (error) {
      return { response_action: 'errors', errors: { note: message(error) } };
    }
  }

  const seen = new Set();

  async function receive(socket, data) {
    const envelope = JSON.parse(data);
    if (envelope.type === 'hello') return adopt(socket);
    if (envelope.type === 'disconnect') {
      if (envelope.reason === 'link_disabled') {
        // 投稿と更新は続け、接続は間をあけて試す
        log('[swipe-decision-cards] Slack Socket Mode is disabled for this app');
        attempts = 6;
        return void socket.close();
      }
      return void connect();
    }
    const { envelope_id: id, payload, type } = envelope;
    if (!id) return undefined;
    const ack = (response) => {
      if (socket.readyState !== undefined && socket.readyState !== 1) return;
      socket.send(JSON.stringify({ envelope_id: id, ...(response ? { payload: response } : {}) }));
    };
    const submit = type === 'interactive' && payload?.type === 'view_submission' && payload.view?.callback_id === 'answer';
    // 入力画面の送信以外は、先に受け取りを返す
    if (!submit) ack();
    // 同じ操作が2回届いても、1回だけ扱う（送信の再送でも受け取りだけは返す）
    if (seen.has(id)) {
      if (submit) ack();
      return undefined;
    }
    seen.add(id);
    if (seen.size > 500) seen.delete(seen.values().next().value);
    if (type !== 'interactive' || !payload) return undefined;
    if (submit) return ack(await submitted(payload));
    if (payload.type === 'block_actions') await (payload.view ? picked(payload) : pressed(payload));
    return undefined;
  }

  // ---- 接続 ----

  let live = null;
  let pending = null;
  const sockets = new Set();
  const handling = new Set();
  let connecting = false;
  let attempts = 0;
  let retry;
  let refresh;

  function reconnect() {
    if (stopped || retry) return;
    retry = setTimeout(() => {
      retry = undefined;
      void connect();
    }, Math.min(1000 * 2 ** attempts, 60_000));
    retry.unref();
    attempts += 1;
  }

  // 新しい接続が使えるようになってから、古い接続を閉じる
  function adopt(socket) {
    const old = live;
    live = socket;
    pending = null;
    attempts = 0;
    if (old && old !== socket) setTimeout(() => old.close(), drain).unref();
  }

  async function connect() {
    if (stopped || connecting || pending) return;
    connecting = true;
    try {
      const { url } = await api('apps.connections.open', {}, { token: appToken });
      if (stopped) return;
      const socket = new WebSocketImpl(url);
      pending = socket;
      sockets.add(socket);
      const hello = setTimeout(() => {
        if (pending === socket) socket.close();
      }, HELLO_TIMEOUT);
      hello.unref();
      socket.addEventListener('message', (event) => {
        if (stopped) return;
        const work = receive(socket, event.data).catch((error) => report('message failed', error))
          .finally(() => handling.delete(work));
        handling.add(work);
      });
      // close が続くので、ここでは何もしない
      socket.addEventListener('error', () => {});
      socket.addEventListener('close', () => {
        clearTimeout(hello);
        sockets.delete(socket);
        if (pending === socket) pending = null;
        else if (live !== socket) return;
        if (live === socket) live = null;
        reconnect();
      });
    } catch (error) {
      // URL には接続用のチケットが含まれるので、ログには出さない
      report('connection failed', new Error(error.code ?? error.name ?? 'error'));
      reconnect();
    } finally {
      connecting = false;
    }
  }

  function start() {
    store.slackForgetFailed();
    store.subscribe(cardChanged);
    refresh = setInterval(() => void connect(), REFRESH);
    refresh.unref();
    // 回答のときに待たないように、先にワークスペースを調べておく
    ownTeam().catch((error) => report('auth.test failed', error));
    void connect();
    void tick();
  }

  async function stop() {
    stopped = true;
    clearTimeout(retry);
    clearInterval(refresh);
    stopping.abort();
    for (const socket of sockets) socket.close();
    await Promise.allSettled([flushing, ...handling]);
  }

  return {
    start, stop, tick, flush, shares: (slug) => projects.has(slug),
    // --auth slack の Web が使う
    api, permits, roleFor, team: () => ownTeam(10_000), isAdmin: (userId) => admins.includes(userId),
  };
}
