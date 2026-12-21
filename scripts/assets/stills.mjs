// 表紙・共有画像・画面一覧・流れ図を書き出す。build.mjs から呼ぶ。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { renderMatSamples } from './compare-samples.mjs';
import { CARDS, assetsDir, connectAgent, drag, startDemo, startNtfyCatcher } from './lib.mjs';
import { coverPage, flowPage, screensPage } from './pages.mjs';

const PHONE = { width: 340, height: 680 };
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

  await page.locator('nav button').nth(1).click();
  await settle(page);
  await shot('list');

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

  // 流れ図に載せる値：MCP でカードを作り、届いた通知を受け取り、スワイプして、MCP で回答を読む
  const agent = await connectAgent(demo);
  // 表紙に載せる比較判断カード（一覧やデッキの枚数を変えないよう settings 撮影後に作る）
  const sampleFiles = await renderMatSamples(browser, dir, lang);
  const uploadSample = async (project, filename, filePath) => {
    const up = await agent.call('create_upload', { project, filename });
    const bytes = fs.readFileSync(filePath);
    const res = await fetch(up.upload_url, { method: 'PUT', body: bytes });
    if (!res.ok) throw new Error(`upload failed: ${filename} (${res.status})`);
    return up.upload_id;
  };
  const { guidelines_rev: gameRev } = (await agent.call('get_project', { project: 'dice-game' })).project;
  const matUploads = {
    current: await uploadSample('dice-game', 'mat-current.png', sampleFiles.current),
    a: await uploadSample('dice-game', 'mat-a.png', sampleFiles.a),
    b: await uploadSample('dice-game', 'mat-b.png', sampleFiles.b),
    c: await uploadSample('dice-game', 'mat-c.png', sampleFiles.c),
  };
  const comparePayload = lang === 'ja'
    ? {
      project: 'dice-game', guidelines_rev: gameRev, asker: 'game-agent', tag: '見た目', kind: 'compare', complexity: 2,
      title: '革命マットの見た目', question: '革命中の卓の色を選んでください。',
      references: [{ label: '現行', upload_id: matUploads.current }],
      options: [
        { value: 'a', badge: 'A', label: 'ワイン赤', desc: '明るめで軽快', upload_id: matUploads.a },
        { value: 'b', badge: 'B', label: '深ベルベット', desc: '札がくっきり', upload_id: matUploads.b },
        { value: 'c', badge: 'C', label: '高対比', desc: '金枠を強調', upload_id: matUploads.c },
      ],
      predicted: ['b'],
      focus_box: { x: 0.48, y: 0.58, w: 0.48, h: 0.38, label: '右下の縁・札' },
    }
    : {
      project: 'dice-game', guidelines_rev: gameRev, asker: 'game-agent', tag: 'Visual', kind: 'compare', complexity: 2,
      title: 'Revolution mat style', question: 'Pick the table mat color for Revolution state.',
      references: [{ label: 'Current', upload_id: matUploads.current }],
      options: [
        { value: 'a', badge: 'A', label: 'Wine Red', desc: 'Warm and bright', upload_id: matUploads.a },
        { value: 'b', badge: 'B', label: 'Deep Velvet', desc: 'Crisp cards', upload_id: matUploads.b },
        { value: 'c', badge: 'C', label: 'High Contrast', desc: 'Bold gold trim', upload_id: matUploads.c },
      ],
      predicted: ['b'],
      focus_box: { x: 0.48, y: 0.58, w: 0.48, h: 0.38, label: 'Corner card & trim' },
    };
  const compareCreated = await agent.call('create_card', comparePayload);
  await page.goto(`${demo.url}/#card=${compareCreated.card_id}`);
  await page.reload();
  await page.waitForSelector('.compare-open-btn');
  await settle(page);
  await page.locator('.compare-open-btn').click();
  await page.waitForSelector('.compare-grid');
  await page.locator('.compare-opt').nth(1).locator('.compare-opt-main').click();
  await settle(page, 300);
  await shot('compare');
  await page.locator('.close').click();
  await settle(page);

  const { guidelines_rev: rev } = (await agent.call('get_project', { project: 'trail-app' })).project;
  const input = { ...CARDS[lang].maps, title: CARDS[lang].maps.title };
  const created = await agent.call('create_card', { guidelines_rev: rev, ...input });
  for (let i = 0; i < 50 && !catcher.received.length; i += 1) await page.waitForTimeout(100);
  await page.goto(`${demo.url}/#card=${created.card_id}`);
  await page.reload();
  await page.waitForSelector('.card.top h1');
  await settle(page);
  await drag(page, { dx: 160 });
  await page.waitForTimeout(5600); // 回答が確定するまで、AI からは見えない
  const answered = await agent.call('get_card', { card_id: created.card_id });
  const facts = {
    card: { ...input, id: created.card_id },
    notification: catcher.received[0],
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
    await render(browser, coverPage(lang, urls), path.join(assetsDir, `cover${suffix}.jpg`), { width: 1600, height: 900, scale: 1, dir });
    // GitHub の social preview は 1280×640。上下の余白を詰めて 2:1 にする
    if (lang === 'en') await render(browser, coverPage(lang, urls, 800), path.join(assetsDir, 'social.jpg'), { width: 1600, height: 800, scale: 0.8, dir });
    await render(browser, screensPage(lang, urls), path.join(assetsDir, `screens${suffix}.png`), { width: 1200, scale: 2, dir });
    await render(browser, flowPage(lang, urls, facts), path.join(assetsDir, `flow${suffix}.png`), { width: 1200, scale: 2, dir });
  }
}
