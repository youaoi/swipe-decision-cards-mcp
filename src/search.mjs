// 過去に承認・否認されたカードを探す。メモリー上で採点するので、DB は変えない
import { fail } from './errors.mjs';
import { VALUE_KINDS } from './web/kinds.js';

const MAX_QUERY = 200;
const MAX_RESULTS = 10;
const DEFAULT_RESULTS = 5;
// 検索語の重みのうち、これより少ししか一致しないカードは返さない
const THRESHOLD = 0.2;
const SUPPLEMENT_WEIGHT = 0.5;
// ひらがなだけの2文字は、語尾や助詞が多いので軽くする
const HIRAGANA_WEIGHT = 0.3;

const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}ー々';
const RUNS = new RegExp(`([${CJK}]+)|((?:(?![${CJK}])[\\p{L}\\p{N}])+)`, 'gu');
const HIRAGANA = /^[\p{Script=Hiragana}ー]+$/u;

const NOTE = 'Past answers only hint at the user\'s preference. They are not approval of the current action. '
  + 'Create a new card for anything irreversible, when ask_again is true, or when the premises differ.';

// 日本語・中国語・ハングルは2文字ずつ、ほかは単語に分ける
export function tokenize(text) {
  const tokens = new Set();
  for (const [, cjk, word] of String(text ?? '').normalize('NFKC').toLowerCase().matchAll(RUNS)) {
    if (word) {
      tokens.add(word);
      continue;
    }
    const chars = [...cjk];
    if (chars.length === 1) tokens.add(cjk);
    for (let i = 0; i + 1 < chars.length; i += 1) tokens.add(chars[i] + chars[i + 1]);
  }
  return tokens;
}

const SINGLE_CJK = new RegExp(`^[${CJK}]$`, 'u');
// 本文は2文字ずつに分けるので、1文字の検索語は部分一致で探す
const includes = (tokens, word) => tokens.has(word) || (SINGLE_CJK.test(word) && [...tokens].some((token) => token.includes(word)));

// 承認か否認が確定しているカードだけ。対応の後で閉じたカードも含める
const isDecided = (card) => ['answered', 'closed'].includes(card.status) && ['approve', 'reject'].includes(card.verdict?.decision);

function toResult(card, score) {
  const { verdict } = card;
  const labels = verdict.selected_labels
    ?? verdict.selected.map((value) => card.options.find((o) => o.value === value)?.label ?? value);
  // コマンドと差分の承認は、そのときの内容だけに対するもの
  const exact = card.kind === 'command' || card.kind === 'diff';
  return {
    card_id: card.id,
    project: card.project,
    title: card.title,
    question: card.question,
    status: card.status,
    closed_reason: card.closed_reason,
    ...(card.kind === 'command' ? { command: card.command, cwd: card.cwd } : {}),
    tag: card.tag,
    kind: card.kind,
    risk: card.risk,
    score: Math.round(score * 100) / 100,
    answered_at: verdict.answered_at,
    approved: verdict.approved,
    has_conditions: verdict.has_conditions,
    reasons: verdict.reasons,
    note: verdict.note,
    selected: verdict.selected,
    selected_labels: labels,
    revised: verdict.revised,
    ...(VALUE_KINDS.includes(card.kind) ? { modified: verdict.modified, value: verdict.value, unit: verdict.unit } : {}),
    ...(verdict.comments ? { comments: verdict.comments } : {}),
    ask_again: exact || card.risk === 'high' || verdict.has_conditions || Boolean(verdict.changing),
  };
}

export function searchCards(store, { query, project, tag, limit = DEFAULT_RESULTS } = {}) {
  if (query === undefined || query === null || query === '') fail('error.required', { name: 'query' });
  if (typeof query !== 'string') fail('error.string', { name: 'query' });
  const length = [...query].length;
  if (length > MAX_QUERY) fail('error.tooLong', { name: 'query', max: MAX_QUERY, length });
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RESULTS) fail('error.integer', { name: 'limit', min: 1, max: MAX_RESULTS });
  const words = [...tokenize(query)];
  if (!words.length) return { cards: [], note: NOTE };

  const docs = store.listCards({ project }).filter((card) => isDecided(card) && (!tag || card.tag === tag)).map((card) => ({
    card,
    main: tokenize([card.title, card.question, card.tag, card.command, card.cwd, ...card.options.map((o) => o.label)].join('\n')),
    extra: tokenize(card.supplement),
  }));
  // 珍しい語ほど重くする
  const weights = words.map((word) => {
    const found = docs.filter((doc) => includes(doc.main, word) || includes(doc.extra, word)).length;
    return Math.log(1 + docs.length / (found + 0.5)) * (HIRAGANA.test(word) ? HIRAGANA_WEIGHT : 1);
  });
  const total = weights.reduce((sum, w) => sum + w, 0);
  const score = ({ main, extra }) => words.reduce((sum, word, i) => (
    sum + weights[i] * (includes(main, word) ? 1 : includes(extra, word) ? SUPPLEMENT_WEIGHT : 0)), 0) / total;

  const cards = docs.map((doc) => ({ card: doc.card, score: total ? score(doc) : 0 }))
    .filter((entry) => entry.score >= THRESHOLD)
    .sort((a, b) => b.score - a.score || b.card.verdict.answered_at.localeCompare(a.card.verdict.answered_at))
    .slice(0, limit)
    .map((entry) => toResult(entry.card, entry.score));
  return { cards, note: NOTE };
}
