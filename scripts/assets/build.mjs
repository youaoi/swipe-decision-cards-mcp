#!/usr/bin/env node
// README に載せる紹介素材（assets/）を書き出す。
//
// 使い方（リポジトリの直下で）:
//   PLAYWRIGHT_PATH=/path/to/node_modules/playwright node scripts/assets/build.mjs          # すべて
//   PLAYWRIGHT_PATH=/path/to/node_modules/playwright node scripts/assets/build.mjs cover    # 表紙（cover(.ja).gif / .jpg）と social.jpg
//   PLAYWRIGHT_PATH=/path/to/node_modules/playwright node scripts/assets/build.mjs stills   # 画面一覧・流れ図
//   PLAYWRIGHT_PATH=/path/to/node_modules/playwright node scripts/assets/build.mjs demo     # デモ動画（demo(.ja).gif / demo(.ja).mp4）
//   PLAYWRIGHT_PATH=/path/to/node_modules/playwright node scripts/assets/build.mjs promo    # プロモ動画（promo(.ja).mp4）
//
// 必要なもの:
//   - Node.js 24 以上と、このリポジトリの npm ci
//   - Playwright。依存には入れていないので、PLAYWRIGHT_PATH でパッケージのフォルダを渡す。
//     指定がなければ require('playwright') を試す
//   - ffmpeg（表紙とデモ動画。PATH にあること）
//   - Google Chrome（見本の H.264 動画を画面に出すため）
//
// 仕組み:
//   - 一時フォルダにデータを置いて、空いているポートでサーバーを起動する。稼働中のサービスや既定のデータには触れない
//   - アプリの画面は本物を撮る。見本のカード（lib.mjs）は架空のもの
//   - 通知は手元の受け口で受け取り、外へは何も送らない
//   - 書き出し先: assets/cover(.ja).gif, cover(.ja).jpg, social.jpg, screens(.ja).png, flow(.ja).png, promo(.ja).mp4, demo(.ja).gif, demo(.ja).mp4（demo の mp4 は git に入れない）
//   - 文言や構図は pages.mjs（静止画）と demo.mjs（動画）で変える。表紙に出すロゴは icons/
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assetsDir, loadPlaywright } from './lib.mjs';

const what = process.argv[2] ?? 'all';
if (!['all', 'cover', 'stills', 'demo', 'promo'].includes(what)) {
  console.error('使い方: node scripts/assets/build.mjs [all|cover|stills|demo|promo]');
  process.exit(1);
}

const { chromium } = loadPlaywright();
const browser = await chromium.launch({ channel: 'chrome' });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-assets-work-'));
fs.mkdirSync(assetsDir, { recursive: true });
try {
  if (what === 'all' || what === 'cover') await (await import('./cover.mjs')).buildCover(browser, dir);
  if (what === 'all' || what === 'stills') await (await import('./stills.mjs')).buildStills(browser, dir);
  if (what === 'all' || what === 'promo') await (await import('./promo.mjs')).buildPromo(browser, dir);
  if (what === 'all' || what === 'demo') await (await import('./demo.mjs')).buildDemo(browser, dir);
} finally {
  await browser.close();
  if (!process.env.KEEP_WORK) fs.rmSync(dir, { recursive: true, force: true });
  else console.log(`作業フォルダ: ${dir}`);
}
process.exit(0);
