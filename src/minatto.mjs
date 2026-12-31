// Minatto（エージェントと人のチャット）にカードを出し、許可した人の回答だけを受け付ける。
// 受信は長待ちの GET（こちらから Minatto につなぐ）なので、外から受ける口は増えない。
// 取り決めは docs/minatto.ja.md。回答を確定するのは、いつもこちら側
import fs from 'node:fs';
import { LOOPBACK } from './client.mjs';
import { UserError, fail } from './errors.mjs';
import { MAX_NUDGE_CARDS, NUDGE_COOLDOWN_MS } from './nudge.mjs';
import { actionsFor, cardFor, resultText } from './minatto-view.mjs';
import { VALUE_KINDS, titleText } from './web/kinds.js';
import { translator } from './web/i18n.js';

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const POLL_SECONDS = 25;
const SLOW_RETRY = 30 * 60_000;
// 結果を書き戻せない間、同じ申し込みが返り続けるので、続けて問い合わせない
const REPEAT_WAIT = 5000;

const config = (message) => new Error(`Not starting: ${message}`);

function only(object, keys, where) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) throw config(`${where} must be an object`);
  const unknown = Object.keys(object).filter((key) => !keys.includes(key));
  if (unknown.length) throw config(`unknown keys in ${where}: ${unknown.join(', ')}`);
}

function names(value, where) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !NAME.test(v))) {
    throw config(`${where} must be an array of MiNATTO names`);
  }
  return value;
}

const plainUrl = (value) => {
  const url = URL.parse(value ?? '');
  return url && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash ? url : null;
};

// 起動時だけ読む。MCP や Web からは変えられない。何も指定がなければ null（Minatto は使わない）
export function readMinattoConfig({ url, token, configPath } = {}) {
  if (!url && !token && !configPath) return null;
  // トークンの値は、エラーにも出さない
  if (!url || !token || !configPath) {
    throw config('MiNATTO needs CARDS_MINATTO_URL, CARDS_MINATTO_TOKEN and CARDS_MINATTO_CONFIG together');
  }
  const target = plainUrl(url);
  if (!target || !(target.protocol === 'https:' || (target.protocol === 'http:' && LOOPBACK.has(target.hostname)))) {
    throw config('CARDS_MINATTO_URL must be an https URL (or http on this computer) without a path, user name or password');
  }
  if (!/^[\x21-\x7e]+$/.test(token)) throw config('CARDS_MINATTO_TOKEN has characters that cannot be sent');
  let file;
  try {
    file = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    throw config(`cannot read the MiNATTO config ${configPath}: ${error.message}`);
  }
  only(file, ['admins', 'projects'], 'the MiNATTO config');
  const admins = names(file.admins, 'admins');
  if (!admins.length) throw config('the MiNATTO config needs at least one name in admins');
  only(file.projects, Object.keys(file.projects ?? {}), 'projects');
  const projects = new Map(Object.entries(file.projects).map(([slug, value]) => {
    only(value, ['channel', 'approvers', 'high_risk_approvers'], `projects.${slug}`);
    if (typeof value.channel !== 'string' || !value.channel || value.channel.length > 80 || /[\s/]/.test(value.channel)) {
      throw config(`projects.${slug}.channel must be a MiNATTO channel name`);
    }
    return [slug, {
      channel: value.channel,
      normal: names(value.approvers, `projects.${slug}.approvers`),
      high: names(value.high_risk_approvers, `projects.${slug}.high_risk_approvers`),
    }];
  }));
  return { url: target.origin, token, admins, projects };
}

