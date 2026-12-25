// プロモ動画（promo(.ja).mp4、約28秒）を書き出す。build.mjs から呼ぶ。
// 電話の画面は表紙と同じコマ（本物のアプリを撮ったもの）。時刻 t から画面が決まるので、何度撮っても同じ動きになる。
// BGM は bgm.m4a。この素材のために Stable Audio 3 で生成したもの
// （モデルは Stability AI Community License。モデル自体は同梱していない）。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { capture } from './cover.mjs';
import { CARDS, PROJECTS, assetsDir, here } from './lib.mjs';
import { COLORS } from './pages.mjs';

const FPS = 30;
const LENGTH = 28;
const PHONE_FPS = 12; // 表紙のコマの速さ
const PHONE_FRAMES = 30;

const TEXT = {
  en: {
    stuck: ['Is your AI stuck', 'waiting for you?'],
    waiting: 'Waiting for your answer…',
    notify: ['Async communication', 'for you and your AI,', 'done right.'],
    app: 'Decision Cards',
    now: 'now',
    scenes: [[['Quick questions?', 'Flick them away.'], 'Right to approve. Left to reject.'], [['Compare images', 'and videos, too'], 'Move the divider. Pick one.'], [['Sound effects', 'and music, too'], 'Switch without losing your place.']],
    resume: ['While questions wait,', 'your AI keeps building.'],
    log: ['✓ approved  Offline maps switch', '✓ selected  B · Light rings', '✓ selected  B · Soft chord', '▶ building…'],
    end: "Don't stop the AI.",
    sub: 'Decide in spare moments.',
  },
  ja: {
    stuck: ['あなたのAI、返事待ちで', '止まっていませんか？'],
    waiting: '回答を待っています…',
    notify: ['AIとあなたとの理想の', '非同期コミュニケーション', '作りました'],
    app: '判断カード',
    now: '今',
    scenes: [[['簡単な質問は、', '親指で｢ちょちょい｣と'], '右で承認、左で否認。'], [['画像や動画の', '見比べも'], '境目を動かして、選ぶ。'], [['効果音や音楽の', '聴き比べも'], '位置はそのままで切り替え。']],
    resume: ['質問待ちの間も', 'AIはできる開発を続けます'],
    log: ['✓ 承認  オフライン地図を追加', '✓ 選択  B · 光の輪', '✓ 選択  B · やわらかい和音', '▶ 実装中…'],
    end: 'AIを止めないで',
    sub: '判断は親指で、スキマ時間に。',
  },
};

