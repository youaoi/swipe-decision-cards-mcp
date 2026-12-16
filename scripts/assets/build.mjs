#!/usr/bin/env node
// README に載せる紹介素材（assets/）を書き出す。
//
// 使い方（リポジトリの直下で）:
//   PLAYWRIGHT_PATH=/path/to/node_modules/playwright node scripts/assets/build.mjs          # すべて
//   PLAYWRIGHT_PATH=/path/to/node_modules/playwright node scripts/assets/build.mjs stills   # 表紙・画面一覧・流れ図
//   PLAYWRIGHT_PATH=/path/to/node_modules/playwright node scripts/assets/build.mjs demo     # デモ動画（demo.gif / demo.mp4）
//
// 必要なもの:
//   - Node.js 24 以上と、このリポジトリの npm ci
//   - Playwright（Chromium つき）。依存には入れていないので、PLAYWRIGHT_PATH でパッケージのフォルダを渡す。
//     指定がなければ require('playwright') を試す
//   - ffmpeg（デモ動画だけ。PATH にあること）
//
// 仕組み:
//   - 一時フォルダにデータを置いて、空いているポートでサーバーを起動する。稼働中のサービスや既定のデータには触れない
//   - アプリの画面は本物を撮る。見本のカード（lib.mjs）は架空のもの
//   - 通知は手元の受け口で受け取り、外へは何も送らない
//   - 書き出し先: assets/cover(.ja).jpg, social.jpg, screens(.ja).png, flow(.ja).png, demo.gif, demo.mp4（demo.mp4 は git に入れない）
//   - 文言や構図は pages.mjs（静止画）と demo.mjs（動画）で変える。表紙に出すロゴは icons/
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assetsDir, loadPlaywright } from './lib.mjs';

const what = process.argv[2] ?? 'all';
if (!['all', 'stills', 'demo'].includes(what)) {
  console.error('使い方: node scripts/assets/build.mjs [all|stills|demo]');
  process.exit(1);
}

const { chromium } = loadPlaywright();
const browser = await chromium.launch();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-assets-work-'));
fs.mkdirSync(assetsDir, { recursive: true });
try {
  if (what !== 'demo') await (await import('./stills.mjs')).buildStills(browser, dir);
  if (what !== 'stills') await (await import('./demo.mjs')).buildDemo(browser, dir);
} finally {
  await browser.close();
  if (!process.env.KEEP_WORK) fs.rmSync(dir, { recursive: true, force: true });
  else console.log(`作業フォルダ: ${dir}`);
}
process.exit(0);
