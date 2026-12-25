// デモ動画（英語・日本語）を撮って demo(.ja).mp4 と demo(.ja).gif を書き出す。build.mjs から呼ぶ。
//
// 右の電話の中は本物のアプリ（iframe）。左の記録は、本物の MCP の口を呼んだ結果をそのまま出している。
// 通知は手元の受け口で受け取り、届いた題と本文を表示する。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEXT, makeSamples } from './cover.mjs';
import { ANSWERED, CARDS, assetsDir, connectAgent, drag, startDemo, startNtfyCatcher } from './lib.mjs';
import { COLORS } from './pages.mjs';

const STAGE = { width: 800, height: 680 };
const PHONE = { width: 340, height: 640 };

const STEPS = {
  en: [
    ['Agents queue their questions', 'They create cards over MCP and keep working.'],
    ['You get a notification', 'Urgent cards notify at once.'],
    ['You swipe to decide', 'Right to approve, left to reject.'],
    ['Agents read the answers', 'And your screen shows them as read.'],
  ],
  ja: [
    ['AI が質問を積む', 'MCP でカードを作り、作業を続けます。'],
    ['通知が届く', '緊急のカードはすぐに届きます。'],
    ['スワイプで判断', '右で承認、左で否認。'],
    ['AI が回答を読む', '読まれた回答には既読がつきます。'],
  ],
};

const SUBS = {
  en: { command: 'Check the exact command before it runs.', video: 'Compare videos with a slider.', audio: 'Compare sounds on waveforms.' },
  ja: { command: 'コマンドは、中身を確かめて承認します。', video: '動画は、境目を動かして比べます。', audio: '音声は、波形を見て聴き比べます。' },
};

const COMMAND = {
  en: { title: 'Publish a new build', question: 'I will run this command. OK?', command: 'rm -rf dist && npm run build && npm publish', cwd: '~/work/trail-app', yes_label: 'Run it', no_label: 'Wait', yes_reason: 'All tests passed' },
  ja: { title: '新しいビルドを公開', question: 'このコマンドを実行します。よいですか？', command: 'rm -rf dist && npm run build && npm publish', cwd: '~/work/trail-app', yes_label: '実行する', no_label: '待つ', yes_reason: 'テストがすべて成功したため' },
};

