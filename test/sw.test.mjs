import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// ブラウザの代わりに、サービスワーカーが使う口を差し替えて動かす
function load(overrides = {}) {
  const handlers = {};
  const stores = new Map(overrides.caches ?? []);
  const fakeCaches = {
    open: async (name) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const entries = stores.get(name);
      return {
        addAll: async (urls) => {
          if (overrides.precacheFails) throw new Error('offline');
          for (const u of urls) entries.set(u, `cached:${u}`);
        },
        match: async (u) => entries.get(u),
      };
    },
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
  };
  const shown = [];
  const badges = [];
  const posted = [];
  const opened = [];
  const calls = [];
  const self = {
    location: { origin: 'https://cards.example' },
    addEventListener: (type, fn) => { handlers[type] = fn; },
    skipWaiting: () => {},
    clients: {
      claim: () => {},
      matchAll: async () => overrides.windows ?? [],
      openWindow: async (url) => { opened.push(url); },
    },
    registration: { showNotification: async (title, options) => { shown.push({ title, ...options }); } },
    navigator: {
      setAppBadge: async (n) => { badges.push(n); },
      clearAppBadge: async () => { badges.push(0); },
    },
  };
  const context = vm.createContext({
    self, URL, JSON, Promise, caches: fakeCaches,
    fetch: async (url, init) => {
      calls.push({ url: url.url ?? url, init });
      return overrides.fetch ? overrides.fetch() : { ok: true, json: async () => ({ badge: 0 }) };
    },
  });
  const source = fs.readFileSync(new URL('../src/web/sw.js', import.meta.url), 'utf8')
    .replace('__VERSION__', 'v2')
    .replace('__ASSETS__', JSON.stringify(['/', '/app.js']));
  vm.runInContext(source, context);
  const run = async (type, event) => {
    const waits = [];
    handlers[type]({ ...event, waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
  };
  const request = async (path, method = 'GET', origin = 'https://cards.example') => {
    let response;
    handlers.fetch({ request: { url: `${origin}${path}`, method }, respondWith: (p) => { response = p; } });
    return response && response;
  };
  return { run, request, stores, shown, badges, posted, opened, calls, windows: overrides.windows };
}

test('SW：通知を表示し、バッジを回答待ちの枚数にそろえる', async () => {
  const { run, shown, badges } = load();
  const payload = { title: '🎲 game', body: '件名', tag: 'c_1', url: '/#card=c_1', badge: 3, actions: [{ action: 'approve', title: 'はい' }], token: 'T' };
  await run('push', { data: { json: () => payload } });
  assert.deepEqual(badges, [3]);
  assert.equal(shown[0].title, '🎲 game');
  assert.equal(shown[0].data.token, 'T');
  assert.deepEqual(shown[0].actions, payload.actions);
  await run('push', { data: { json: () => ({ title: 'x', badge: 0 }) } });
  assert.equal(badges.at(-1), 0);
});

test('SW：中身が読めない Push でも、通知は必ず表示する', async () => {
  const { run, shown } = load();
  await run('push', { data: { json: () => { throw new Error('bad'); } } });
  await run('push', { data: { json: () => null } });
  await run('push', {});
  assert.equal(shown.length, 3);
});

test('SW：ボタンで回答し、結果を同じカードの通知として知らせる', async () => {
  const messages = { approve: '承認しました', reject: '否認しました', failed: '回答できませんでした' };
  const notification = { title: '🎲 game', body: '件名', tag: 'c_1', data: { url: '/#card=c_1', token: 'T', messages }, close: () => {} };

  const ok = load({ fetch: async () => ({ ok: true, json: async () => ({ badge: 2 }) }) });
  await ok.run('notificationclick', { action: 'approve', notification });
  assert.equal(ok.calls[0].url, '/api/push/act');
  assert.equal(ok.calls[0].init.headers['x-cards-client'], 'web');
  assert.deepEqual(JSON.parse(ok.calls[0].init.body), { token: 'T', decision: 'approve' });
  assert.equal(ok.shown[0].title, '承認しました');
  assert.equal(ok.shown[0].tag, 'c_1');
  assert.deepEqual(ok.badges, [2], '残りの枚数にバッジを合わせる');

  const cleared = load({ fetch: async () => ({ ok: true, json: async () => ({ badge: 0 }) }) });
  await cleared.run('notificationclick', { action: 'approve', notification });
  assert.deepEqual(cleared.badges, [0]);

  const ng = load({ fetch: async () => ({ ok: false }) });
  await ng.run('notificationclick', { action: 'reject', notification });
  assert.equal(ng.shown[0].title, '回答できませんでした');
  assert.deepEqual(ng.badges, []);
});

test('SW：通知のタップで、開いている画面があればそこで開き、なければ新しく開く', async () => {
  const notification = { data: { url: '/#card=c_1' }, close: () => {} };
  const none = load();
  await none.run('notificationclick', { action: '', notification });
  assert.deepEqual(none.opened, ['https://cards.example/#card=c_1']);

  const messages = [];
  let focused = false;
  const win = { url: 'https://cards.example/', postMessage: (m) => messages.push(m), focus: async () => { focused = true; } };
  const some = load({ windows: [win] });
  await some.run('notificationclick', { action: '', notification });
  assert.equal(JSON.stringify(messages), JSON.stringify([{ type: 'open', hash: '#card=c_1' }]));
  assert.equal(focused, true);
  assert.deepEqual(some.opened, []);
});

test('SW：静的ファイルは版ごとに保存して先に返し、古い版は消す。API は素通し', async () => {
  const sw = load({ caches: [['cards-v1', new Map()], ['other', new Map()]] });
  await sw.run('install', {});
  assert.equal(sw.stores.get('cards-v2').get('/app.js'), 'cached:/app.js');
  await sw.run('activate', {});
  assert.deepEqual([...sw.stores.keys()].sort(), ['cards-v2', 'other'], 'cards- の古い版だけ消す');
  assert.equal(await sw.request('/app.js'), 'cached:/app.js');
  assert.equal(await sw.request('/api/state'), undefined, 'API は respondWith しない');
  assert.equal(await sw.request('/app.js', 'POST'), undefined);
  assert.equal(await sw.request('/app.js', 'GET', 'https://evil.example'), undefined);
});

test('SW：保存に失敗しても登録は成功し、ネットワークから読む', async () => {
  const sw = load({ precacheFails: true });
  await sw.run('install', {});
  assert.equal(sw.stores.has('cards-v2'), false);
  await sw.request('/app.js'); // 保存がないので、ネットワークの fetch に回る
  assert.equal(sw.calls.length, 1);
  assert.equal(sw.calls[0].url, 'https://cards.example/app.js');
});
