// 表紙（cover(.ja).gif と同じ構図の静止画、social.jpg）を書き出す。build.mjs から呼ぶ。
//
// 3台の画面（スワイプ・動画のワイプ比較・音声の比較）を1コマずつ撮り、表紙にはめ込んで GIF にする。
// 再生位置や境目はコマごとに指定するので、何度撮っても同じ動きになる。見本の動画と音声はここで作る架空のもの。
// H.264 の動画を画面に出すので、Google Chrome が必要（Playwright の Chromium は H.264 を再生できないことがある）。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assetsDir, connectAgent, startDemo } from './lib.mjs';
import { coverPage } from './pages.mjs';

const PHONE = { width: 340, height: 680 };
const ART = { width: 360, height: 488 }; // ワイプ比較の表示欄と同じ縦横比（余白が出ないように）
const FRAMES = 30;
const FPS = 12; // 2.5 秒で1周
const SECONDS = FRAMES / FPS;
const STILL = 18; // 静止画に使うコマ

export const TEXT = {
  en: {
    win: 'Win!',
    video: { tag: 'Effects', title: 'Win animation', question: 'Pick the animation for a win.', labels: ['Confetti', 'Light rings'] },
    audio: { tag: 'Sound', title: 'Win sound', question: 'Pick the sound for a win.', labels: ['Bright bell', 'Soft chord', 'Short cue'] },
  },
  ja: {
    win: '勝利！',
    video: { tag: '演出', title: '勝利の演出', question: '勝ったときの演出を選んでください。', labels: ['紙ふぶき', '光の輪'] },
    audio: { tag: '音', title: '勝利の効果音', question: '勝ったときの音を選んでください。', labels: ['明るいベル', 'やわらかい和音', '短い合図'] },
  },
};

// 波形の形がはっきり違う3つの合成音
const SOUNDS = {
  a: '0.95*sin(2*PI*660*t)*exp(-2.6*mod(t\\,1.2))',
  b: '0.8*sin(2*PI*330*t)*pow(sin(PI*mod(t\\,3)/3)\\,2)',
  c: '0.95*sin(2*PI*520*t)*lt(mod(t\\,0.75)\\,0.22)*(1-mod(t\\,0.75)/0.3)*(0.4+0.6*t/6)',
};

const ffmpeg = (...args) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
const num = (i) => String(i).padStart(2, '0');
const ease = (k) => (1 - Math.cos(Math.PI * Math.min(Math.max(k, 0), 1))) / 2;