const stageHtml = (lang) => `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><style>
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: ${STAGE.width}px; height: ${STAGE.height}px; overflow: hidden; }
body { background: ${COLORS.paper}; color: ${COLORS.text}; font-family: -apple-system, 'Hiragino Sans', sans-serif; -webkit-font-smoothing: antialiased; cursor: none; }
.mono, #log { font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace; }
.side { position: absolute; left: 28px; top: 24px; width: 376px; bottom: 24px; display: flex; flex-direction: column; }
.name { font-size: 13px; color: ${COLORS.accent}; }
.bars { display: flex; gap: 6px; margin-top: 14px; }
.bars i { flex: 1; height: 5px; border-radius: 3px; background: #d9d5cb; }
.bars i.on { background: ${COLORS.text}; }
h1 { margin-top: 16px; display: flex; align-items: center; gap: 12px; font-size: 25px; line-height: 1.2; height: 60px; }
h1 b { flex: none; width: 38px; height: 38px; border-radius: 50%; background: ${COLORS.text}; color: #fff; font-size: 21px; display: grid; place-items: center; }
#sub { font-size: 16px; line-height: 1.45; color: ${COLORS.muted}; height: 48px; }
.term { margin-top: 14px; flex: 1; min-height: 0; background: ${COLORS.ink}; border-radius: 14px; padding: 12px 16px; display: flex; flex-direction: column; }
.term p { font-size: 12px; color: #8d889c; padding-bottom: 8px; }
#log { flex: 1; overflow: hidden; display: flex; flex-direction: column; justify-content: flex-start; font-size: 11.2px; line-height: 1.44; color: #e8e6f0; white-space: pre; }
#log .a { color: #b3a5f5; } #log .s { color: #8fe0b8; } #log .v { color: #ffb86b; } #log .c { color: #8d889c; }
#log div.call { margin-top: 3px; }
.phone { position: absolute; left: 430px; top: 10px; width: ${PHONE.width + 20}px; height: ${PHONE.height + 20}px; background: #0c0b10; border-radius: 40px; padding: 10px; box-shadow: 0 18px 36px rgba(30, 25, 50, .22); }
.screen { position: relative; width: ${PHONE.width}px; height: ${PHONE.height}px; border-radius: 30px; overflow: hidden; background: #f0f2f4; }
iframe { display: block; width: 100%; height: 100%; border: 0; }
#push { position: absolute; left: 8px; right: 8px; top: 8px; background: #fff; border-radius: 18px; padding: 11px 13px; box-shadow: 0 8px 24px rgba(20, 15, 40, .28); display: grid; grid-template-columns: 34px 1fr; gap: 1px 10px; transform: translateY(-140%); transition: transform .35s cubic-bezier(.2, .8, .2, 1); }
#push.on { transform: none; }
#push .app { grid-row: span 3; width: 34px; height: 34px; border-radius: 9px; background: ${COLORS.text}; color: #fff; display: grid; place-items: center; }
#push svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; }
#push small { font-size: 11.5px; color: ${COLORS.muted}; display: flex; justify-content: space-between; }
#push strong { font-size: 14px; line-height: 1.3; }
#push span.body { font-size: 13px; line-height: 1.35; color: #3d434c; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
#dot { position: absolute; left: -19px; top: -19px; width: 38px; height: 38px; border-radius: 50%; background: rgba(33, 38, 46, .3); border: 2px solid rgba(255, 255, 255, .9); box-shadow: 0 2px 8px rgba(0, 0, 0, .25); pointer-events: none; opacity: 0; transition: opacity .2s, width .1s, height .1s, left .1s, top .1s; z-index: 9; }
#dot.on { opacity: 1; }
#dot.down { width: 30px; height: 30px; left: -15px; top: -15px; background: rgba(33, 38, 46, .5); }
</style></head><body>
<div class="side">
  <p class="name mono">swipe-decision-cards-mcp</p>
  <div class="bars"><i></i><i></i><i></i><i></i></div>
  <h1><b id="num"></b><span id="title"></span></h1>
  <p id="sub"></p>
  <div class="term"><p class="mono">AI agents → MCP</p><div id="log"></div></div>
</div>
<div class="phone"><div class="screen">
  <iframe id="app" src="/"></iframe>
  <div id="push"><span class="app"><svg viewBox="0 0 24 24"><path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7 2.5 7h-17S6 15 6 9M10 20a2.2 2.2 0 0 0 4 0"/></svg></span>
    <small><span>ntfy</span><span>${lang === 'ja' ? '今' : 'now'}</span></small><strong></strong><span class="body"></span></div>
</div></div>
<div id="dot"></div>
<script>
const $ = (id) => document.getElementById(id);
const frame = $('app');
const dot = $('dot');
const move = (x, y) => { dot.style.transform = 'translate(' + x + 'px,' + y + 'px)'; };
const press = (down) => dot.classList.toggle('down', down);
addEventListener('pointermove', (e) => move(e.clientX, e.clientY));
addEventListener('pointerdown', () => press(true));
addEventListener('pointerup', () => press(false));
frame.addEventListener('load', () => {
  const inner = frame.contentWindow;
  const offset = () => frame.getBoundingClientRect();
  inner.addEventListener('pointermove', (e) => move(e.clientX + offset().left, e.clientY + offset().top), true);
  inner.addEventListener('pointerdown', () => press(true), true);
  inner.addEventListener('pointerup', () => press(false), true);
});
window.stage = {
  step(n, title, sub) {
    document.querySelectorAll('.bars i').forEach((bar, i) => bar.classList.toggle('on', i < n));
    $('num').textContent = n; $('title').textContent = title; $('sub').textContent = sub;
  },
  sub(text) { $('sub').textContent = text; },
  log(html, cls) { const line = document.createElement('div'); line.className = cls || ''; line.innerHTML = html; $('log').append(line); },
  dot(on) { dot.classList.toggle('on', on); },
  push(title, body, hash) {
    $('push').querySelector('strong').textContent = title;
    $('push').querySelector('.body').textContent = body;
    $('push').classList.add('on');
    $('push').onclick = () => { $('push').classList.remove('on'); frame.contentWindow.location.hash = hash; };
  },
};
</script></body></html>`;

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function encode(frames, dir, suffix) {
  const list = frames.map((f, i) => {
    const next = frames[i + 1] ?? { t: f.t + 0.1 };
    return `file '${f.file}'\nduration ${Math.max(next.t - f.t, 0.001).toFixed(4)}`;
  }).join('\n');
  const listFile = path.join(dir, `frames${suffix}.txt`);
  fs.writeFileSync(listFile, `${list}\nfile '${frames.at(-1).file}'\n`);
  const ffmpeg = (...args) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
  const mp4 = path.join(assetsDir, `demo${suffix}.mp4`);
  const gif = path.join(assetsDir, `demo${suffix}.gif`);
  ffmpeg('-f', 'concat', '-safe', '0', '-i', listFile, '-vf', 'fps=30,scale=1600:-2:flags=lanczos,format=yuv420p',
    '-c:v', 'libx264', '-crf', '20', '-preset', 'slow', '-movflags', '+faststart', mp4);
  ffmpeg('-i', mp4, '-vf',
    `fps=9,scale=720:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
    gif);
  for (const file of [mp4, gif]) console.log(`書き出し: ${path.relative(process.cwd(), file)} (${(fs.statSync(file).size / 1e6).toFixed(2)} MB)`);
}

export async function buildDemo(browser, dir) {
  for (const lang of ['en', 'ja']) await record(browser, dir, lang);
}

async function record(browser, dir, lang) {
  const samples = await makeSamples(browser, dir, lang);
  const suffix = lang === 'en' ? '' : `.${lang}`;
  const catcher = await startNtfyCatcher();
  const demo = await startDemo(lang, { seed: false, ntfyUrl: catcher.url });
  // 以前に答えたカードを入れておく。回答の番号はプロジェクトごとに振られ、続けて答えた2枚の番号が同じだと
  // 「〜と回答しました」の表示が前のカードのまま残るため、番号がそろわないようにしている
  const old = demo.create(ANSWERED[lang][2][0]);
  demo.store.answer(old.id, { rev: old.rev, decision: 'reject', method: 'swipe' });
  demo.store.answer(old.id, { rev: old.rev, decision: 'approve', method: 'swipe' });
  demo.store.answer(old.id, { rev: old.rev, decision: 'reject', method: 'swipe' });
  const agent = await connectAgent(demo);
  const context = await browser.newContext({ viewport: STAGE, deviceScaleFactor: 2, locale: lang, colorScheme: 'light' });
  // 撮影用の枠は、サーバーに置かずにここで返す。アプリは枠の中に入れられるようにする（frame-ancestors だけ変える）
  await context.route(`${demo.url}/__stage`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: stageHtml(lang) }));
  await context.route(`${demo.url}/`, async (route) => {
    const response = await route.fetch();
    const headers = { ...response.headers() };
    headers['content-security-policy'] = headers['content-security-policy'].replace("frame-ancestors 'none'", "frame-ancestors 'self'");
    await route.fulfill({ response, headers });
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => { throw error; });
  await page.goto(`${demo.url}/__stage`);
  const app = page.frameLocator('#app');
  await app.locator('.empty').waitFor();
  const stage = (method, ...args) => page.evaluate(([m, a]) => window.stage[m](...a), [method, args]);
  const wait = (ms) => page.waitForTimeout(ms);

  // 画面の変化を1コマずつ受け取る
  const frames = [];
  let startedAt;
  const framesDir = path.join(dir, `demo-frames-${lang}`);
  fs.mkdirSync(framesDir, { recursive: true });
  const cdp = await context.newCDPSession(page);
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const file = path.join(framesDir, `${String(frames.length).padStart(5, '0')}.jpg`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    startedAt ??= Date.now();
    frames.push({ file, t: metadata.timestamp });
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await stage('step', 1, ...STEPS[lang][0]);
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 95, maxWidth: STAGE.width * 2, maxHeight: STAGE.height * 2, everyNthFrame: 1 });
  await wait(600);

  // 1. AI がカードを作る（通常 1 枚、コマンド 1 枚、動画と音声の比較、緊急 1 枚）
  const made = {};
  const cards = {
    theme: CARDS[lang].theme,
    command: { project: 'trail-app', asker: 'app-agent', kind: 'command', ...COMMAND[lang] },
  };
  for (const kind of ['video', 'audio']) {
    const { tag, title, question, labels } = TEXT[lang][kind];
    const options = [];
    for (const [i, label] of labels.entries()) {
      const value = 'abc'[i];
      const file = samples[`${kind}-${value}`];
      const up = await agent.call('create_upload', { project: 'dice-game', filename: path.basename(file) });
      const res = await fetch(up.upload_url, { method: 'PUT', body: fs.readFileSync(file) });
      if (!res.ok) throw new Error(`upload failed: ${file} (${res.status})`);
      options.push({ value, badge: value.toUpperCase(), label, upload_id: up.upload_id });
    }
    cards[kind] = { project: 'dice-game', asker: 'game-agent', kind: 'compare', tag, title, question, options, predicted: ['b'] };
  }
  cards.maps = CARDS[lang].maps;
  for (const [key, payload] of Object.entries(cards)) {
    await stage('log', `<span class="a">${payload.asker}</span>  create_card`, 'call');
    const extra = payload.kind ? (key === 'command' ? 'command' : `compare · ${key}`) : payload.urgency ?? '';
    await stage('log', `  <span class="s">"${esc(payload.title)}"</span>${extra ? `  <span class="v">${extra}</span>` : ''}`);
    await wait(100);
    const { guidelines_rev } = (await agent.call('get_project', { project: payload.project })).project;
    made[key] = await agent.call('create_card', { guidelines_rev, ...payload });
    await wait(150);
  }

  // 2. 緊急のカードの通知が届く。押すとカードが開く
  for (let i = 0; i < 50 && !catcher.received.length; i += 1) await wait(100);
  const [push] = catcher.received;
  if (!push) throw new Error('通知が届きませんでした');
  await stage('step', 2, ...STEPS[lang][1]);
  await stage('push', push.title, push.message.replace(/\n+/g, ' '), `#card=${made.maps.card_id}`);
  await wait(1100);
  const banner = await page.locator('#push').boundingBox();
  await page.mouse.move(banner.x + 250, banner.y + 190);
  await stage('dot', true);
  await page.mouse.move(banner.x + 200, banner.y + 36, { steps: 14 });
  await wait(140);
  await page.mouse.down();
  await wait(110);
  await page.mouse.up();
  await app.locator('.card.top h1').waitFor();
  await wait(750);

  // 3. スワイプと比較で答える
  const tap = async (locator) => {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
    await wait(130);
    await page.mouse.down();
    await wait(100);
    await page.mouse.up();
  };
  await stage('step', 3, ...STEPS[lang][2]);
  await wait(300);
  const swipe = async (dx) => {
    await drag(page, { frame: app, dx, steps: 24, pause: 450 });
    await wait(700);
  };
  const send = async () => {
    await tap(app.locator('.panel .send'));
    await wait(700);
  };
  await swipe(130);
  await swipe(-130);

  // コマンド：右へ引くと詳細が開く。中身を見てから承認する
  await stage('sub', SUBS[lang].command);
  await wait(900);
  await drag(page, { frame: app, dx: 130, steps: 24, pause: 450 });
  await app.locator('.panel .action.approve button').waitFor();
  await wait(700);
  await tap(app.locator('.panel .action.approve button'));
  await wait(450);
  // 危ないコマンドは、詳細を最後まで読むまで承認できない
  await app.locator('.dialog-body').evaluate((body) => body.scrollTo({ top: body.scrollHeight, behavior: 'smooth' }));
  await wait(900);
  await send();

  // 動画：ワイプ比較で再生しながら境目を動かし、B を選ぶ
  await stage('sub', SUBS[lang].video);
  await app.locator('.compare-open-btn').waitFor();
  await tap(app.locator('.compare-open-btn'));
  await app.locator('.compare-zoom-btn').first().waitFor();
  await wait(400);
  await tap(app.locator('.compare-zoom-btn').first());
  await app.locator('.viewer .compare-tabs').waitFor();
  await wait(400);
  await tap(app.locator('.viewer .compare-tabs button').nth(1));
  await app.locator('.wipe-handle').waitFor();
  await wait(300);
  await tap(app.locator('.viewer .audio-play'));
  await wait(400);
  const pane = await app.locator('.viewer-pane.wipe').boundingBox();
  const handle = await app.locator('.wipe-handle span').boundingBox();
  const handleY = handle.y + handle.height / 2;
  await page.mouse.move(handle.x + handle.width / 2, handleY, { steps: 8 });
  await page.mouse.down();
  for (const frac of [0.15, 0.85, 0.35]) {
    await page.mouse.move(pane.x + pane.width * frac, handleY, { steps: 22 });
    await wait(250);
  }
  await page.mouse.up();
  await wait(300);
  await tap(app.locator('.viewer .pick.right'));
  await wait(450);
  await send();

  // 音声：波形を見ながら再生し、B に切り替えて選ぶ
  await stage('sub', SUBS[lang].audio);
  await app.locator('.compare-open-btn').waitFor();
  await tap(app.locator('.compare-open-btn'));
  await app.locator('.compare-view button.primary.wide').first().waitFor();
  await wait(400);
  await tap(app.locator('.compare-view button.primary.wide').first());
  await app.locator('.audio-track').first().waitFor();
  await wait(500);
  await tap(app.locator('.viewer.audio .audio-play'));
  await wait(1100);
  await tap(app.locator('.audio-name').nth(1));
  await wait(1100);
  await tap(app.locator('.audio-track').nth(1).locator('button.button'));
  await wait(450);
  await send();
  await stage('dot', false);

  // 4. AI が回答を読む。確定（5秒）するまでは AI から見えないので、見えるまで読み直す
  await stage('step', 4, ...STEPS[lang][3]);
  // 回答したカードを開いておく。AI が読むと、表示が「まだ読んでいません」から「確認済み」に変わる
  const inApp = (fn, arg) => app.locator('body').evaluate(fn, arg);
  await app.locator('nav button').nth(1).click();
  await app.locator('.tabs [role=tab]').nth(2).click();
  await wait(600);
  const openRead = () => app.locator('.rows button').filter({ hasText: cards.maps.title }).click();
  await openRead();
  await wait(1400);
  const summaryCards = ['maps', 'theme', 'command', 'video', 'audio'].map((key) => [key, cards[key]]);
  for (const [key, card] of summaryCards) {
    await stage('log', `<span class="a">${card.asker}</span>  get_card ${made[key].card_id}`, 'call');
    let read;
    for (let i = 0; i < 80; i += 1) {
      read = await agent.call('get_card', { card_id: made[key].card_id });
      if (read.verdict) break;
      await wait(150);
    }
    if (!read.verdict) throw new Error(`回答を読めませんでした: ${key}`);
    const { approved, has_conditions: conditions, reasons, selected, selected_labels: selectedLabels } = read.verdict;
    const extra = selected?.length
      ? `\n    selected: <span class="s">${esc(JSON.stringify(selected))}</span> (${esc(selectedLabels.join(', '))})`
      : conditions
        ? `\n    has_conditions: <span class="v">true</span>\n    reasons: <span class="s">${esc(JSON.stringify(reasons))}</span>`
        : '';
    // 画面は 15 秒ごとの読み直しを待たずに、すぐ読み直させる
    await inApp(() => document.dispatchEvent(new Event('visibilitychange')));
    await stage('log', `  <span class="c">→</span> ${read.status}  approved: <span class="v">${approved}</span>${extra}`);
    // 詳細は開き直すと新しい内容になる。緊急のカードを読んだ直後に開き直して、「確認済み」を見せる
    if (key === 'maps') {
      await app.locator('.close').click();
      await wait(250);
      await openRead();
    }
    await wait(320);
  }
  await wait(1800);

  await cdp.send('Page.stopScreencast');
  // 変化があったときだけコマが届くので、最後の静止ぶんを足す
  frames.push({ file: frames.at(-1).file, t: frames[0].t + (Date.now() - startedAt) / 1000 });
  await context.close();
  await agent.close();
  await demo.close();
  catcher.close();

  const start = frames[0].t;
  encode(frames.map((f) => ({ file: f.file, t: f.t - start })), dir, suffix);
  console.log(`デモの長さ: ${(frames.at(-1).t - start).toFixed(1)} 秒、${frames.length} コマ`);
}