export function createMinatto({
  store, config: settings, webUrl, strict = false, nudge = null,
  fetchImpl = fetch, now = () => Date.now(), repeatWait = REPEAT_WAIT, retryWait = 1000, log = console.error,
}) {
  const { url, token, admins, projects } = settings;
  const t = (key, params) => translator(store.language())(key, params);
  const report = (what, error) => log(`[swipe-decision-cards] MiNATTO ${what}: ${error.message}`);
  const stopping = new AbortController();
  let stopped = false;

  async function api(method, path, body, timeout = 15_000) {
    const res = await fetchImpl(`${url}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      // トークンを別の所へ送らない
      redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(timeout), stopping.signal]),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const reason = typeof json?.error === 'string' ? ` ${json.error.slice(0, 200)}` : '';
      throw Object.assign(new Error(`${method}: HTTP ${res.status}${reason}`), { status: res.status, seq: json?.seq });
    }
    if (!json || typeof json !== 'object') throw new Error(`${method}: unexpected response`);
    return json;
  }

  const wait = (ms) => new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      stopping.signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    stopping.signal.addEventListener('abort', done);
    if (stopped) done();
  });

  const approversFor = (target, high) => [...new Set([...admins, ...target.high, ...(high ? [] : target.normal)])];

  // ---- 送信 ----

  // AI への連絡に失敗したことを、その回答の間だけカードに出す（再起動で消えてよい）
  const notices = new Map(); // カードの ID → { response, text }
  const noticeOf = ({ id, verdict }) => (verdict && notices.get(id)?.response === verdict.response_id ? notices.get(id).text : undefined);
  const canNotify = (card) => Boolean(nudge && card.t3_thread);

  function payload(card, project, target) {
    return {
      channel: target.channel,
      rev: card.rev,
      state: card.status,
      ...(NAME.test(card.asker) ? { requester: card.asker } : {}),
      approvers: approversFor(target, card.risk === 'high'),
      card: cardFor(card, project, {
        lang: store.language(), webUrl, strict, canNotify: canNotify(card), notice: noticeOf(card),
      }),
    };
  }

  async function put(cardId, body, seq = { next: () => store.minattoSeq(cardId), atLeast: (n) => store.minattoSeqAtLeast(cardId, n) }) {
    const send = () => api('PUT', `/api/cards/${cardId}`, { ...body, seq: seq.next() });
    try {
      return await send();
    } catch (error) {
      if (error.status !== 409 || !Number.isSafeInteger(error.seq)) throw error;
      // 控えから戻したときや時計が戻ったときは、Minatto の番号の方が進んでいる
      seq.atLeast(error.seq);
      return send();
    }
  }

  // AI の書いた文で、ほかの人を呼び出さないようにする
  const quiet = (text) => text.replaceAll('@', '＠');

  // 確定した回答を、カードを作った AI に知らせる（未読になるので、待っている AI が起きる）。
  // まだ取り消せる回答なら、送らずに、確定する時刻を返す
  async function replyTo(card, row, posted) {
    if (!['answered', 'hold', 'returned'].includes(card.status) || !posted.requester_in_channel) return undefined;
    if (row.replied === card.verdict.response_id) return undefined;
    const readyAt = card.receipt?.ready_at;
    if (readyAt) {
      setTimeout(() => void flush(), Math.max(0, readyAt - now()) + 50).unref();
      return readyAt;
    }
    const lang = store.language();
    const text = `@${card.asker} ${t('minatto.answered', {
      id: card.id, title: quiet(titleText(card)), result: quiet(resultText(card, { t, lang })),
    })}`;
    await api('POST', `/api/channels/${encodeURIComponent(row.channel)}/messages`, {
      body: text, parent_id: posted.message_id, dedupe_key: `card:${card.id}:${card.verdict.response_id}`,
    }).catch((error) => {
      // 発言が消えた、書き込めないなど。試し続けても直らないので、カードの更新だけで済ませる
      if (!(error.status >= 400 && error.status < 500) || error.status === 429) throw error;
      report('reply failed', error);
    });
    store.minattoReplied(card.id, card.verdict.response_id);
    return undefined;
  }

  async function sync({ card_id: id }) {
    const row = store.minattoPost(id);
    if (!row) return undefined;
    const card = store.getCard(id, 'human');
    const project = store.getProject(card.project);
    const target = projects.get(card.project);
    const posted = row.message_id !== null;
    // まだ出していないカードは、回答待ちのものだけ出す。一時停止中は出さない。
    // 申し込みの結果があれば、出したときの応答が届かなかっただけなので、結果を返す
    if (!posted && !row.result && (!target || card.status !== 'open' || project.paused)) return store.minattoDrop(card.id);
    const result = row.result ? { answer_result: JSON.parse(row.result) } : {};
    // 設定から外したプロジェクトのカードは、Minatto での表示を終える
    const body = target ? payload(card, project, target)
      : { rev: card.rev, state: 'withdrawn', approvers: [], card: {} };
    const reply = await put(card.id, { ...body, ...result });
    if (!Number.isSafeInteger(reply.message_id)) throw new Error('PUT: unexpected response');
    if (!target) return store.minattoDrop(card.id);
    // 消えたカードを作り直したときは、いまの設定のチャンネルに出ている
    const channel = reply.message_id === row.message_id ? row.channel : target.channel;
    store.minattoPosted(card.id, channel, reply.message_id);
    const readyAt = await replyTo(card, { ...row, channel }, reply);
    return store.minattoSent(card.id, row, readyAt);
  }

  async function send() {
    for (const row of store.minattoDue()) {
      if (stopped) return;
      try {
        await sync(row);
      } catch (error) {
        if (stopped) return;
        // 回答済みのカードが、保持期限で Minatto から消えている場合
        if (error.status === 409) {
          store.minattoGiveUp(row.card_id, row);
          continue;
        }
        report('update failed', error);
        // 1, 2, 4, 8分後に再送し、その後は30分ごと（チャンネルに参加させた後などに出る）
        store.minattoRetry(row.card_id, now() + (row.attempts >= 4 ? SLOW_RETRY : 60_000 * 2 ** row.attempts));
        // つながらないときは、残りのカードも同じなので、次の回にする
        if (!error.status) return;
      }
    }
  }

  let flushing = null;
  let again = false;
  // 同じカードを並行して送らないように、1本にまとめる
  function flush() {
    if (stopped) return Promise.resolve();
    if (flushing) {
      again = true;
      return flushing;
    }
    flushing = (async () => {
      try {
        do {
          again = false;
          await send();
        } while (again && !stopped);
      } catch (error) {
        report('job failed', error);
      } finally {
        flushing = null; // 続けて確かめるので、この間に来た依頼を取りこぼさない
      }
    })();
    return flushing;
  }

  // 回答待ちなのに出していないカード（使い始め、一時停止の解除）を拾う
  function sweep() {
    for (const { slug, paused } of store.listProjects()) {
      if (paused || !projects.has(slug)) continue;
      try {
        for (const id of store.unclosedCardIds(slug)) {
          if (!store.minattoPost(id) && store.getCard(id, 'human').status === 'open') store.minattoTouch(id);
        }
      } catch (error) {
        report(`job failed (${slug})`, error);
      }
    }
  }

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
    if (!projects.has(store.getCard(cardId, 'human').project) && !store.minattoPost(cardId)) return;
    store.minattoTouch(cardId);
    setImmediate(() => void flush());
  }

  // ---- 受信 ----

  const strings = (value) => value === undefined || (Array.isArray(value) && value.every((v) => typeof v === 'string'));

  function accept(a) {
    const card = store.getCard(a.ext_id, 'human');
    // 確定した直後に止まると、同じ申し込みがもう一度届く
    if (card.history.some((r) => r.by?.answer_id === a.answer_id)) return card;
    const target = projects.get(card.project);
    const row = store.minattoPost(card.id);
    if (!target || !row) fail('error.noCard', { id: card.id }, 404);
    const high = card.risk === 'high';
    // 誰が答えたかは Minatto の申告。権限は、いまの設定でもう一度確かめる
    if (a.auth !== 'passkey' || typeof a.by?.name !== 'string' || !approversFor(target, high).includes(a.by.name)) {
      fail(high ? 'slack.notAllowedHigh' : 'slack.notAllowed', {}, 403);
    }
    if (card.status === 'closed') fail('error.cardClosed', {}, 409);
    if (card.rev !== a.rev) fail('error.cardUpdated', {}, 409);
    const expected = a.expected ?? null;
    if ((card.verdict?.response_id ?? null) !== expected) fail('error.answeredByOther', {}, 409);
    if (!['approve', 'reject', 'other'].includes(a.decision) || !strings(a.selected) || !strings(a.reasons)
      || !['undefined', 'string'].includes(typeof a.note) || !['undefined', 'boolean'].includes(typeof a.notify)) fail('error.decision');
    if (actionsFor(card, { strict })[a.decision] === 'web') fail(high && a.decision === 'approve' ? 'slack.webOnly' : 'slack.webOnlyContent', {}, 403);
    // 見せていない値を、予想のまま承認しない
    if (a.decision === 'approve' && ['choice', 'compare', ...VALUE_KINDS].includes(card.kind) && !a.selected?.length) fail('notice.choose');
    return store.answer(card.id, {
      rev: a.rev,
      decision: a.decision,
      method: 'sheet',
      reasons: a.reasons ?? [],
      note: a.note ?? '',
      selected: a.decision === 'approve' ? a.selected : undefined,
    }, 'minatto', { actor: { id: `minatto:${a.by.name}`, name: a.by.name, answer_id: a.answer_id }, expected }).card;
  }

  let nudging = Promise.resolve();
  const telling = new Set(); // 連絡の途中か順番待ちの回答
  // 回答の番号はプロジェクトごとなので、カードの ID と組にする
  const answerKey = (card) => `${card.id} ${card.verdict.response_id}`;

  // まだ連絡が要るか。順番を待つ間に、AI が読んだり、閉じたり、別の回答に変わったりする
  function stillNeeded({ id, verdict }) {
    try {
      const card = store.getCard(id, 'human');
      return Boolean(card.receipt?.unread) && card.verdict?.response_id === verdict.response_id;
    } catch {
      return true; // 読めないカードは、送る側が失敗として返す
    }
  }

  // 連絡したばかりか。送っている途中のカードにも付き、失敗すると消えるので、待つのをやめる理由にはしない
  function justNudged({ id }) {
    try {
      return store.now() - (store.getCard(id, 'human').receipt?.nudged_at ?? -Infinity) < NUDGE_COOLDOWN_MS;
    } catch {
      return false;
    }
  }

  // 連絡には時間がかかるので、回答の結果を先に返す。連絡は同時に1つしかできないので、順に行う
  function tellAgent(asked) {
    const cards = asked.filter((card) => !telling.has(answerKey(card)));
    if (!cards.length) return;
    for (const card of cards) telling.add(answerKey(card));
    nudging = nudging.then(async () => {
      let skipped = [];
      for (let i = 0; i < 60 && !stopped; i += 1) {
        const needed = cards.filter(stillNeeded);
        skipped = [];
        if (!needed.length) break;
        try {
          ({ skipped } = await nudge(needed, { signal: stopping.signal }));
        } catch (error) {
          report('notifying the agent failed', error);
          skipped = needed.map((card) => ({ card_id: card.id, reason: 'failed' }));
        }
        if (skipped[0]?.reason !== 'busy') break; // Web のボタンからの連絡が終わるのを待つ
        if (i < 59) await wait(retryWait);
      }
      // AI がもう読んだときと、連絡したばかりのときは、失敗ではない。待ち切ったときは、ここで確かめる
      const waiting = new Set(cards.filter((card) => stillNeeded(card) && !justNudged(card)).map((card) => card.id));
      const failed = new Set(skipped.filter((s) => (s.reason === 'busy' ? waiting.has(s.card_id) : !['not_target', 'cooldown'].includes(s.reason))).map((s) => s.card_id));
      if (stopped) return;
      for (const card of cards) {
        // 頼み直して届いたら、前の失敗の知らせを消す
        if (failed.has(card.id)) {
          if (notices.size >= 500) notices.delete(notices.keys().next().value);
          notices.set(card.id, { response: card.verdict.response_id, text: t('minatto.notifyFailed') });
        } else if (!notices.delete(card.id)) continue;
        store.minattoTouch(card.id);
      }
      void flush();
    }).catch((error) => report('notifying the agent failed', error)).finally(() => {
      for (const card of cards) telling.delete(answerKey(card));
    });
  }

  // 回答の後で頼まれた連絡のうち、頼んだ人の回答が今も有効なカード。それ以外は null
  function toTell(item) {
    if (typeof item?.answer_id !== 'string' || !item.answer_id || typeof item.ext_id !== 'string') return null;
    if (item.auth !== 'passkey' || typeof item.by?.name !== 'string' || !store.minattoPost(item.ext_id)) return null;
    const card = store.getCard(item.ext_id, 'human');
    const target = projects.get(card.project);
    const by = card.verdict?.by;
    return target && canNotify(card) && approversFor(target, card.risk === 'high').includes(item.by.name)
      && by?.answer_id === item.answer_id && by.name === item.by.name ? card : null;
  }

  let lastAsked = new Set(); // 直前の応答にあった依頼

  // まとめて渡し、同じスレッドへは1通にする（100枚まで）。直前の応答になかった依頼があれば true。
  // 失敗した後の頼み直しがあるので、同じ依頼も受ける。もう届いた分は、送る側が10分の間は断る
  function tellLater(items) {
    const cards = new Map();
    const before = lastAsked;
    let fresh = false;
    lastAsked = new Set();
    for (const item of items) {
      const key = JSON.stringify([item?.answer_id, item?.ext_id, item?.by?.name, item?.auth]);
      if (!before.has(key)) fresh = true;
      lastAsked.add(key);
      try {
        const card = toTell(item);
        if (card) cards.set(card.id, card);
      } catch (error) {
        report('notifying the agent failed', error);
      }
    }
    const list = [...cards.values()];
    for (let i = 0; i < list.length; i += MAX_NUDGE_CARDS) tellAgent(list.slice(i, i + MAX_NUDGE_CARDS));
    return fresh;
  }

  const handled = new Map();

  // 初めて見る申し込みなら true
  async function handle(a) {
    if (typeof a?.answer_id !== 'string' || !a.answer_id || a.answer_id.length > 64
      || typeof a.ext_id !== 'string' || !/^c_[a-f0-9]{1,62}$/.test(a.ext_id)) return false;
    const fresh = !handled.has(a.answer_id);
    if (fresh) {
      let result = { answer_id: a.answer_id, ok: true };
      try {
        const card = accept(a);
        // もう一度届いた申し込みで、後から変わった回答を連絡しない
        if (a.notify === true && canNotify(card) && card.verdict?.by?.answer_id === a.answer_id) tellAgent([card]);
      } catch (error) {
        if (!(error instanceof UserError)) report('answer failed', error);
        result = { answer_id: a.answer_id, ok: false, error: error instanceof UserError ? t(error.key, error.params) : t('error.internal') };
      }
      handled.set(a.answer_id, result);
      if (handled.size > 500) handled.delete(handled.keys().next().value);
    }
    const result = handled.get(a.answer_id);
    if (store.minattoPost(a.ext_id)) {
      store.minattoResult(a.ext_id, JSON.stringify(result), fresh);
    } else {
      // こちらにないカード（控えから戻した後など）。表示を終えて、申し込みを片付ける
      let seq = 0;
      await put(a.ext_id, {
        rev: Number.isInteger(a.rev) ? a.rev : 1, state: 'withdrawn', approvers: [], card: {}, answer_result: result,
      }, { next: () => { seq = Math.max(seq + 1, now()); return seq; }, atLeast: (n) => { seq = n; } }).catch((error) => report('update failed', error));
    }
    return fresh;
  }

  async function poll() {
    let failures = 0;
    while (!stopped) {
      try {
        const { answers, notify: asked } = await api('GET', `/api/card-answers?timeout=${POLL_SECONDS}`, undefined, (POLL_SECONDS + 15) * 1000);
        if (!Array.isArray(answers)) throw new Error('GET: unexpected response');
        // 1回しか届かないので、ほかの処理で失敗しても失わないように、最初に受け取る
        const notify = Array.isArray(asked) ? asked : [];
        let fresh = tellLater(notify);
        if (failures) {
          failures = 0;
          store.minattoResume();
          void flush();
        }
        for (const answer of answers) {
          if (stopped) return;
          fresh = await handle(answer) || fresh;
        }
        if (answers.length) await flush();
        if ((answers.length || notify.length) && !fresh) await wait(repeatWait);
      } catch (error) {
        if (stopped) return;
        // 同じ失敗でログを埋めない
        if (failures % 10 === 0) report('connection failed', error);
        await wait(Math.min(retryWait * 2 ** failures, 60_000));
        failures += 1;
      }
    }
  }

  let polling = null;

  function start() {
    store.minattoForgetFailed();
    store.minattoResume();
    store.subscribe(cardChanged);
    // 止まっている間に設定から外したプロジェクトは、表示を終える。待っているカードは、いまの承認者で送り直す
    for (const { card_id: id } of store.minattoPosts()) {
      try {
        const card = store.getCard(id, 'human');
        if (!projects.has(card.project) || card.status === 'open') store.minattoTouch(id);
      } catch {
        store.minattoDrop(id);
      }
    }
    void tick();
    polling = poll();
  }

  async function stop() {
    stopped = true;
    stopping.abort();
    await Promise.allSettled([flushing, polling, nudging]);
  }

  return { start, stop, tick, flush, shares: (slug) => projects.has(slug) };
}
