// Web Push（ホーム画面に追加した画面への直接通知）。鍵と、通知からの操作に使うトークンを扱う。
// 通知の中身は Apple・Google などの Push サービスを通るので、件名だけを載せる。
import crypto from 'node:crypto';
import { generateVAPIDKeys, sendNotification } from 'web-push';

// VAPID の連絡先。Push サービスに渡るので、個人や自分のホストの情報は入れない
const VAPID_SUBJECT = 'https://github.com/youaoi/swipe-decision-cards-mcp';
const ACTION_TTL = 24 * 3600_000;
const PUSH_TTL_SECONDS = 3600;

// 通知のボタンから回答できるカード：1枚ずつ受ける通常カードで、重要でも選択式でもないもの
export const canAct = (card) => card.urgency === 'normal' && card.risk !== 'high' && card.kind === 'yesno';

export function createPush({ store, sender = sendNotification, now = () => Date.now() }) {
  // CLI（auth reset）が別プロセスから鍵を消すので、毎回 DB を読む
  const vapid = () => JSON.parse(store.secret('vapid', () => JSON.stringify(generateVAPIDKeys())));
  const actionKey = () => store.secret('push_action_key', () => crypto.randomBytes(32).toString('base64url'));

  const sign = (body) => crypto.createHmac('sha256', actionKey()).update(body).digest('base64url');

  // カードと版と購読に結びついた、期限つきのトークン。通知（暗号化されて届く）にだけ入れる。
  // 購読を消す（端末の削除・リセット）と、その端末に届いたトークンも使えなくなる
  function actionToken(cardId, rev, subscriptionId) {
    const body = `${cardId}.${rev}.${now() + ACTION_TTL}.${subscriptionId}`;
    return `${body}.${sign(body)}`;
  }

  function verifyAction(token) {
    const parts = String(token ?? '').split('.');
    if (parts.length !== 5) return null;
    const [cardId, rev, expires, subscriptionId, signature] = parts;
    const expected = Buffer.from(sign(`${cardId}.${rev}.${expires}.${subscriptionId}`));
    const given = Buffer.from(signature);
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
    if (Number(expires) < now() || !/^c_[a-f0-9]+$/.test(cardId) || !Number.isInteger(Number(rev))) return null;
    return { cardId, rev: Number(rev), subscriptionId };
  }

  // 購読が無効になっていたら（404・410）、呼び出し側が消せるように gone を付けて投げ直す
  async function send(subscription, payload, { urgent = false } = {}) {
    const { publicKey, privateKey } = vapid();
    try {
      await sender(
        { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
        JSON.stringify(payload),
        {
          vapidDetails: { subject: VAPID_SUBJECT, publicKey, privateKey },
          TTL: PUSH_TTL_SECONDS,
          urgency: urgent ? 'high' : 'normal',
          timeout: 10_000,
        },
      );
    } catch (error) {
      if (error.statusCode === 404 || error.statusCode === 410) error.gone = true;
      throw error;
    }
  }

  return {
    get publicKey() { return vapid().publicKey; },
    actionToken, verifyAction, send,
  };
}
