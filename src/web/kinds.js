// カードの種類ごとの判定と表示。サーバーと画面で共有する。
import { detectDanger, hasInvisible, visible } from './danger.js';

export const KINDS = ['yesno', 'choice', 'compare', 'command', 'number', 'datetime', 'rank', 'diff'];
export const COMMAND_MAX = 4_000;
// Slack に全文を出せるコマンドの長さ。超えるものは Slack から承認させない
export const SLACK_COMMAND_MAX = 3000;

export const commandWarnings = (card) => [
  ...detectDanger(card.command),
  ...(hasInvisible(card.cwd ?? '') || hasInvisible(card.title ?? '') ? [{ reason: 'invisible' }] : []),
];

// command の件名は、見えない文字を番号で見せる（ほかの種類は、絵文字などを崩さないように、そのまま）
export const titleText = (card) => (card.kind === 'command' ? visible(card.title) : card.title);

// 中身を開いて確かめないと承認できない種類（重要カードの制限とは別）
export const needsDetail = (card) => card.kind === 'diff' || (card.kind === 'command' && commandWarnings(card).length > 0);

// Slack ログインで、重要承認者と管理者にしか承認できないカード（サーバーも同じ判定をする）
export const needsHighRole = (card) => card.risk === 'high' || (card.kind === 'command' && commandWarnings(card).length > 0);

// 回答画面の詳細シートだけで承認できる種類。重要な command は、スワイプや Slack を許可する設定があっても同じ
export const sheetOnly = (card) => needsDetail(card) || (card.kind === 'command' && card.risk === 'high');

export const slackApprovable = (card) => card.kind !== 'diff'
  && !(card.kind === 'command' && (sheetOnly(card) || card.command.length > SLACK_COMMAND_MAX));

const NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

// 範囲と刻みに合う数なら、そろえた文字列。合わなければ null
export function parseNumber(spec, value) {
  const source = String(value ?? '').trim();
  if (!NUMBER_RE.test(source)) return null;
  const number = Number(source);
  if (!Number.isFinite(number) || number < spec.min || number > spec.max) return null;
  if (spec.step !== undefined) {
    const steps = (number - spec.min) / spec.step;
    if (Math.abs(steps - Math.round(steps)) > Math.min(1e-6, 1e-9 * Math.max(1, Math.abs(steps)))) return null;
  }
  return String(number);
}

// 時差（Z か +09:00）のある日時だけを受けて、UTC にそろえる。違えば null
export function parseDateTime(value) {
  const source = String(value ?? '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/.exec(source);
  if (!match || Number.isNaN(Date.parse(source))) return null;
  // 2月30日のような日付は、翌月にずらさず断る
  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  // 秒より細かい違いは画面に出せないので、秒にそろえる
  return new Date(Math.floor(Date.parse(source) / 1000) * 1000).toISOString();
}

// 回答できない日時の理由。問題がなければ null
export function dateTimeProblem(spec, value, now) {
  const iso = parseDateTime(value);
  if (!iso) return 'format';
  if (Date.parse(iso) < now) return 'past';
  if ((spec.min && iso < spec.min) || (spec.max && iso > spec.max)) return 'range';
  return null;
}

export const dateTimeText = (iso, lang) => new Date(iso).toLocaleString(lang, {
  year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
  // 秒があるのに隠すと、承認した時刻と違って見える
  ...(new Date(iso).getUTCSeconds() ? { second: '2-digit' } : {}),
});

// number の範囲と刻み、datetime の範囲を、1行ずつの文にする
export function constraintTexts(card, t, lang) {
  if (card.kind === 'number') {
    const { min, max, step } = card.number;
    return [
      t('number.range', { min: numberText(card, min), max: numberText(card, max) }),
      ...(step === undefined ? [] : [t('number.step', { step: numberText(card, step) })]),
    ];
  }
  if (card.kind !== 'datetime') return [];
  const { min, max } = card.datetime;
  return [
    ...(min ? [t('datetime.min', { date: dateTimeText(min, lang) })] : []),
    ...(max ? [t('datetime.max', { date: dateTimeText(max, lang) })] : []),
  ];
}

export const numberText = (card, value) => (card.number?.unit ? `${value} ${card.number.unit}` : String(value));

// number・datetime・rank の回答の値を、人が読む形にする
export function valueText(card, values, lang) {
  if (!values?.length) return '';
  if (card.kind === 'number') return numberText(card, values[0]);
  if (card.kind === 'datetime') return dateTimeText(values[0], lang);
  if (card.kind === 'rank') {
    return values.map((v, i) => `${i + 1}. ${card.options.find((o) => o.value === v)?.label ?? v}`).join(' → ');
  }
  return values.join(', ');
}

export const VALUE_KINDS = ['number', 'datetime', 'rank'];
