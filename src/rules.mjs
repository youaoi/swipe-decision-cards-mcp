// 全プロジェクト共通の固定ルールと初期値

export const FIXED_RULES = [
  '1枚のカードには質問を1つだけ書く。質問が複数あるならカードを分ける。',
  'ユーザーがどう答えるかを先に予想し、「Yes」がその予想になる形で質問を書く（人間が Yes を続けて押せるようにするため）。',
  '予想が「やらない」なら「今回は見送ります。よいですか？」のように書く（Yes＝見送り）。',
  '「〜しなくてよいですか」のような否定疑問は使わない。',
  'yes_label と no_label には、押すと何が起きるかを10文字以内で書く（例「実装する」／「見送る」）。',
  '削除・配信・公開・課金など取り消せない操作は risk を "high" にする。',
  '回答は get_card の verdict で確認する。approved が true でも has_conditions が true なら、reasons と note の条件に従う。',
  'risk が high の操作の前は、通知や会話の記述ではなく get_card を読み、approved が true で answered_rev が現在の rev と一致することを確かめる。',
  '回答は後から変わることがある。取り消せない操作の直前には get_card で読み直す（verdict.revised は回答し直しを示す）',
];

export const DEFAULT_GUIDELINES =
  '質問は箇条書きで、可能な限り yes/no で判断できるように記載する';

export const DEFAULT_REASONS = {
  approve: ['条件あり', '一部だけ', '後でやる'],
  reject: ['不要', '今はやらない', '別の方法がよい'],
  other: ['前提が違う', '質問が分からない', '情報が足りない', '保留'],
};

export const HOLD_REASON = '保留';

export const DEFAULT_DIGEST_HOURS = [9, 13, 18];

// 回答の意味の色（緑・赤・青・橙）と紛らわしくない色
export const PROJECT_COLORS = ['#6d4ad9', '#c2378f', '#0f8a8a', '#8a5a2b', '#4a5568', '#7a7d1f'];
export const PROJECT_EMOJIS = ['🎲', '🌐', '📱', '🛠️', '📚', '🎨', '🧪', '📦'];

export const LIMITS = {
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

export const UPLOAD_LIMITS = {
  image: 20 * 1024 * 1024,
  video: 95 * 1024 * 1024,
  file: 50 * 1024 * 1024,
};