function html(lang, frames) {
  const t = TEXT[lang];
  const icon = `data:image/svg+xml;base64,${fs.readFileSync(path.join(assetsDir, 'icon.svg')).toString('base64')}`;
  const card = CARDS[lang].maps;
  const project = PROJECTS[lang].find((p) => p.project === card.project);
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><style>
* { box-sizing: border-box; margin: 0; padding: 0; }
body { width: 1280px; height: 720px; overflow: hidden; background: ${COLORS.ink}; color: #fff; font-family: -apple-system, 'Hiragino Sans', sans-serif; -webkit-font-smoothing: antialiased; }
.scene { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: center; align-items: center; opacity: 0; }
h1 { font-size: 76px; line-height: 1.22; font-weight: 800; text-align: center; }
h2 { font-size: 58px; font-weight: 800; line-height: 1.2; }
.scene > h2 { text-align: center; }
p { font-size: 30px; color: #c6c2d3; margin-top: 18px; }
.green { color: #5fd3a2; }
.mono { font-family: ui-monospace, 'SF Mono', Menlo, monospace; }
.term { margin-top: 44px; min-width: 640px; background: #201d2a; border: 1px solid #353045; border-radius: 16px; padding: 24px 32px; font-size: 28px; line-height: 1.8; color: #8fe0b8; }
.term div { white-space: pre; }
.push { margin-top: 44px; width: 720px; background: #fff; color: ${COLORS.text}; border-radius: 28px; padding: 26px 30px; display: grid; grid-template-columns: 70px 1fr; gap: 4px 22px; box-shadow: 0 30px 70px rgba(0,0,0,.5); }
.push img { grid-row: span 3; width: 70px; height: 70px; }
.push small { font-size: 20px; color: ${COLORS.muted}; }
.push b { font-size: 29px; }
.push span { font-size: 24px; color: #3d434c; }
.split { flex-direction: row; justify-content: space-between; padding: 0 130px; }
.phone { width: 328px; background: #0c0b10; border-radius: 46px; padding: 10px; box-shadow: 0 30px 60px rgba(0,0,0,.55); }
.phone img { display: block; width: 100%; border-radius: 37px; }
.end img.logo { width: 110px; height: 110px; }
.end h1 { margin-top: 26px; }
.cmd { margin-top: 40px; font-size: 27px; background: #201d2a; border: 1px solid #353045; border-radius: 14px; padding: 18px 28px; color: #e8e6f0; }
.url { font-size: 22px; color: #b3a5f5; margin-top: 20px; }
</style></head><body>
<section class="scene" id="s0"><h1>${t.stuck[0]}<br><span class="green">${t.stuck[1]}</span></h1><div class="term mono"><div>$ agent run</div><div id="wait">${t.waiting}</div></div></section>
<section class="scene" id="s1"><h2>${t.notify.join('<br>')}</h2><div class="push" id="push"><img src="${icon}"><small>${t.app} · ${t.now}</small><b>${project.emoji} ${project.name}: ${card.title}</b><span>${card.question.split('\n').at(-1)}</span></div></section>
${['swipe', 'video', 'audio'].map((name, i) => `<section class="scene split" id="s${i + 2}"><div><h2>${t.scenes[i][0].join('<br>')}</h2><p>${t.scenes[i][1]}</p></div><div class="phone"><img id="${name}" src="${frames[name][0]}"></div></section>`).join('')}
<section class="scene" id="s5"><h2>${t.resume.join('<br>')}</h2><div class="term mono">${t.log.map((line) => `<div class="line">${line}</div>`).join('')}</div></section>
<section class="scene end" id="s6"><img class="logo" src="${icon}"><h1>${t.end}</h1><p>${t.sub}</p><div class="cmd mono">npx -y swipe-decision-cards-mcp --api-key-file ./api.key</div><div class="url mono">github.com/youaoi/swipe-decision-cards-mcp</div></section>
<script>
const frames = ${JSON.stringify(frames)};
// 各場面の始まり（秒）
const starts = [0, 3.5, 7, 10.5, 14, 17.5, 21.5, ${LENGTH}];
const clamp = (v) => Math.min(Math.max(v, 0), 1);
const out = (k) => 1 - (1 - clamp(k)) ** 3;
window.render = async (time) => {
  const jobs = [];
  for (let i = 0; i < 7; i += 1) {
    const el = document.getElementById('s' + i);
    const local = time - starts[i];
    const last = i === 6;
    const on = local >= 0 && (last || time < starts[i + 1]);
    el.style.opacity = on ? Math.min(out(local / 0.35), last ? 1 : clamp((starts[i + 1] - time) / 0.2)) : 0;
    el.style.transform = 'translateY(' + (on ? 26 * (1 - out(local / 0.5)) : 0) + 'px)';
    if (!on) continue;
    if (i === 0) document.getElementById('wait').style.opacity = local % 1 < 0.6 ? 1 : 0.35;
    if (i === 1) {
      // 見出しに重ならないように、余白のぶんだけ上から降ろしながら現す
      const k = out((local - 0.5) / 0.6);
      const push = document.getElementById('push');
      push.style.opacity = k;
      push.style.transform = 'translateY(' + (-40 * (1 - k)) + 'px) scale(' + (0.96 + 0.04 * k) + ')';
    }
    if (i >= 2 && i <= 4) {
      const name = ['swipe', 'video', 'audio'][i - 2];
      const img = document.getElementById(name);
      const src = frames[name][Math.floor(local * ${PHONE_FPS}) % ${PHONE_FRAMES}];
      if (img.src !== src) { img.src = src; jobs.push(img.decode()); }
    }
    if (i === 5) document.querySelectorAll('.line').forEach((line, n) => { line.style.opacity = out((local - 0.5 - n * 0.6) / 0.3); });
  }
  await Promise.all(jobs);
};
</script></body></html>`;
}

export async function buildPromo(browser, dir) {
  for (const lang of ['en', 'ja']) {
    await capture(browser, lang, dir);
    const suffix = lang === 'en' ? '' : `.${lang}`;
    const frames = Object.fromEntries(['swipe', 'video', 'audio'].map((name) => [name,
      Array.from({ length: PHONE_FRAMES }, (_, i) => pathToFileURL(path.join(dir, `${lang}-${name}${String(i).padStart(2, '0')}.png`)).href)]));
    const source = path.join(dir, `${lang}-promo.html`);
    fs.writeFileSync(source, html(lang, frames));
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('pageerror', (error) => { throw error; });
    await page.goto(pathToFileURL(source).href);
    for (let i = 0; i < LENGTH * FPS; i += 1) {
      await page.evaluate((time) => window.render(time), i / FPS);
      await page.screenshot({ path: path.join(dir, `${lang}-p${String(i).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 92 });
    }
    await page.close();
    const file = path.join(assetsDir, `promo${suffix}.mp4`);
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-framerate', String(FPS), '-i', path.join(dir, `${lang}-p%04d.jpg`), '-i', path.join(here, 'bgm.m4a'),
      '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-crf', '21', '-preset', 'slow', '-pix_fmt', 'yuv420p',
      '-af', `loudnorm=I=-16:TP=-1.5:LRA=11,afade=t=out:st=${LENGTH - 1.8}:d=1.8`, '-ar', '48000', '-c:a', 'aac', '-b:a', '128k', '-t', String(LENGTH), '-movflags', '+faststart', file], { stdio: 'inherit' });
    console.log(`書き出し: ${path.relative(process.cwd(), file)} (${(fs.statSync(file).size / 1e6).toFixed(2)} MB)`);
  }
}