// 見本の勝利演出1本ぶんの1コマを描く（ページの中で動く。p は 0〜1 の進み具合で、1周してつながる）
function drawWin([variant, p, label, width, height]) {
  const c = document.querySelector('canvas').getContext('2d');
  const turn = Math.PI * 2;
  const g = c.createLinearGradient(0, 0, 0, height);
  g.addColorStop(0, variant === 'a' ? '#8a2640' : '#1d3a8f');
  g.addColorStop(1, variant === 'a' ? '#2b0712' : '#07102e');
  c.fillStyle = g;
  c.fillRect(0, 0, width, height);
  if (variant === 'a') {
    const colors = ['#ffd166', '#5fd3a2', '#ff6b81', '#7cc4ff', '#fff3c4'];
    for (let n = 0; n < 90; n += 1) {
      const x = ((n * 97) % width) + Math.sin(turn * p + n) * 14;
      const y = (((n * 53) % height) + p * height) % height;
      c.save(); c.translate(x, y); c.rotate(turn * p * 2 + n);
      c.fillStyle = colors[n % colors.length]; c.fillRect(-9, -4, 18, 9); c.restore();
    }
  } else {
    for (let n = 0; n < 4; n += 1) {
      const k = (p + n / 4) % 1;
      c.strokeStyle = `rgba(140,200,255,${1 - k})`; c.lineWidth = 14;
      c.beginPath(); c.arc(width / 2, height * 0.45, 40 + k * 260, 0, turn); c.stroke();
    }
  }
  const scale = 1 + 0.12 * Math.sin(turn * p);
  c.save(); c.translate(width / 2, height * 0.45); c.scale(scale, scale); c.fillStyle = '#ffe39a'; c.beginPath();
  for (let n = 0; n < 10; n += 1) {
    const r = n % 2 ? 48 : 112;
    const a = -Math.PI / 2 + (n * Math.PI) / 5;
    c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  c.fill(); c.restore();
  c.fillStyle = '#fff'; c.font = '800 54px -apple-system, "Hiragino Sans", sans-serif'; c.textAlign = 'center';
  c.fillText(label, width / 2, height * 0.84);
}

export async function makeSamples(browser, dir, lang) {
  const art = await browser.newPage({ viewport: ART });
  await art.setContent(`<body style="margin:0"><canvas width="${ART.width}" height="${ART.height}"></canvas></body>`);
  const files = {};
  for (const variant of ['a', 'b']) {
    const count = SECONDS * 30;
    for (let i = 0; i < count; i += 1) {
      await art.evaluate(drawWin, [variant, i / count, TEXT[lang].win, ART.width, ART.height]);
      await art.screenshot({ path: path.join(dir, `${lang}-art-${variant}${num(i)}.png`) });
    }
    files[`video-${variant}`] = path.join(dir, `${lang}-win-${variant}.mp4`);
    ffmpeg('-framerate', '30', '-i', path.join(dir, `${lang}-art-${variant}%02d.png`), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '1', files[`video-${variant}`]);
  }
  await art.close();
  for (const [key, source] of Object.entries(SOUNDS)) {
    files[`audio-${key}`] = path.join(dir, `${lang}-sound-${key}.wav`);
    ffmpeg('-f', 'lavfi', '-i', `aevalsrc=${source}:d=6:s=44100`, files[`audio-${key}`]);
  }
  return files;
}

// 本物のアプリを操作して、3台ぶんのコマを撮る
export async function capture(browser, lang, dir) {
  const samples = await makeSamples(browser, dir, lang);
  const demo = await startDemo(lang);
  const agent = await connectAgent(demo);
  const page = await browser.newPage({ viewport: PHONE, deviceScaleFactor: 3, locale: lang, colorScheme: 'light' });
  page.on('pageerror', (error) => { throw error; });
  const wait = (ms = 500) => page.waitForTimeout(ms);
  const grab = (name, i) => page.screenshot({ path: path.join(dir, `${lang}-${name}${num(i)}.png`) });
  const open = async (id) => {
    await page.goto(`${demo.url}/#card=${id}`);
    await page.reload();
    await page.waitForSelector('.card.top h1');
    await wait();
  };
  const compare = async ({ tag, title, question, labels }, kind) => {
    const { guidelines_rev } = (await agent.call('get_project', { project: 'dice-game' })).project;
    const options = [];
    for (const [i, label] of labels.entries()) {
      const value = 'abc'[i];
      const file = samples[`${kind}-${value}`];
      const up = await agent.call('create_upload', { project: 'dice-game', filename: path.basename(file) });
      const res = await fetch(up.upload_url, { method: 'PUT', body: fs.readFileSync(file) });
      if (!res.ok) throw new Error(`upload failed: ${file} (${res.status})`);
      options.push({ value, badge: value.toUpperCase(), label, upload_id: up.upload_id });
    }
    const made = await agent.call('create_card', {
      project: 'dice-game', guidelines_rev, asker: 'game-agent', kind: 'compare', urgency: 'urgent', tag, title, question, options, predicted: ['b'],
    });
    await open(made.card_id);
    await page.locator('.compare-open-btn').click();
    await wait(1200);
  };

  // 1. スワイプ：右へ引いて見せ、元へ戻す（指は離さないので回答はしない）
  await open(demo.cards.maps.id);
  const box = await page.locator('.card.top .card-body').boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height * 0.45;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 0; i < FRAMES; i += 1) {
    const k = i < 14 ? ease((i - 2) / 10) : 1 - ease((i - 22) / 7);
    await page.mouse.move(x + 130 * k, y);
    await wait(120);
    await grab('swipe', i);
  }
  await page.mouse.move(x, y);
  await page.mouse.up();

  // 2. 動画のワイプ比較：再生位置を進めながら、境目を左右に動かす
  await compare(TEXT[lang].video, 'video');
  await page.locator('.compare-zoom-btn').first().click();
  await wait(1500);
  await page.locator('.viewer .compare-tabs button').nth(1).click();
  await wait(1500);
  for (let i = 0; i < FRAMES; i += 1) {
    await page.evaluate(async ([k, seconds]) => {
      await Promise.all([...document.querySelectorAll('.viewer video')].map((video) => new Promise((resolve, reject) => {
        video.pause();
        video.onseeked = resolve;
        setTimeout(() => reject(new Error('seek timeout')), 3000);
        video.currentTime = k * seconds + 0.001;
      })));
      const position = `${50 + 38 * Math.sin(2 * Math.PI * k)}%`;
      document.querySelector('.viewer-pane.wipe').style.setProperty('--pos', position);
      for (const range of document.querySelectorAll('.viewer input[type=range]')) {
        range.value = String(Number(range.min || 0) + k * (Number(range.max || 100) - Number(range.min || 0)));
      }
      for (const el of document.querySelectorAll('.viewer *')) {
        if (!el.children.length && el.textContent.includes(' / 0:')) el.textContent = `0:0${(k * seconds).toFixed(1)} / 0:0${seconds}`;
      }
    }, [i / FRAMES, SECONDS]);
    await wait(80);
    await grab('video', i);
  }

  // 3. 音声の比較：再生位置を進め、途中で B に切り替える
  await compare(TEXT[lang].audio, 'audio');
  await page.locator('.compare-view button.primary.wide').first().click();
  await wait(2000);
  for (let i = 0; i < FRAMES; i += 1) {
    if (i === 0 || i === FRAMES / 2) {
      await page.locator('.audio-name').nth(i === 0 ? 0 : 1).click();
      await wait(400);
    }
    await page.evaluate((k) => {
      for (const head of document.querySelectorAll('.audio-head')) head.style.left = `${k * 100}%`;
      document.querySelector('.audio-time').textContent = `0:0${Math.floor(k * 6)} / 0:06`;
    }, i / FRAMES);
    await grab('audio', i);
  }

  await page.close();
  await agent.close();
  await demo.close();
}

