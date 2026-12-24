// 全プロジェクト共通の制限と初期値。文面（固定ルール、作成方針、理由の候補）は web/locales/ にある
import { LOCALES } from './web/i18n.js';

// どの言語で「保留」を選んでも、保留になる
export const HOLD_REASONS = Object.values(LOCALES).map((locale) => locale['defaults.hold']);

export const DEFAULT_DIGEST_MINUTES = 30;

// 回答の意味の色（緑・赤・青・橙）と紛らわしくない色
export const PROJECT_COLORS = ['#6d4ad9', '#c2378f', '#0f8a8a', '#8a5a2b', '#4a5568', '#7a7d1f'];
export const PROJECT_EMOJIS = ['🎲', '🌐', '📱', '🛠️', '📚', '🎨', '🧪', '📦'];

const LIMITS = {
  title: 30,
  question: 160,
  label: 10,
  yesReason: 60,
  supplement: 10_000,
  note: 2_000,
  reason: 30,
  guidelines: 2_000,
  shortText: 60,
};

// 同じ内容でも言語によって長くなるので、短文の上限を変える（日本語・中国語が基準）
const SCALE = { ja: 1, 'zh-CN': 1, ko: 1.5, en: 2 };

export function limitsFor(lang) {
  const scale = SCALE[lang] ?? SCALE.en;
  const scaled = Object.fromEntries(['title', 'question', 'label', 'yesReason', 'reason'].map((key) => [key, LIMITS[key] * scale]));
  return { ...LIMITS, ...scaled };
}

// 保存済みの内容を読み直すときの上限（言語を切り替えても、前の言語のカードや理由を弾かない）
export const MAX_LIMITS = limitsFor('en');

// 回答に添える画像。画面で長辺 2048px に縮めてから送る
export const ANSWER_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const ANSWER_IMAGE_MAX = 4;

export const UPLOAD_LIMITS = {
  image: 20 * 1024 * 1024,
  video: 95 * 1024 * 1024,
  audio: 50 * 1024 * 1024,
  file: 50 * 1024 * 1024,
};
