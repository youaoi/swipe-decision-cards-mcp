// 画面一覧・流れ図を書き出す。build.mjs から呼ぶ。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEXT, makeSamples } from './cover.mjs';
import { CARDS, assetsDir, connectAgent, drag, startDemo, startNtfyCatcher } from './lib.mjs';
import { flowPage, screensPage } from './pages.mjs';

const PHONE = { width: 340, height: 680 };
// 画面一覧にだけ出す、架空のカード
const DIFF = `diff --git a/src/map.js b/src/map.js
--- a/src/map.js
+++ b/src/map.js
@@ -12,3 +12,5 @@ export async function loadMap(route) {
   const tiles = tilesFor(route);
-  return fetchTiles(tiles);
+  const cached = await offline.read(tiles);
+  if (cached.complete) return cached;
+  return offline.save(await fetchTiles(tiles));
 }
`;
const MORE = {
  en: {
    command: { title: 'Publish a new build', question: 'I will run this command. OK?', command: 'rm -rf dist && npm run build && npm publish', cwd: '~/work/trail-app', yes_label: 'Run it', no_label: 'Wait', yes_reason: 'All tests passed' },
    diff: { title: 'Cache map tiles', question: 'I will merge this change. OK?', yes_label: 'Merge', no_label: 'Fix it', yes_reason: 'It matches what you asked for' },
  },
  ja: {
    command: { title: '新しいビルドを公開', question: 'このコマンドを実行します。よいですか？', command: 'rm -rf dist && npm run build && npm publish', cwd: '~/work/trail-app', yes_label: '実行する', no_label: '待つ', yes_reason: 'テストがすべて成功したため' },
    diff: { title: '地図を端末に保存する', question: 'この変更を取り込みます。よいですか？', yes_label: '取り込む', no_label: '直す', yes_reason: '指示どおりの内容のため' },
  },
};

const settle = (page, ms = 450) => page.waitForTimeout(ms);

