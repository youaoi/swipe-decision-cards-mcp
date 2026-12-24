// --auth slack: Web のログインを Sign in with Slack（OpenID Connect）にする。
// 戻り先はブラウザが開くので、こちらから Slack へ接続できれば使える。
import crypto from 'node:crypto';
import { fail } from './errors.mjs';
import { needsHighRole } from './web/kinds.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS slack_sessions(
  hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, expires_at INTEGER NOT NULL);
`;

const SESSION_TTL = 24 * 3600_000;
const STATE_TTL = 10 * 60_000;
const TICKET_TTL = 60_000;
const DENIED_COOLDOWN = 10_000;
// ログイン前の人も state を作れるので、ログイン中の人の分が押し出されない大きさにする
const MAX_PENDING = 10_000;
// __Host- は、ほかのサブドメインから同じ名前の Cookie を差し込めないようにする
const STATE_COOKIE = '__Host-cards_slack_state';

const random = () => crypto.randomBytes(32).toString('base64url');
const hex = (value) => crypto.createHash('sha256').update(value).digest('hex');
const cookie = (value, maxAge) => `${STATE_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
// ログインを始めたブラウザだけが持つ値
const hasState = (cookies, state) => String(cookies ?? '').split(';').some((part) => part.trim() === `${STATE_COOKIE}=${state}`);

// id_token は Slack から TLS で直接受け取ったものなので、署名は確かめず中身だけ読む
function claims(idToken) {
  try {
    return JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return {};
  }
}

export function createSlackAuth({ store, slack, clientId, clientSecret, webUrl, now = () => Date.now(), log = console.error }) {
  const { db } = store;
  db.exec(SCHEMA);
  const redirectUri = `${webUrl}/auth/slack/callback`;

  // 一度きりの値。再起動で消えてよいので、メモリに持つ
  const states = new Map();
  const tickets = new Map();
  function put(map, key, value, ttl) {
    for (const [k, v] of map) if (v.expires < now()) map.delete(k);
    if (map.size >= MAX_PENDING) map.delete(map.keys().next().value);
    map.set(key, { ...value, expires: now() + ttl });
  }
  function take(map, key) {
    const value = map.get(key);
    map.delete(key);
    return value && value.expires >= now() ? value : null;
  }

  // card があれば、ログインの後にそのカードを開く
  async function start(card) {
    const target = /^c_[a-f0-9]+$/.test(card ?? '') ? card : null;
    let team;
    try {
      team = await slack.team();
    } catch (error) {
      // ホーム画面のアプリには戻る操作がないので、エラーの画面ではなくログイン画面に戻す
      log(`[swipe-decision-cards] Slack login failed: ${error.message}`);
      return { location: `/#slack-error=failed${target ? `&card=${target}` : ''}`, cookie: cookie('', 0) };
    }
    const state = random();
    const nonce = random();
    put(states, state, { card: target, nonce }, STATE_TTL);
    const url = new URL('https://slack.com/openid/connect/authorize');
    url.search = new URLSearchParams({
      response_type: 'code', scope: 'openid profile', client_id: clientId, redirect_uri: redirectUri, state, nonce, team,
    });
    return { location: url.href, cookie: cookie(state, STATE_TTL / 1000) };
  }

  // 戻り値は、次に開く画面。state は、ログインを始めたブラウザの Cookie と一致するものだけ受け付ける
  async function callback(params, cookies) {
    const state = params.get('state') ?? '';
    const pending = hasState(cookies, state) ? take(states, state) : null;
    if (!pending) return '/#slack-error=expired';
    const card = pending.card ? `&card=${pending.card}` : '';
    if (!params.get('code')) return `/#slack-error=denied${card}`;
    try {
      const { access_token: token, id_token: idToken } = await slack.api('openid.connect.token', {
        client_id: clientId, client_secret: clientSecret, code: params.get('code'),
        redirect_uri: redirectUri, grant_type: 'authorization_code',
      }, { token: null });
      const { nonce, aud } = claims(idToken);
      if (nonce !== pending.nonce || aud !== clientId) throw new Error('unexpected id_token');
      const who = await slack.api('openid.connect.userInfo', {}, { token });
      const userId = who['https://slack.com/user_id'];
      if (!userId || who['https://slack.com/team_id'] !== await slack.team()) return `/#slack-error=team${card}`;
      const ticket = random();
      put(tickets, ticket, { userId, name: who.name || userId, state }, TICKET_TTL);
      return `/#slack=${ticket}${card}`;
    } catch (error) {
      log(`[swipe-decision-cards] Slack login failed: ${error.message}`);
      return `/#slack-error=failed${card}`;
    }
  }

  // セッションの値は URL に載せず、1回限りの引換券と交換する。
  // 引換券の入った URL を他人に開かせてログインさせられないように、始めたブラウザの Cookie も求める
  function exchange(ticket, cookies) {
    const found = take(tickets, String(ticket ?? ''));
    if (!found || !hasState(cookies, found.state)) fail('auth.slack.error.expired', {}, 403);
    const token = random();
    db.prepare('DELETE FROM slack_sessions WHERE expires_at < ?').run(now());
    db.prepare('INSERT INTO slack_sessions VALUES(?,?,?,?)').run(hex(token), found.userId, found.name, now() + SESSION_TTL);
    return { token, cookie: cookie('', 0) };
  }

  function session(authorization) {
    const token = /^Bearer (\S+)$/.exec(String(authorization ?? ''))?.[1];
    if (!token) return null;
    const hash = hex(token);
    const row = db.prepare('SELECT * FROM slack_sessions WHERE hash = ? AND expires_at >= ?').get(hash, now());
    return row ? { hash, userId: row.user_id, name: row.name, admin: slack.isAdmin(row.user_id) } : null;
  }

  const logout = (current) => db.prepare('DELETE FROM slack_sessions WHERE hash = ?').run(current.hash);

  const unavailable = (error) => {
    log(`[swipe-decision-cards] Slack permission check failed: ${error.message}`);
    fail('slack.checkFailed', {}, 502);
  };
  // Web が使う役割と権限。Slack に確かめられなければ、502 で返す（画面は前の表示を残す）
  const roleFor = (userId, slug) => slack.roleFor(userId, slug).catch(unavailable);
  const permits = (userId, slug, high, options) => slack.permits(userId, slug, high, options).catch(unavailable);

  // 重要な承認の拒否と確認の失敗は少しの間覚え、同時の確認はまとめる（連打で Slack の回数制限を使い切らせない）。許可は覚えない
  const denied = new Map();
  const checking = new Map();
  const broken = new Map();
  async function permitsHigh(userId, slug) {
    const key = `${userId}:${slug}`;
    if ((denied.get(key) ?? 0) > now()) return false;
    if ((broken.get(key) ?? 0) > now()) fail('slack.checkFailed', {}, 502);
    let work = checking.get(key);
    if (!work) {
      work = permits(userId, slug, true, { fresh: true }).then((allowed) => {
        for (const [k, until] of denied) if (until <= now()) denied.delete(k);
        if (!allowed) denied.set(key, now() + DENIED_COOLDOWN);
        return allowed;
      }, (error) => {
        for (const [k, until] of broken) if (until <= now()) broken.delete(k);
        broken.set(key, now() + DENIED_COOLDOWN);
        throw error;
      }).finally(() => checking.delete(key));
      checking.set(key, work);
    }
    return work;
  }

  // 重要な承認（重要カードと、危険の印が付くコマンド）は、重要承認者と管理者だけ。毎回 Slack に問い合わせる
  async function checkAnswer(current, card, decision) {
    // 重要カードはどの回答も、危険な command は承認に、重要承認者か管理者が要る
    const high = card.risk === 'high' || (decision === 'approve' && needsHighRole(card));
    const allowed = high ? await permitsHigh(current.userId, card.project) : await permits(current.userId, card.project, false);
    if (!allowed) fail(high ? 'slack.notAllowedHigh' : 'slack.notAllowed', {}, 403);
    return { id: current.userId, name: current.name };
  }

  return { start, callback, exchange, session, logout, checkAnswer, roleFor, permits };
}
