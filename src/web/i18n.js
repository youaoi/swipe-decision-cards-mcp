// 画面とサーバーで共通の言語切り替え。文言は locales/ の表に置く（ja を基準にする）。
import en from './locales/en.js';
import ja from './locales/ja.js';
import ko from './locales/ko.js';
import zhCN from './locales/zh-CN.js';

export const LOCALES = { ja, en, 'zh-CN': zhCN, ko };

// 選択肢に出す名前は、それぞれの言語で書く
export const LANGUAGES = { ja: '日本語', en: 'English', 'zh-CN': '简体中文', ko: '한국어' };

// 'ja_JP.UTF-8' や 'zh-Hans' のような指定を対応言語にそろえる。対応がなければ null
export function matchLanguage(value) {
  const code = String(value ?? '').trim().toLowerCase().split(/[-_.]/)[0];
  return { ja: 'ja', en: 'en', zh: 'zh-CN', ko: 'ko' }[code] ?? null;
}

export function translator(lang) {
  const table = LOCALES[lang] ?? en;
  return (key, params = {}) => {
    const message = table[key] ?? en[key] ?? key;
    return typeof message === 'function' ? message(params) : message;
  };
}