export async function buildCover(browser, dir) {
  for (const lang of ['en', 'ja']) {
    await capture(browser, lang, dir);
    const suffix = lang === 'en' ? '' : `.${lang}`;
    const frame = (name, i) => pathToFileURL(path.join(dir, `${lang}-${name}${num(i)}.png`)).href;
    const open = async (height, scale) => {
      const source = path.join(dir, `${lang}-cover-${height}.html`);
      fs.writeFileSync(source, coverPage(lang, { swipe: frame('swipe', 0), video: frame('video', 0), audio: frame('audio', 0) }, height));
      const page = await browser.newPage({ viewport: { width: 1600, height }, deviceScaleFactor: scale });
      await page.goto(pathToFileURL(source).href);
      return page;
    };
    const show = (page, i) => page.evaluate(async (sources) => {
      await Promise.all([...document.querySelectorAll('.phone img')].map((img, n) => { img.src = sources[n]; return img.decode(); }));
    }, [frame('swipe', i), frame('video', i), frame('audio', i)]);
    const still = async (page, name) => {
      await show(page, STILL);
      await page.screenshot({ path: path.join(assetsDir, name), type: 'jpeg', quality: 90 });
    };

    const page = await open(900, 1);
    for (let i = 0; i < FRAMES; i += 1) {
      await show(page, i);
      await page.screenshot({ path: path.join(dir, `${lang}-cover${num(i)}.png`) });
    }
    const gif = path.join(assetsDir, `cover${suffix}.gif`);
    ffmpeg('-framerate', String(FPS), '-i', path.join(dir, `${lang}-cover%02d.png`), '-vf',
      'scale=1200:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=192:stats_mode=full[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle',
      '-loop', '0', gif);
    await still(page, `cover${suffix}.jpg`);
    await page.close();
    // GitHub の social preview は 1280×640。上下の余白を詰めて 2:1 にする
    if (lang === 'en') {
      const social = await open(800, 0.8);
      await still(social, 'social.jpg');
      await social.close();
    }
    console.log(`書き出し: ${path.relative(process.cwd(), gif)} (${(fs.statSync(gif).size / 1e6).toFixed(2)} MB)`);
  }
}
