// ブラウザ標準の WebAuthn を呼ぶための変換。値はサーバーが検証する。

export const encode = (buffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const decode = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export const supported = () => Boolean(window.PublicKeyCredential && window.isSecureContext);

const serialize = (credential, fields) => ({
  id: credential.id,
  rawId: encode(credential.rawId),
  type: credential.type,
  authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
  clientExtensionResults: credential.getClientExtensionResults(),
  response: Object.fromEntries(Object.entries(fields)
    .filter(([, value]) => value !== null)
    .map(([key, value]) => [key, value instanceof ArrayBuffer ? encode(value) : value])),
});

export async function createPasskey(options) {
  const credential = await navigator.credentials.create({
    publicKey: {
      ...options,
      challenge: decode(options.challenge),
      user: { ...options.user, id: decode(options.user.id) },
      excludeCredentials: (options.excludeCredentials ?? []).map((c) => ({ ...c, id: decode(c.id) })),
    },
  });
  const { response } = credential;
  return serialize(credential, {
    clientDataJSON: response.clientDataJSON,
    attestationObject: response.attestationObject,
    transports: response.getTransports?.() ?? [],
  });
}

// challenge は base64url の文字列。rpId は画面のホスト名になる
export async function getPasskey(challenge) {
  const credential = await navigator.credentials.get({
    publicKey: { challenge: decode(challenge), userVerification: 'required' },
  });
  const { response } = credential;
  return serialize(credential, {
    clientDataJSON: response.clientDataJSON,
    authenticatorData: response.authenticatorData,
    signature: response.signature,
    userHandle: response.userHandle,
  });
}

// 「一度きりの値 + 送り先 + 内容」を署名の対象にする（サーバーと同じ作り方）
export const actionChallenge = async (nonce, url, body) =>
  encode(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${nonce}\n${url}\n${JSON.stringify(body)}`)));
