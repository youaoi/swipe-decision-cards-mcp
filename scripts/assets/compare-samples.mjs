// 比較判断カードのデモ用サンプル画像（Revolution Mat 現行 + A/B/C 候補）を書き出す。
import fs from 'node:fs';
import path from 'node:path';

const MAT_STYLES = {
  current: {
    name: 'Current',
    bg1: '#2d7a4e', bg2: '#1a4c30',
    borderOuter: '#8d6e43', borderInner: '#d2b47c',
    pattern: '#ffffff12', corner: '#e2c996',
    ribbonBg: '#f6d57a', ribbonFg: '#2c1e06',
    cardBg: '#ffffff', cardInk: '#b82534',
  },
  a: {
    name: 'Wine Red',
    bg1: '#862538', bg2: '#551422',
    borderOuter: '#cfa468', borderInner: '#e9cc99',
    pattern: '#ffdfd41a', corner: '#f2d9a8',
    ribbonBg: '#f8e6bd', ribbonFg: '#4c0f1d',
    cardBg: '#fffdf8', cardInk: '#9d1b30',
  },
  b: {
    name: 'Deep Velvet',
    bg1: '#591629', bg2: '#290712',
    borderOuter: '#d7b06b', borderInner: '#f3d9a1',
    pattern: '#f3d9a11c', corner: '#ffe4a8',
    ribbonBg: '#3a0b19', ribbonFg: '#fce3a6',
    cardBg: '#fffefa', cardInk: '#b51d32',
  },
  c: {
    name: 'High Contrast',
    bg1: '#3b0e28', bg2: '#1a0411',
    borderOuter: '#f2b844', borderInner: '#ffd97a',
    pattern: '#ffd97a16', corner: '#ffd97a',
    ribbonBg: '#f2b844', ribbonFg: '#1f0612',
    cardBg: '#ffffff', cardInk: '#d31932',
  },
};

function makeMatSvg(variant, lang = 'en') {
  const p = MAT_STYLES[variant];
  const gradId = `mg-${variant}-${lang}`;
  const ribbonText = lang === 'ja' ? '革命中' : 'REVOLUTION';
  const ribbonFont = lang === 'ja'
    ? 'font-size="11.5" font-weight="800" font-family="-apple-system, \'Hiragino Sans\', \'Noto Sans JP\', sans-serif"'
    : 'font-size="9.5" font-weight="800" letter-spacing="0.6" font-family="-apple-system, Helvetica, Arial, sans-serif"';
  const diamonds = [];
  for (let y = 18; y <= 132; y += 22) {
    for (let x = 18; x <= 102; x += 22) {
      diamonds.push(`<polygon points="${x},${y - 4} ${x + 4},${y} ${x},${y + 4} ${x - 4},${y}" fill="${p.pattern}" />`);
    }
  }
  const ornament = (transform) => {
    const inner = variant === 'c'
      ? `<path d="M11 26 L11 11 L26 11" fill="none" stroke="${p.corner}" stroke-width="2.5" /><rect x="14" y="14" width="5" height="5" fill="${p.corner}" />`
      : variant === 'b'
        ? `<path d="M12 29 C12 16 16 12 29 12" fill="none" stroke="${p.corner}" stroke-width="2" /><circle cx="16" cy="16" r="3.4" fill="${p.corner}" /><circle cx="16" cy="16" r="1.4" fill="${p.bg2}" />`
        : `<path d="M12 24 L24 12" stroke="${p.corner}" stroke-width="1.6" fill="none" /><circle cx="13.5" cy="13.5" r="2.2" fill="${p.corner}" />`;
    return `<g transform="${transform}">${inner}</g>`;
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 150" width="240" height="300" preserveAspectRatio="xMidYMid slice">
    <defs>
      <radialGradient id="${gradId}" cx="50%" cy="44%" r="68%">
        <stop offset="0%" stop-color="${p.bg1}" />
        <stop offset="100%" stop-color="${p.bg2}" />
      </radialGradient>
    </defs>
    <rect x="0" y="0" width="120" height="150" fill="url(#${gradId})" />
    ${diamonds.join('')}
    <rect x="6" y="6" width="108" height="138" rx="11" fill="none" stroke="${p.borderOuter}" stroke-width="${variant === 'c' ? 3.5 : 2.6}" />
    <rect x="11" y="11" width="98" height="128" rx="8" fill="none" stroke="${p.borderInner}" stroke-width="1.1" opacity="0.9" />
    ${ornament('translate(0,0)')}
    ${ornament('translate(120,0) scale(-1,1)')}
    ${ornament('translate(0,150) scale(1,-1)')}
    ${ornament('translate(120,150) scale(-1,-1)')}
    <circle cx="60" cy="53" r="41" fill="none" stroke="${p.pattern}" stroke-width="2" />
    <g>
      <rect x="16" y="40" width="88" height="26" rx="13" fill="${p.ribbonBg}" stroke="${p.corner}" stroke-width="${variant === 'b' ? 1.5 : 1}" />
      <text x="60" y="56.5" text-anchor="middle" fill="${p.ribbonFg}" ${ribbonFont}>${ribbonText}</text>
    </g>
    <rect x="24" y="78" width="32" height="42" rx="4" fill="${p.cardBg}" stroke="#d8d2c6" stroke-width="1" transform="rotate(7 40 99)" />
    <rect x="28" y="82" width="24" height="34" rx="2" fill="${p.bg1}" opacity="0.85" transform="rotate(7 40 99)" />
    <g>
      <rect x="69" y="97" width="32" height="42" rx="4" fill="#00000044" transform="rotate(-9 85 118)" />
      <rect x="67" y="95" width="32" height="42" rx="4" fill="${p.cardBg}" stroke="${variant === 'c' ? '#111' : '#d8d2c6'}" stroke-width="1.2" transform="rotate(-9 83 116)" />
      <g transform="rotate(-9 83 116)">
        <text x="72" y="108" fill="${p.cardInk}" font-size="10" font-weight="800" font-family="-apple-system, Helvetica, Arial, sans-serif">A</text>
        <path d="M74 111 c0 0 3.2 2.5 3.2 4.3 c0 1.3-1 2-1.8 2 c-0.7 0-1.1-.4-1.4-.9 c-.3.5-.7.9-1.4.9 c-.8 0-1.8-.7-1.8-2 c0-1.8 3.2-4.3 3.2-4.3z" fill="${p.cardInk}" />
        <rect x="79" y="120" width="12" height="11" rx="2" fill="${p.bg1}" opacity="0.22" />
      </g>
      <circle cx="104" cy="134" r="5.5" fill="${p.corner}" stroke="${p.bg2}" stroke-width="1.2" />
      <circle cx="104" cy="134" r="2" fill="${p.bg2}" />
    </g>
  </svg>`;
}

export async function renderMatSamples(browser, dir, lang = 'en') {
  const samplesDir = path.join(dir, `samples-${lang}`);
  fs.mkdirSync(samplesDir, { recursive: true });
  const context = await browser.newContext({ viewport: { width: 240, height: 300 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const out = {};
  try {
    for (const variant of Object.keys(MAT_STYLES)) {
      await page.setContent(`<!doctype html><html><head><style>*{margin:0;padding:0}html,body{width:240px;height:300px;overflow:hidden}</style></head><body>${makeMatSvg(variant, lang)}</body></html>`);
      const file = path.join(samplesDir, `mat-${variant}.png`);
      await page.screenshot({ path: file });
      out[variant] = file;
    }
  } finally {
    await context.close();
  }
  return out;
}