// 本物のアプリを操作して、各画面を撮る
async function capture(browser, lang, dir) {
  const catcher = await startNtfyCatcher();
  const demo = await startDemo(lang, { ntfyUrl: catcher.url });
  const page = await browser.newPage({ viewport: PHONE, deviceScaleFactor: 3, locale: lang, colorScheme: 'light' });
  page.on('pageerror', (error) => { throw error; });
  const shots = {};
  const shot = async (name) => {
    shots[name] = path.join(dir, `${lang}-${name}.png`);
    await page.screenshot({ path: shots[name] });
  };
  const open = async (card) => {
    await page.goto(`${demo.url}/#card=${card.id}`);
    await page.reload();
    await page.waitForSelector('.card.top h1');
    await settle(page);
  };
  const cancelDrag = async () => {
    const box = await page.locator('.stack').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.45, { steps: 6 });
    await page.mouse.up();
    await settle(page);
  };

  await open(demo.cards.maps);
  await shot('deck');
  await drag(page, { dx: 118, release: false, pause: 250 });
  await shot('right');
  await cancelDrag();

  await open(demo.cards.release);
  await drag(page, { dx: 118, release: false, pause: 250 });
  await shot('locked');
  await cancelDrag();

  // 詳細を開いて、条件つきの承認を選んだところ
  await page.locator('.card.top .info').click();
  await settle(page);
  await page.locator('.panel .action.approve button').click();
  await page.locator('.panel .option').first().click();
  await settle(page, 250);
  await shot('sheet');
  await page.locator('.close').click();
  await settle(page);

  await page.locator('nav button').nth(2).click();
  await settle(page);
  await page.locator('.project summary').first().click();
  await settle(page);
  // プロジェクトの設定のうち、通知のあたりを見せる
  await page.locator('.project').first().evaluate((el) => {
    const target = [...el.querySelectorAll('h3')][2] ?? el;
    target.scrollIntoView({ block: 'center' });
  });
  await settle(page);
  await shot('settings');

  const agent = await connectAgent(demo);
  const makeCard = async (project, input) => {
    const { guidelines_rev } = (await agent.call('get_project', { project })).project;
    return (await agent.call('create_card', { project, guidelines_rev, ...input })).card_id;
  };
  const sheetOf = async (id) => {
    await open({ id });
    await page.locator('.card.top .info').click();
    await settle(page);
  };

  // 回答済みの一覧：AI がまだ読んでいない回答と、読んだ回答が混ざっているところ
  const answeredCards = (await agent.call('list_cards', { project: 'trail-app' })).cards.filter((card) => card.status === 'answered');
  for (const card of answeredCards) await agent.call('get_card', { card_id: card.card_id ?? card.id });
  // 「AI 未読」（英語は Unread by AI）の表示が切れないように、一覧だけ広い画面で撮る（縦横比は同じ）
  await page.setViewportSize({ width: 500, height: 1000 });
  await page.reload();
  await page.waitForSelector('nav button');
  await settle(page);
  await page.locator('nav button').nth(1).click();
  await settle(page);
  await page.locator('.tabs [role=tab]').nth(2).click();
  await settle(page);
  await shot('list');
  await page.setViewportSize(PHONE);

  // コマンドと diff の確認
  await open({ id: await makeCard('trail-app', { asker: 'app-agent', kind: 'command', urgency: 'urgent', blocking: true, ...MORE[lang].command }) });
  await shot('command');
  await sheetOf(await makeCard('trail-app', { asker: 'app-agent', kind: 'diff', urgency: 'urgent', diff: DIFF, ...MORE[lang].diff }));
  await page.locator('.panel .action.approve button').click();
  await settle(page, 250);
  await shot('diff');

  // 動画のワイプ比較と、音声の聴き比べ
  const samples = await makeSamples(browser, dir, lang);
  const compare = async ({ tag, title, question, labels }, kind) => {
    const options = [];
    for (const [i, label] of labels.entries()) {
      const value = 'abc'[i];
      const file = samples[`${kind}-${value}`];
      const up = await agent.call('create_upload', { project: 'dice-game', filename: path.basename(file) });
      const res = await fetch(up.upload_url, { method: 'PUT', body: fs.readFileSync(file) });
      if (!res.ok) throw new Error(`upload failed: ${file} (${res.status})`);
      options.push({ value, badge: value.toUpperCase(), label, upload_id: up.upload_id });
    }
    await open({ id: await makeCard('dice-game', { asker: 'game-agent', kind: 'compare', urgency: 'urgent', tag, title, question, options, predicted: ['b'] }) });
    await page.locator('.compare-open-btn').click();
    await settle(page, 1200);
  };
  await compare(TEXT[lang].video, 'video');
  await page.locator('.compare-zoom-btn').first().click();
  await settle(page, 1500);
  await page.locator('.viewer .compare-tabs button').nth(1).click();
  await settle(page, 1500);
  await page.evaluate(() => Promise.all([...document.querySelectorAll('.viewer video')].map((video) => new Promise((resolve) => {
    video.pause();
    video.onseeked = resolve;
    video.currentTime = 0.8;
  }))));
  // 止めて撮るので、シークバーと時刻の表示もコマの位置に合わせる
  await page.evaluate(() => {
    for (const range of document.querySelectorAll('.viewer input[type=range]')) {
      range.value = String(Number(range.min || 0) + (0.8 / 2.5) * (Number(range.max || 100) - Number(range.min || 0)));
    }
    for (const el of document.querySelectorAll('.viewer *')) {
      if (!el.children.length && el.textContent.includes(' / 0:')) el.textContent = '0:00.8 / 0:02.5';
    }
  });
  await settle(page, 250);
  await shot('video');
  await compare(TEXT[lang].audio, 'audio');
  await page.locator('.compare-view button.primary.wide').first().click();
  await settle(page, 2000);
  await page.evaluate(() => {
    for (const head of document.querySelectorAll('.audio-head')) head.style.left = '38%';
    document.querySelector('.audio-time').textContent = '0:02 / 0:06';
  });
  await shot('audio');

  // 流れ図に載せる値：MCP でカードを作り、届いた通知を受け取り、スワイプして、MCP で回答を読む
  const { guidelines_rev: rev } = (await agent.call('get_project', { project: 'trail-app' })).project;
  const input = { ...CARDS[lang].maps, title: CARDS[lang].maps.title };
  const before = catcher.received.length; // ここより前は、画面一覧用に作ったカードの通知
  const created = await agent.call('create_card', { guidelines_rev: rev, ...input });
  for (let i = 0; i < 50 && catcher.received.length === before; i += 1) await page.waitForTimeout(100);
  await page.goto(`${demo.url}/#card=${created.card_id}`);
  await page.reload();
  await page.waitForSelector('.card.top h1');
  await settle(page);
  await drag(page, { dx: 160 });
  await page.waitForTimeout(5600); // 回答が確定するまで、AI からは見えない
  const answered = await agent.call('get_card', { card_id: created.card_id });
  const facts = {
    card: { ...input, id: created.card_id },
    notification: catcher.received[before],
    status: answered.status,
    verdict: answered.verdict,
  };
  if (!facts.notification || !facts.verdict?.approved) throw new Error(`流れ図の値を取れませんでした: ${JSON.stringify(facts)}`);

  await agent.close();
  await page.close();
  await demo.close();
  catcher.close();
  return { shots, facts };
}

async function render(browser, html, file, { width, height, scale, dir }) {
  const source = path.join(dir, `${path.basename(file)}.html`);
  fs.writeFileSync(source, html);
  const page = await browser.newPage({ viewport: { width, height: height ?? 800 }, deviceScaleFactor: scale });
  await page.goto(pathToFileURL(source).href);
  await page.waitForLoadState('networkidle');
  await page.screenshot({
    path: file, fullPage: !height, ...(file.endsWith('.jpg') ? { type: 'jpeg', quality: 90 } : {}),
  });
  await page.close();
  console.log(`書き出し: ${path.relative(process.cwd(), file)}`);
}

export async function buildStills(browser, dir) {
  for (const lang of ['en', 'ja']) {
    const { shots, facts } = await capture(browser, lang, dir);
    const urls = Object.fromEntries(Object.entries(shots).map(([name, file]) => [name, pathToFileURL(file).href]));
    const suffix = lang === 'en' ? '' : `.${lang}`;
    await render(browser, screensPage(lang, urls), path.join(assetsDir, `screens${suffix}.png`), { width: 1200, scale: 2, dir });
    await render(browser, flowPage(lang, urls, facts), path.join(assetsDir, `flow${suffix}.png`), { width: 1200, scale: 2, dir });
  }
}
