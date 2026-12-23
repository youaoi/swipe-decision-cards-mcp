// 回答画面のパスキー認証。端末の登録、ログイン、登録コード、添付の署名 URL を扱う。
// 端末登録とログインは system.sqlite に置き、CLI（auth code / auth reset）からも使う。
import crypto from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { fail } from './errors.mjs';

// slack は、Web のログインを Slack にする（slack-auth.mjs）
export const AUTH_MODES = ['off', 'on', 'strict', 'slack'];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS auth_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS auth_credentials(
  id TEXT PRIMARY KEY, public_key BLOB NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL,
  name TEXT NOT NULL, seen_notice INTEGER NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS auth_sessions(
  hash TEXT PRIMARY KEY, credential_id TEXT NOT NULL, expires_at INTEGER NOT NULL, max_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS auth_codes(
  id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, expires_at INTEGER NOT NULL, failures INTEGER NOT NULL DEFAULT 0);
`;

const DAY = 24 * 3600_000;
const SESSION_IDLE = 30 * DAY;
const SESSION_MAX = 90 * DAY;
const CODE_TTL = 5 * 60_000;
const CODE_ATTEMPTS = 5;
const CHALLENGE_TTL = 5 * 60_000;
const MAX_CHALLENGES = 200;
const FILE_URL_HOUR = 3600;
// ES256 と RS256。指定しないと、ライブラリが実験的な API を調べて警告を出す
const ALGORITHMS = [-7, -257];

const sha256 = (value) => crypto.createHash('sha256').update(value).digest();
const hex = (value) => sha256(value).toString('hex');
const random = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

export const deviceName = (userAgent = '') =>
  ['iPhone', 'iPad', 'Android', 'Windows', 'Macintosh', 'Linux']
    .find((name) => userAgent.includes(name))?.replace('Macintosh', 'Mac') ?? 'Browser';

export function createAuth({ store, now = () => Date.now(), log = console.error }) {
  const { db } = store;
  db.exec(SCHEMA);

  // 一度きりの値。再起動で消えてよいので、メモリに持つ。
  // ログインの値は未ログインでも作れるので、種類ごとに分ける（登録や操作の確認を押し出されないように）
  const challenges = { login: new Map(), register: new Map(), action: new Map() };
  function put(type, key, value = {}) {
    const map = challenges[type];
    for (const [k, v] of map) if (v.expires < now()) map.delete(k);
    if (map.size >= MAX_CHALLENGES) map.delete(map.keys().next().value);
    map.set(key, { ...value, expires: now() + CHALLENGE_TTL });
  }
  function take(type, key) {
    const value = challenges[type].get(key);
    if (!value) return null;
    challenges[type].delete(key);
    return value.expires < now() ? null : value;
  }

  // CLI が別プロセスから書き換えるので、毎回 DB を読む
  function meta(key) {
    const row = db.prepare('SELECT value FROM auth_meta WHERE key = ?').get(key);
    if (row) return row.value;
    db.prepare('INSERT OR IGNORE INTO auth_meta VALUES(?,?)').run(key, random());
    return db.prepare('SELECT value FROM auth_meta WHERE key = ?').get(key).value;
  }

  const count = () => db.prepare('SELECT COUNT(*) AS n FROM auth_credentials').get().n;
  const credential = (id) => db.prepare('SELECT * FROM auth_credentials WHERE id = ?').get(String(id ?? ''));

  const devices = (currentId) =>
    db.prepare('SELECT id, name, created_at, last_used_at FROM auth_credentials ORDER BY created_at').all()
      .map((row) => ({ ...row, current: row.id === currentId }));

  // ---- 登録コード ----

  // Mac のコマンドは、端末が1台もないときだけコードを出す
  function issueCode({ fromCli = false } = {}) {
    if (fromCli && count()) fail('error.codeHasDevices', {}, 409);
    const code = String(crypto.randomInt(1_000_000)).padStart(6, '0');
    const expiresAt = now() + CODE_TTL;
    db.prepare('DELETE FROM auth_codes').run();
    db.prepare('INSERT INTO auth_codes(hash, expires_at) VALUES(?,?)').run(hex(code), expiresAt);
    store.addNotice('auth.code');
    return { code, expires_at: new Date(expiresAt).toISOString() };
  }

  // 押し間違えたコードを、期限を待たずに使えなくする
  const cancelCode = () => { db.prepare('DELETE FROM auth_codes').run(); };

  function checkCode(input) {
    const row = db.prepare('SELECT * FROM auth_codes ORDER BY id DESC').get();
    if (!row || row.expires_at < now() || row.failures >= CODE_ATTEMPTS) fail('error.code', {}, 403);
    if (row.hash !== hex(String(input ?? ''))) {
      db.prepare('UPDATE auth_codes SET failures = failures + 1 WHERE id = ?').run(row.id);
      // 他の端末に使えなくされた場合にも気付けるようにする
      if (row.failures + 1 === CODE_ATTEMPTS) store.addNotice('auth.codeFailed');
      fail('error.code', {}, 403);
    }
    return row.id;
  }

  // ---- ログイン ----

  function createSession(credentialId) {
    const token = random();
    db.prepare('DELETE FROM auth_sessions WHERE expires_at < ?').run(now());
    db.prepare('INSERT INTO auth_sessions VALUES(?,?,?,?)')
      .run(hex(token), credentialId, now() + SESSION_IDLE, now() + SESSION_MAX);
    return token;
  }

  // 使うたびに期限を延ばす（最長は変えない）
  function session(authorization) {
    const token = /^Bearer (\S+)$/.exec(String(authorization ?? ''))?.[1];
    if (!token) return null;
    const hash = hex(token);
    const row = db.prepare(`SELECT s.* FROM auth_sessions s JOIN auth_credentials c ON c.id = s.credential_id
      WHERE s.hash = ?`).get(hash);
    if (!row || row.expires_at < now()) return null;
    const next = Math.min(now() + SESSION_IDLE, row.max_at);
    if (next - row.expires_at > 3600_000) {
      db.prepare('UPDATE auth_sessions SET expires_at = ? WHERE hash = ?').run(next, hash);
      db.prepare('UPDATE auth_credentials SET last_used_at = ? WHERE id = ?').run(new Date(now()).toISOString(), row.credential_id);
    }
    return { hash, credentialId: row.credential_id };
  }

  const logout = (current) => db.prepare('DELETE FROM auth_sessions WHERE hash = ?').run(current.hash);

  // ---- 端末の登録 ----

  async function registerOptions(code, rp) {
    const codeId = checkCode(code);
    const options = await generateRegistrationOptions({
      rpName: 'Decision Cards',
      rpID: rp.rpID,
      userName: 'Decision Cards',
      // 同じ値にしておくと、リセット後の再登録で古いパスキーが置き換わる
      userID: Buffer.from(meta('user_id'), 'base64url'),
      attestationType: 'none',
      supportedAlgorithmIDs: ALGORITHMS,
      excludeCredentials: db.prepare('SELECT id, transports FROM auth_credentials').all()
        .map((row) => ({ id: row.id, transports: JSON.parse(row.transports) })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    const ticket = random();
    put('register', ticket, { challenge: options.challenge, codeId });
    return { options, ticket };
  }

  async function register({ ticket, response }, rp, userAgent) {
    const pending = take('register', String(ticket ?? ''));
    if (!pending) fail('error.passkeyExpired', {}, 403);
    let result;
    try {
      result = await verifyRegistrationResponse({
        response,
        expectedChallenge: pending.challenge,
        expectedOrigin: rp.origin,
        expectedRPID: rp.rpID,
        requireUserVerification: true,
        supportedAlgorithmIDs: ALGORITHMS,
      });
    } catch (error) {
      log(`[swipe-decision-cards] passkey registration failed: ${error.message}`);
      fail('error.passkey', {}, 403);
    }
    if (!result.verified) fail('error.passkey', {}, 403);
    const { id, publicKey, counter, transports } = result.registrationInfo.credential;
    const name = deviceName(userAgent);
    // 最初の端末（リセット後を含む）には、それまでのお知らせも見せる
    const seen = count() ? store.lastNoticeId() : 0;
    const at = new Date(now()).toISOString();
    // コードは1回限り。端末を保存できなかったときは、コードも残す
    db.exec('BEGIN IMMEDIATE');
    try {
      const used = db.prepare('DELETE FROM auth_codes WHERE id = ? AND expires_at >= ?').run(pending.codeId, now());
      if (!used.changes) fail('error.code', {}, 403);
      db.prepare('INSERT INTO auth_credentials VALUES(?,?,?,?,?,?,?,?)')
        .run(id, publicKey, counter, JSON.stringify(transports ?? []), name, seen, at, at);
      store.addNotice('auth.registered', { name });
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return createSession(id);
  }

  // ---- ログインと、操作ごとの確認 ----

  async function loginOptions(rp) {
    const options = await generateAuthenticationOptions({ rpID: rp.rpID, userVerification: 'required' });
    put('login', options.challenge);
    return { options };
  }

  async function verify(response, expectedChallenge, rp) {
    const row = credential(response?.id);
    if (!row) fail('error.passkeyUnknown', {}, 403);
    let result;
    try {
      result = await verifyAuthenticationResponse({
        response,
        expectedChallenge,
        expectedOrigin: rp.origin,
        expectedRPID: rp.rpID,
        credential: {
          id: row.id, publicKey: new Uint8Array(row.public_key), counter: row.counter, transports: JSON.parse(row.transports),
        },
        requireUserVerification: true,
      });
    } catch (error) {
      log(`[swipe-decision-cards] passkey check failed: ${error.message}`);
      fail('error.passkey', {}, 403);
    }
    if (!result.verified) fail('error.passkey', {}, 403);
    db.prepare('UPDATE auth_credentials SET counter = ?, last_used_at = ? WHERE id = ?')
      .run(result.authenticationInfo.newCounter, new Date(now()).toISOString(), row.id);
    return row.id;
  }

  async function login({ response }, rp) {
    const id = await verify(response, (challenge) => Boolean(take('login', challenge)), rp);
    return createSession(id);
  }

  function nonce(current) {
    const value = random();
    put('action', value, { session: current.hash });
    return { nonce: value };
  }

  // 署名の対象は「一度きりの値 + 送り先 + 内容」。違う内容には使い回せない
  async function confirm(current, url, body, rp) {
    const { assertion, ...rest } = body;
    if (!assertion) fail('error.passkeyRequired', {}, 403);
    const pending = take('action', String(assertion.nonce ?? ''));
    if (!pending || pending.session !== current.hash) fail('error.passkeyExpired', {}, 403);
    const expected = sha256(`${assertion.nonce}\n${url}\n${JSON.stringify(rest)}`).toString('base64url');
    await verify(assertion.response, expected, rp);
  }

  // ---- 端末の削除、お知らせ、リセット ----

  // 全部消すのは Mac のコマンド（reset）だけにする
  function removeDevice(id) {
    const row = credential(id);
    if (!row) fail('error.deviceNotFound', {}, 404);
    if (count() === 1) fail('error.lastDevice', {}, 409);
    db.prepare('DELETE FROM auth_sessions WHERE credential_id = ?').run(row.id);
    db.prepare('DELETE FROM auth_credentials WHERE id = ?').run(row.id);
    store.deletePushSubscriptions(row.id);
    store.addNotice('auth.removed', { name: row.name });
  }

  const unseen = (credentialId) => store.authNotices(credential(credentialId)?.seen_notice ?? 0);
  const markSeen = (credentialId, noticeId) =>
    db.prepare('UPDATE auth_credentials SET seen_notice = MAX(seen_notice, ?) WHERE id = ?')
      .run(Number.isInteger(noticeId) ? noticeId : 0, credentialId);

  // 端末の登録とログインだけを消す。カードと設定は残る
  function reset() {
    const removed = count();
    db.exec('DELETE FROM auth_sessions; DELETE FROM auth_codes; DELETE FROM auth_credentials');
    db.prepare("DELETE FROM auth_meta WHERE key = 'file_key'").run();
    // Slack ログインも消す（--auth slack を使ったことがなければ、表はない）
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'slack_sessions'").get()) {
      db.exec('DELETE FROM slack_sessions');
    }
    db.prepare("DELETE FROM settings WHERE key IN ('push_action_key', 'vapid')").run();
    store.deletePushSubscriptions();
    Object.values(challenges).forEach((map) => map.clear());
    store.addNotice('auth.reset');
    return removed;
  }

  // ---- 添付の署名 URL ----

  const sign = (path, expires) =>
    crypto.createHmac('sha256', meta('file_key')).update(`${path}\n${expires}`).digest('base64url');

  // 画面の定期読み込みで URL が変わらないように、期限は時刻の区切りにそろえる（1〜2時間有効）
  function signFile(path) {
    const expires = (Math.floor(now() / 1000 / FILE_URL_HOUR) + 2) * FILE_URL_HOUR;
    return `${path}?e=${expires}&s=${sign(path, expires)}`;
  }

  function checkFile(path, params) {
    const expires = Number(params.get('e'));
    const given = Buffer.from(params.get('s') ?? '');
    if (!Number.isInteger(expires) || expires < now() / 1000) return false;
    const expected = Buffer.from(sign(path, expires));
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  }

  return {
    count, devices, issueCode, cancelCode, registerOptions, register, loginOptions, login, session, logout, nonce, confirm,
    removeDevice, unseen, markSeen, reset, signFile, checkFile,
  };
}
