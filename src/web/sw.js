// Web Push の表示と通知からの操作、そして画面の静的ファイルのキャッシュ。
// VERSION と ASSETS はサーバーが配信のときに差し込む（ファイルの中身が変わると VERSION も変わる）
const VERSION = '__VERSION__';
const ASSETS = JSON.parse('__ASSETS__');
const CACHE = `cards-${VERSION}`;

// 版ごとに、静的ファイルを丸ごと保存する。1つでも取れなければ何も保存せず、通常どおりネットワークから読む。
// 失敗しても、Push のための登録は成功させる
async function precache() {
  try {
    await (await caches.open(CACHE)).addAll(ASSETS);
  } catch {
    await caches.delete(CACHE);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('cards-') && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

// 画面の静的ファイルは、保存した同じ版のものを先に返す。API と添付はいつもネットワーク
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || !ASSETS.includes(url.pathname)) return;
  event.respondWith((async () => (await (await caches.open(CACHE)).match(url.pathname)) || fetch(request))());
});

// アイコンのバッジを回答待ちの枚数にそろえる
async function setBadge(n) {
  if (!Number.isInteger(n) || !('setAppBadge' in self.navigator)) return;
  await (n > 0 ? self.navigator.setAppBadge(n) : self.navigator.clearAppBadge()).catch(() => {});
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    const parsed = event.data?.json();
    if (parsed && typeof parsed === 'object') data = parsed;
  } catch {
    data = {};
  }
  event.waitUntil((async () => {
    await setBadge(data.badge);
    // iOS では、届いた通知は必ず表示する必要がある
    await self.registration.showNotification(data.title || 'Decision Cards', {
      body: data.body || '',
      tag: data.tag,
      icon: '/icon-192.png',
      actions: data.actions,
      data: { url: data.url || '/', token: data.token, messages: data.messages },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { url, token, messages } = event.notification.data ?? {};
  if (event.action === 'approve' || event.action === 'reject') {
    event.waitUntil(answer(event.notification, token, event.action, messages));
  } else {
    event.waitUntil(open(url));
  }
});

// 通知のボタンから回答する。結果は、同じカードの通知を置き換えて知らせる
async function answer(notification, token, decision, messages = {}) {
  let message = messages.failed ?? '';
  try {
    const res = await fetch('/api/push/act', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-cards-client': 'web' },
      body: JSON.stringify({ token, decision }),
    });
    if (res.ok) {
      message = messages[decision] ?? '';
      const body = await res.json?.().catch(() => null);
      await setBadge(body?.badge);
    }
  } catch {
    // 通信できなかった場合は、失敗の通知を出す
  }
  await self.registration.showNotification(message || notification.title, {
    body: notification.body,
    tag: notification.tag,
    icon: '/icon-192.png',
    data: { url: notification.data?.url ?? '/' },
  });
}

async function open(path) {
  const target = new URL(path || '/', self.location.origin);
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const existing = windows.find((w) => new URL(w.url).origin === target.origin);
  if (existing) {
    existing.postMessage({ type: 'open', hash: target.hash });
    await existing.focus();
    return;
  }
  await self.clients.openWindow(target.href);
}
