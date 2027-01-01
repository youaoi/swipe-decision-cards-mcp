// 保存と判定。カードの状態は「回答の履歴」と rev から毎回導く（同期ずれを作らない）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fail } from './errors.mjs';
import {
  DEFAULT_DIGEST_MINUTES,
  HOLD_REASONS,
  MAX_LIMITS,
  PROJECT_COLORS,
  PROJECT_EMOJIS,
  UPLOAD_LIMITS,
  limitsFor,
  ANSWER_IMAGE_MAX,
  ANSWER_IMAGE_MAX_BYTES,
} from './rules.mjs';
import { LANGUAGES, LOCALES, translator } from './web/i18n.js';
import { findLine, parseDiff } from './web/diff.js';
import { parseEmbed } from './web/embeds.js';
import { hasInvisible } from './web/danger.js';
import { COMMAND_MAX, KINDS, VALUE_KINDS, commandWarnings, dateTimeProblem, needsDetail, parseDateTime, parseNumber, slackApprovable } from './web/kinds.js';

// 承認も否認もしていない回答の状態
const UNDECIDED = ['hold', 'returned'];

const SYSTEM_SCHEMA = `
CREATE TABLE IF NOT EXISTS projects(
  slug TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, emoji TEXT NOT NULL,
  guidelines TEXT NOT NULL, guidelines_rev INTEGER NOT NULL, reasons TEXT NOT NULL,
  allow_swipe_high_risk INTEGER NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  digest_minutes INTEGER NOT NULL DEFAULT 30);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS project_history(id INTEGER PRIMARY KEY, slug TEXT, changes TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS card_index(card_id TEXT PRIMARY KEY, project TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS uploads(
  id TEXT PRIMARY KEY, token TEXT UNIQUE, project TEXT NOT NULL, filename TEXT NOT NULL,
  mime TEXT NOT NULL, kind TEXT NOT NULL, size INTEGER, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS outbox(
  id INTEGER PRIMARY KEY, card_id TEXT NOT NULL, rev INTEGER NOT NULL,
  due_at INTEGER NOT NULL, sent_at INTEGER, error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  channel TEXT NOT NULL DEFAULT 'ntfy', idle INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS push_subscriptions(
  id TEXT PRIMARY KEY, endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
  credential_id TEXT NOT NULL, name TEXT NOT NULL, normal_mode TEXT NOT NULL DEFAULT 'digest', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS slack_posts(
  card_id TEXT PRIMARY KEY, channel TEXT, ts TEXT, rev INTEGER NOT NULL DEFAULT 0, detail TEXT NOT NULL DEFAULT '',
  msg_count INTEGER NOT NULL DEFAULT 0, dirty INTEGER NOT NULL DEFAULT 1, due_at INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS minatto_posts(
  card_id TEXT PRIMARY KEY, channel TEXT, message_id INTEGER, seq INTEGER NOT NULL DEFAULT 0,
  result TEXT, replied INTEGER, dirty INTEGER NOT NULL DEFAULT 1, due_at INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS notices(
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, params TEXT NOT NULL, at TEXT NOT NULL,
  due_at INTEGER NOT NULL, sent_at INTEGER, error TEXT, attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS receipts(
  card_id TEXT NOT NULL, response_id INTEGER NOT NULL, read_at TEXT, nudged_at INTEGER,
  PRIMARY KEY(card_id, response_id));
CREATE TABLE IF NOT EXISTS finished(card_id TEXT PRIMARY KEY, response_id INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS answer_events(
  id TEXT PRIMARY KEY, card_id TEXT NOT NULL, rev INTEGER NOT NULL, response_id INTEGER NOT NULL,
  due_at INTEGER NOT NULL, sent_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0, error TEXT,
  created_at INTEGER NOT NULL, UNIQUE(card_id, response_id));
`;

const PROJECT_SCHEMA = `
CREATE TABLE IF NOT EXISTS cards(
  id TEXT PRIMARY KEY, rev INTEGER NOT NULL, closed TEXT, data TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS responses(
  id INTEGER PRIMARY KEY, card_id TEXT NOT NULL, card_rev INTEGER NOT NULL, decision TEXT NOT NULL,
  reasons TEXT NOT NULL, note TEXT NOT NULL, selected TEXT NOT NULL, via TEXT NOT NULL,
  created_at TEXT NOT NULL, effective_at INTEGER NOT NULL, undone_at TEXT, actor TEXT);
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY, card_id TEXT NOT NULL, author TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS attachments(
  id TEXT PRIMARY KEY, card_id TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL,
  kind TEXT NOT NULL, size INTEGER NOT NULL, caption TEXT NOT NULL, position INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS responses_card ON responses(card_id);
CREATE INDEX IF NOT EXISTS responses_effective ON responses(effective_at);
CREATE INDEX IF NOT EXISTS messages_card ON messages(card_id);
CREATE INDEX IF NOT EXISTS attachments_card ON attachments(card_id);
`;

// Web Push の通常カードの受け方。each = 1枚ずつ、digest = まとめて、off = 受けない
export const PUSH_MODES = ['each', 'digest', 'off'];
const MAX_PUSH_SUBSCRIPTIONS = 20;
// Slack ログインの購読（所有者は slack:<userId>）は、1人あたりと全体で別に数える
const MAX_SLACK_PUSH_PER_USER = 5;
const MAX_SLACK_PUSH_SUBSCRIPTIONS = 500;
const isSlackOwner = (credentialId) => credentialId.startsWith('slack:');

// 0.4.0 で足した列。古いデータには起動時に追加する
const PROJECT_COLUMNS = {
  paused: 'INTEGER NOT NULL DEFAULT 0',
  notify_normal: 'INTEGER NOT NULL DEFAULT 1',
  notify_urgent: 'INTEGER NOT NULL DEFAULT 1',
  digest_offset: 'INTEGER NOT NULL DEFAULT 0',
  position: 'INTEGER NOT NULL DEFAULT 0',
  wait_command: 'INTEGER NOT NULL DEFAULT 1',
  // まとめ通知の間隔を、全体の設定に合わせるか
  digest_inherit: 'INTEGER NOT NULL DEFAULT 1',
};
// 読み取り専用の wait では使わないので、この列がないデータ（古い版）でも開く
const OPTIONAL_COLUMNS = ['wait_command', 'digest_inherit'];
// 画面上部のプロジェクト一覧の並び順。recent = 最近カードが追加されたプロジェクトが先頭
const PROJECT_ORDERS = ['recent', 'manual', 'name'];
const DEFAULT_PROJECT_ORDER = 'recent';
// 読み取り専用では移行できないので、今の形かどうかだけを確かめる
const REQUIRED_COLUMNS = {
  projects: ['slug', 'digest_minutes', ...Object.keys(PROJECT_COLUMNS).filter((name) => !OPTIONAL_COLUMNS.includes(name))],
  settings: ['key', 'value'],
  card_index: ['card_id', 'project'],
};
const hasColumns = (db, table, names) => {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  return names.every((name) => columns.includes(name));
};
// 手が空いた AI が待っているカードの、まとめて送る予定を早める。続けて待ち始めた分を1通にできる間を置く
const IDLE_DELAY_MS = 30_000;

function hurry(system, cardIds, now) {
  if (system.prepare("SELECT value FROM settings WHERE key = 'notify_idle'").get()?.value !== '1') return;
  // 予定がもう近い分は、遅らせずに目印だけを付ける。目印の付いた分は、待ち直しても動かさない
  const update = system.prepare('UPDATE outbox SET idle = 1, due_at = MIN(due_at, ?) WHERE card_id = ? AND sent_at IS NULL AND attempts = 0 AND idle = 0');
  system.exec('BEGIN IMMEDIATE');
  try {
    for (const id of cardIds) update.run(now + IDLE_DELAY_MS, id);
    system.exec('COMMIT');
  } catch (error) {
    system.exec('ROLLBACK');
    throw error;
  }
}

// wait コマンドはデータを読み取り専用で開くので、この書き込みだけを別に開いて行う。
// 列がないデータ（古いサーバー）では何もしない
export function markIdleInData(dataDir, cardIds) {
  const system = new DatabaseSync(path.join(dataDir, 'system.sqlite'));
  try {
    system.exec('PRAGMA busy_timeout=3000');
    if (hasColumns(system, 'outbox', ['idle'])) hurry(system, cardIds, Date.now());
  } finally {
    system.close();
  }
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const MAX_PENDING_UPLOADS = 20;
// 1枚のカードの回答に添える画像の、送る前のもの（付け直しの分を含む）
const MAX_PENDING_ANSWER_IMAGES = 12;

// 画像かどうかは、名前ではなく先頭のバイトで決める
function imageType(buffer) {
  const head = buffer.subarray(0, 12).toString('latin1');
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return { mime: 'image/png', ext: 'png' };
  if (head.startsWith('\xff\xd8\xff')) return { mime: 'image/jpeg', ext: 'jpg' };
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return { mime: 'image/gif', ext: 'gif' };
  if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

const MIME_BY_EXT = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
  '.webm': 'video/webm', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8', '.json': 'application/json', '.log': 'text/plain; charset=utf-8',
};

const kindOf = (mime) =>
  mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'file';

const nowIso = () => new Date().toISOString();
const randomId = (bytes = 8) => crypto.randomBytes(bytes).toString('hex');
const length = (value) => [...value].length;

// AI や呼び出し元の JSON エスケープ崩れで、実改行の代わりにリテラルの \n（\r\n や \\n を含む）が送られることがある。
// 実改行を含まない場合だけリテラル改行を実改行へ戻す（バッククォート内やドライブレター直後は触らない）
export function normalizeNewlines(value) {
  if (typeof value !== 'string') return value;
  const normalized = value.replace(/\r\n?/g, '\n');
  if (normalized.includes('\n')) return normalized;
  return normalized.replace(/(?<!\\)(?<![A-Za-z]:)(?<!`)\\+(?:r\\+n|n)(?!`)/g, '\n');
}

function text(value, name, max, { required = false, multiline = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) fail('error.required', { name });
    return '';
  }
  if (typeof value !== 'string') fail('error.string', { name });
  const trimmed = (multiline ? normalizeNewlines(value) : value).trim();
  if (required && !trimmed) fail('error.required', { name });
  if (length(trimmed) > max) fail('error.tooLong', { name, max, length: length(trimmed) });
  return trimmed;
}

// 見た目の1文字（書記素）。結合文字を重ねた長い入力と、見えない文字で始まるものは断る
const graphemes = new Intl.Segmenter();
function oneCharacter(value, name) {
  const trimmed = text(value, name, 16, { required: true });
  if ([...graphemes.segment(trimmed)].length !== 1 || /^[\p{Cc}\p{Cf}\p{Cs}\p{Z}]/u.test(trimmed)) {
    fail('error.oneCharacter', { name });
  }
  return trimmed;
}

function bool(value, name, fallback = false) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') fail('error.boolean', { name });
  return value;
}

function oneOf(value, name, allowed, fallback) {
  if (value === undefined || value === null) return fallback;
  if (!allowed.includes(value)) fail('error.oneOf', { name, allowed: allowed.join(' / ') });
  return value;
}

const HISTORY_FIELDS = [
  'name', 'emoji', 'color', 'card_guidelines', 'reasons', 'digest_minutes', 'digest_offset',
  'paused', 'notify_normal', 'notify_urgent', 'position', 'allow_swipe_high_risk', 'wait_command',
];

function stringList(value, name, maxItems, maxLength) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > maxItems) fail('error.list', { name, max: maxItems });
  return value.map((item) => text(item, `${name}[]`, maxLength, { required: true }));
}

function integer(value, name, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) fail('error.integer', { name, min, max });
  return value;
}

function normalizeReasons(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const out = {};
  for (const key of ['approve', 'reject', 'other']) {
    out[key] = value[key] === undefined ? fallback[key] : stringList(value[key], `reasons.${key}`, 8, MAX_LIMITS.reason);
  }
  return out;
}

// コマンドと差分は原文のまま保存する（改行の表記を直すと、承認した内容と実行する内容がずれる）
function raw(value, name, max) {
  if (value === undefined || value === null || value === '') fail('error.required', { name });
  if (typeof value !== 'string') fail('error.string', { name });
  if (!value.trim()) fail('error.required', { name });
  if (length(value) > max) fail('error.tooLong', { name, max, length: length(value) });
  return value;
}

const DIFF_MAX = 50_000;
const DIFF_MAX_FILES = 30;
const MAX_COMMENTS = 20;
const COMMENT_MAX = 500;

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

// 種類ごとの項目（command・number・datetime・rank・diff）
function kindData(kind, input, data, limits, limit) {
  if (kind === 'command') {
    data.command = raw(input.command, 'command', COMMAND_MAX);
    data.cwd = text(input.cwd, 'cwd', 500);
  }
  if (kind === 'diff') {
    data.diff = raw(input.diff, 'diff', DIFF_MAX);
    const files = parseDiff(data.diff);
    if (!files) fail('error.diff');
    if (files.length > DIFF_MAX_FILES) fail('error.diffFiles', { max: DIFF_MAX_FILES });
  }
  if (kind === 'number') {
    const spec = input.number;
    if (!isObject(spec) || !Number.isFinite(spec.min) || !Number.isFinite(spec.max) || spec.min >= spec.max
      || (spec.step !== undefined && spec.step !== null && !(Number.isFinite(spec.step) && spec.step > 0))
      || [spec.min, spec.max, spec.step ?? 0].some((n) => Math.abs(n) > Number.MAX_SAFE_INTEGER)) {
      fail('error.numberSpec');
    }
    // 数字で始まる単位は、値の一部に読めてしまう
    if (typeof spec.unit === 'string' && (hasInvisible(spec.unit) || /^\s*\p{N}/u.test(spec.unit))) fail('error.unit');
    data.number = {
      min: spec.min,
      max: spec.max,
      ...(spec.step === undefined || spec.step === null ? {} : { step: spec.step }),
      unit: text(spec.unit, 'number.unit', 20),
    };
    const predicted = stringList(input.predicted, 'predicted', 1, limits.shortText).map((v) => parseNumber(data.number, v));
    if (predicted.length !== 1 || predicted[0] === null) fail('error.numberValue');
    data.predicted = predicted;
  }
  if (kind === 'datetime') {
    const spec = input.datetime ?? {};
    if (!isObject(spec)) fail('error.datetimeFormat');
    data.datetime = {};
    for (const key of ['min', 'max']) {
      if (spec[key] === undefined || spec[key] === null || spec[key] === '') continue;
      data.datetime[key] = parseDateTime(spec[key]) ?? fail('error.datetimeFormat');
    }
    const predicted = stringList(input.predicted, 'predicted', 1, limits.shortText).map(parseDateTime);
    if (predicted.length !== 1 || predicted[0] === null) fail('error.datetimeFormat');
    const { min, max } = data.datetime;
    if ((min && predicted[0] < min) || (max && predicted[0] > max) || (min && max && min > max)) fail('error.datetimeRange');
    data.predicted = predicted;
  }
  if (kind === 'rank') {
    const options = input.options;
    if (!Array.isArray(options) || options.length < 2 || options.length > 6) fail('error.options');
    data.options = options.map((o) => ({
      value: text(o?.value, 'options.value', limits.shortText, { required: true }),
      label: text(o?.label, 'options.label', limits.shortText, { required: true }),
      desc: text(o?.desc, 'options.desc', limit('options', 'yesReason')),
    }));
    const values = data.options.map((o) => o.value);
    if (new Set(values).size !== values.length) fail('error.optionValueDuplicate');
    data.predicted = stringList(input.predicted, 'predicted', 6, limits.shortText);
    if (!isPermutation(data.predicted, values)) fail('error.rank');
  }
}

const isPermutation = (list, values) => list.length === values.length && new Set(list).size === values.length
  && list.every((v) => values.includes(v));

// number・datetime・rank の承認の値を確かめて、そろえる。省略したら予想の値
function answeredValue(data, input, at) {
  const given = input === undefined ? data.predicted : stringList(input, 'selected', 6, MAX_LIMITS.shortText);
  if (data.kind === 'rank') {
    if (!isPermutation(given, data.options.map((o) => o.value))) fail('error.rank');
    return given;
  }
  if (given.length !== 1) fail('notice.choose');
  if (data.kind === 'number') return [parseNumber(data.number, given[0]) ?? fail('error.numberValue')];
  const problem = dateTimeProblem(data.datetime, given[0], at);
  if (problem) fail({ format: 'error.datetimeFormat', past: 'error.datetimePast', range: 'error.datetimeRange' }[problem]);
  return [parseDateTime(given[0])];
}

// 行コメント。位置は差分を解析し直して確かめ、該当の行はサーバー側で写し取る
function lineComments(data, input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input) || input.length > MAX_COMMENTS) fail('error.list', { name: 'comments', max: MAX_COMMENTS });
  if (!input.length) return [];
  if (data.kind !== 'diff') fail('error.commentPosition');
  const files = parseDiff(data.diff);
  return input.map((comment) => {
    const side = oneOf(comment?.side, 'comments.side', ['old', 'new'], 'new');
    const line = findLine(files, comment?.file, side, comment?.line);
    if (!Number.isInteger(comment?.line) || !line) fail('error.commentPosition');
    return {
      file: comment.file,
      line: comment.line,
      side,
      code: line.text,
      text: text(comment.text, 'comments.text', COMMENT_MAX, { required: true, multiline: true }),
    };
  });
}

const MAX_EMBEDS = 3;

// Figma・Canva のリンク。指定がなければ空。受け付けないリンクは理由をつけて断る
function embedLink(value, field) {
  if (value === undefined || value === null || value === '') return '';
  const found = parseEmbed(value);
  if (!found) fail('error.embedUrl', { name: field });
  return found.url;
}

// 比較の候補と参照は、ファイルか埋め込みのどちらか一方
function embedOf(input, field) {
  const url = embedLink(input?.embed_url, `${field}.embed_url`);
  if (url && (input.upload_id ?? input.attachment_id)) fail('error.embedBoth', { name: field });
  return url ? { embed_url: url } : {};
}

// カードの内容を検証して保存用の形にする
// changed があれば、そこに含まれる項目だけを今の言語の上限で検査する
function cardData(input, current, t, changed) {
  const limit = (field, key) => (changed && !(field in changed) ? MAX_LIMITS : current)[key];
  const limits = current;
  const kind = oneOf(input.kind, 'kind', KINDS, 'yesno');
  const data = {
    asker: text(input.asker, 'asker', limits.shortText, { required: true }),
    source: text(input.source, 'source', limits.shortText),
    tag: text(input.tag, 'tag', limits.shortText),
    title: text(input.title, 'title', limit('title', 'title'), { required: true }),
    question: text(input.question, 'question', limit('question', 'question'), { required: true, multiline: true }),
    supplement: text(input.supplement, 'supplement', limits.supplement, { multiline: true }),
    kind,
    yes_label: text(input.yes_label, 'yes_label', limit('yes_label', 'label'), { required: kind !== 'compare' }) || t('compare.choose'),
    no_label: text(input.no_label, 'no_label', limit('no_label', 'label'), { required: kind !== 'choice' && kind !== 'compare' }) || t('card.reselect'),
    yes_reason: text(input.yes_reason, 'yes_reason', limit('yes_reason', 'yesReason'), { required: kind !== 'compare' }),
    urgency: oneOf(input.urgency, 'urgency', ['urgent', 'normal', 'low'], 'normal'),
    complexity: oneOf(input.complexity, 'complexity', [1, 2, 3], 1),
    risk: oneOf(input.risk, 'risk', ['normal', 'high'], 'normal'),
    blocking: bool(input.blocking, 'blocking'),
    due_at: text(input.due_at, 'due_at', limits.shortText),
    options: [],
    multi: false,
    predicted: [],
    blind: false,
    match_loudness: true,
    criteria: [],
    references: [],
    focus_box: null,
    embeds: [],
    extra_reasons: { approve: [], reject: [], other: [] },
  };
  if (input.embeds !== undefined && input.embeds !== null) {
    if (!Array.isArray(input.embeds) || input.embeds.length > MAX_EMBEDS) fail('error.list', { name: 'embeds', max: MAX_EMBEDS });
    data.embeds = input.embeds.map((item) => {
      const url = embedLink(item?.url, 'embeds.url');
      if (!url) fail('error.embedUrl', { name: 'embeds.url' });
      return { url, label: text(item.label, 'embeds.label', limits.shortText) };
    });
  }
  // 回答を読んでいないことを知らせる先。起動オプションがあるときだけ、MCP が受け付ける
  const thread = text(input.t3_thread, 't3_thread', 300);
  if (thread) {
    // コマンドの引数にするので、オプションに見える値や記号は受けない
    if (!/^[A-Za-z0-9][A-Za-z0-9._:%-]*$/.test(thread)) fail('error.t3Thread');
    data.t3_thread = thread;
  }
  if (data.due_at && Number.isNaN(Date.parse(data.due_at))) fail('error.date');

  if (kind === 'choice') {
    const options = input.options;
    if (!Array.isArray(options) || options.length < 2 || options.length > 6) fail('error.options');
    data.options = options.map((o) => ({
      value: text(o?.value, 'options.value', limits.shortText, { required: true }),
      label: text(o?.label, 'options.label', limits.shortText, { required: true }),
      desc: text(o?.desc, 'options.desc', limit('options', 'yesReason')),
    }));
    const values = data.options.map((o) => o.value);
    if (new Set(values).size !== values.length) fail('error.optionValueDuplicate');
    data.multi = bool(input.multi, 'multi');
    data.predicted = stringList(input.predicted, 'predicted', 6, limits.shortText);
    if (!data.predicted.length) fail('error.predictedRequired');
    if (data.predicted.some((v) => !values.includes(v))) fail('error.predictedUnknown');
    if (!data.multi && data.predicted.length > 1) fail('error.predictedSingle');
  }

  if (kind === 'compare') {
    const options = input.options;
    if (!Array.isArray(options) || options.length < 2 || options.length > 6) fail('error.options');
    data.criteria = stringList(input.criteria, 'criteria', 5, limits.shortText);
    data.options = options.map((o, i) => {
      const metrics = Object.create(null);
      if (o?.metrics !== undefined && o?.metrics !== null) {
        if (typeof o.metrics !== 'object' || Array.isArray(o.metrics)) fail('error.compareMetrics');
        const entries = Object.entries(o.metrics);
        if (entries.length > 0 && !data.criteria.length) fail('error.compareMetrics');
        for (const [key, val] of entries) {
          if (!data.criteria.includes(key)) fail('error.compareMetrics');
          metrics[key] = text(val, 'options.metrics', limits.shortText);
        }
      }
      return {
        value: text(o?.value, 'options.value', limits.shortText, { required: true }),
        label: text(o?.label, 'options.label', limits.shortText, { required: true }),
        desc: text(o?.desc, 'options.desc', limit('options', 'yesReason')),
        detail: text(o?.detail, 'options.detail', limits.supplement, { multiline: true }),
        badge: text(o?.badge, 'options.badge', 4) || String.fromCharCode(65 + i),
        attachment_id: text(o?.upload_id ?? o?.attachment_id, 'options.upload_id', 40),
        meta: text(o?.meta, 'options.meta', limits.shortText),
        metrics,
        ...embedOf(o, 'options'),
      };
    });
    const values = data.options.map((o) => o.value);
    if (new Set(values).size !== values.length) fail('error.optionValueDuplicate');
    data.multi = bool(input.multi, 'multi');
    data.predicted = stringList(input.predicted, 'predicted', 6, limits.shortText);
    if (data.predicted.some((v) => !values.includes(v))) fail('error.predictedUnknown');
    if (!data.multi && data.predicted.length > 1) fail('error.predictedSingle');
    data.blind = bool(input.blind, 'blind');
    // 音の聴き比べで音量をそろえて始めるか。指定がなければそろえる
    data.match_loudness = bool(input.match_loudness ?? true, 'match_loudness');
    if (input.references !== undefined && input.references !== null) {
      if (!Array.isArray(input.references) || input.references.length > 2) fail('error.list', { name: 'references', max: 2 });
      data.references = input.references.map((r) => ({
        label: text(r?.label, 'references.label', limits.shortText, { required: true }),
        attachment_id: text(r?.upload_id ?? r?.attachment_id, 'references.upload_id', 40),
        text: text(r?.text, 'references.text', limits.supplement, { multiline: true }),
        ...embedOf(r, 'references'),
      }));
    }
    if (input.focus_box !== undefined && input.focus_box !== null) {
      const fb = input.focus_box;
      if (typeof fb !== 'object' || Array.isArray(fb)) fail('error.focusBox');
      const { x, y, w, h } = fb;
      const ok = [x, y, w, h].every((n) => typeof n === 'number' && Number.isFinite(n))
        && x >= 0 && x < 1 && y >= 0 && y < 1 && w >= 0.05 && w <= 1 && h >= 0.05 && h <= 1
        && x + w <= 1.001 && y + h <= 1.001;
      if (!ok) fail('error.focusBox');
      data.focus_box = { x, y, w, h, label: text(fb.label, 'focus_box.label', limits.shortText) };
    }
  }

  kindData(kind, input, data, limits, limit);

  if (input.extra_reasons) {
    let total = 0;
    for (const key of ['approve', 'reject', 'other']) {
      data.extra_reasons[key] = stringList(input.extra_reasons[key], `extra_reasons.${key}`, 3, limit('extra_reasons', 'reason'));
      total += data.extra_reasons[key].length;
    }
    if (total > 3) fail('error.extraReasons');
  }
  return data;
}

export function createStore({
  dataDir, undoSeconds = 5, allowHighRiskSwipe = false, allowHighRiskSlack = false, strict = false, lang = 'en', now = () => Date.now(),
  readOnly = false,
}) {
  const projectsDir = path.join(dataDir, 'projects');
  const filesDir = path.join(dataDir, 'files');
  const incomingDir = path.join(dataDir, 'incoming');
  if (!readOnly) {
    for (const dir of [dataDir, projectsDir, filesDir, incomingDir]) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  }

  // 読み取り専用（wait コマンド）では、作成も移行もせず、ファイルを変えずに開く
  function openDatabase(file) {
    const db = new DatabaseSync(file, { readOnly });
    if (readOnly) db.exec('PRAGMA busy_timeout=3000');
    return db;
  }

  function migrateSystem() {
    system.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; ${SYSTEM_SCHEMA}`);
    // 0.1.0 は時刻指定（digest_hours）だったので、間隔指定に置き換える
    if (system.prepare('PRAGMA table_info(projects)').all().some((c) => c.name === 'digest_hours')) {
      system.exec('ALTER TABLE projects DROP COLUMN digest_hours; ALTER TABLE projects ADD COLUMN digest_minutes INTEGER NOT NULL DEFAULT 30');
    }
    // 0.10.0 で、通知の待ち行列に送り先（ntfy か Web Push の購読）を足した
    if (!system.prepare('PRAGMA table_info(outbox)').all().some((c) => c.name === 'channel')) {
      system.exec("ALTER TABLE outbox ADD COLUMN channel TEXT NOT NULL DEFAULT 'ntfy'");
    }
    // AI の手が空いたと知らされて、早めて送る分の目印
    if (!hasColumns(system, 'outbox', ['idle'])) system.exec('ALTER TABLE outbox ADD COLUMN idle INTEGER NOT NULL DEFAULT 0');
    if (!system.prepare('PRAGMA table_info(slack_posts)').all().some((c) => c.name === 'msg_count')) {
      system.exec('ALTER TABLE slack_posts ADD COLUMN msg_count INTEGER NOT NULL DEFAULT 0');
    }
    system.exec('CREATE INDEX IF NOT EXISTS outbox_pending ON outbox(channel, sent_at, due_at); CREATE INDEX IF NOT EXISTS notices_pending ON notices(sent_at, due_at)');
    const columns = system.prepare('PRAGMA table_info(projects)').all().map((c) => c.name);
    for (const [name, type] of Object.entries(PROJECT_COLUMNS)) {
      if (columns.includes(name)) continue;
      // 列の追加と引き継ぎは、途中で止まっても片方だけにならないようにする
      system.exec('BEGIN IMMEDIATE');
      system.exec(`ALTER TABLE projects ADD COLUMN ${name} ${type}`);
      // 並び順は、それまでの表示順（作成順）を引き継ぐ
      if (name === 'position') {
        system.prepare('SELECT slug FROM projects ORDER BY created_at').all()
          .forEach((row, i) => system.prepare('UPDATE projects SET position = ? WHERE slug = ?').run(i + 1, row.slug));
      }
      // 間隔を変えてあったプロジェクトは、その値のまま個別の設定にする
      if (name === 'digest_inherit') {
        system.prepare('UPDATE projects SET digest_inherit = 0 WHERE digest_minutes <> ? OR digest_offset <> 0').run(DEFAULT_DIGEST_MINUTES);
      }
      system.exec('COMMIT');
    }
  }

  const system = openDatabase(path.join(dataDir, 'system.sqlite'));
  if (!readOnly) migrateSystem();
  else if (!Object.entries(REQUIRED_COLUMNS).every(([table, names]) => hasColumns(system, table, names))) {
    system.close();
    fail('error.oldData');
  }
  const projectDbs = new Map();
  // この時刻より前の回答は、読んだかどうかの記録がないので、未読にしない
  const receiptsSince = readOnly ? '' : secret('receipts_since', () => new Date(now()).toISOString());

  function projectDb(slug) {
    let db = projectDbs.get(slug);
    if (!db) {
      db = openDatabase(path.join(projectsDir, `${slug}.sqlite`));
      if (!readOnly) {
        db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; ${PROJECT_SCHEMA}`);
        // 0.12.0 で足した列。回答した人（Slack から答えた場合）を残す
        if (!hasColumns(db, 'responses', ['actor'])) db.exec('ALTER TABLE responses ADD COLUMN actor TEXT');
      } else if (!hasColumns(db, 'responses', ['actor'])) {
        db.close();
        fail('error.oldData');
      }
      // 差分カードの行コメント。読み取り専用では足さない（列がなくても読める）
      if (!readOnly && !hasColumns(db, 'responses', ['comments'])) db.exec('ALTER TABLE responses ADD COLUMN comments TEXT');
      // 回答に添えた画像
      if (!readOnly && !hasColumns(db, 'responses', ['attachments'])) db.exec('ALTER TABLE responses ADD COLUMN attachments TEXT');
      projectDbs.set(slug, db);
    }
    return db;
  }

  // ---- カードの変化を外へ知らせる ----

  const listeners = [];
  const subscribe = (listener) => listeners.push(listener);
  // 知らせる先の失敗で、保存の操作を失敗させない
  const changed = (cardId) => {
    for (const listener of listeners) {
      try {
        listener(cardId);
      } catch (error) {
        console.error(`[swipe-decision-cards] listener failed: ${error.message}`);
      }
    }
  };

  // ---- プロジェクト ----

  // Web で選んでいなければ、起動時の言語
  const savedLanguage = () => system.prepare("SELECT value FROM settings WHERE key = 'language'").get()?.value ?? '';
  const language = () => savedLanguage() || lang;
  const t = (key, params) => translator(language())(key, params);

  // 初期値のままの作成方針と理由の候補は、言語の切り替えに合わせる。編集したものは変えない
  const localized = (stored, pick) =>
    (Object.values(LOCALES).some((locale) => JSON.stringify(pick(locale)) === JSON.stringify(stored))
      ? pick(LOCALES[language()])
      : stored);
  const localizedReasons = (stored) => Object.fromEntries(['approve', 'reject', 'other']
    .map((key) => [key, localized(stored[key], (locale) => locale['defaults.reasons'][key])]));

  // digest は全体の間隔。全体に合わせるプロジェクトには、その値を返す
  const toProject = (row, digest = getSettings()) => row && {
    slug: row.slug,
    name: row.name,
    color: row.color,
    emoji: row.emoji,
    card_guidelines: localized(row.guidelines, (locale) => locale['defaults.guidelines']),
    guidelines_rev: row.guidelines_rev,
    reasons: localizedReasons(JSON.parse(row.reasons)),
    digest_inherit: row.digest_inherit !== 0,
    digest_minutes: row.digest_inherit !== 0 ? digest.digest_minutes : row.digest_minutes,
    digest_offset: row.digest_inherit !== 0 ? digest.digest_offset : row.digest_offset,
    paused: Boolean(row.paused),
    notify_normal: Boolean(row.notify_normal),
    notify_urgent: Boolean(row.notify_urgent),
    wait_command: row.wait_command !== 0,
    // 起動オプションで許可していなければ、保存済みの設定も効かせない
    allow_swipe_high_risk: allowHighRiskSwipe && Boolean(row.allow_swipe_high_risk),
  };

  const listProjects = () => {
    const digest = getSettings();
    return system.prepare('SELECT * FROM projects ORDER BY position, created_at').all().map((row) => toProject(row, digest));
  };

  // position は 1 始まりの表示順
  function moveProject(slug, position) {
    const slugs = listProjects().map((p) => p.slug).filter((s) => s !== slug);
    slugs.splice(position - 1, 0, slug);
    slugs.forEach((s, i) => system.prepare('UPDATE projects SET position = ? WHERE slug = ?').run(i + 1, s));
  }

  // ---- 全体の設定 ----

  function getSettings() {
    const saved = Object.fromEntries(system.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]));
    return {
      quiet_start: saved.quiet_start ?? '',
      quiet_end: saved.quiet_end ?? '',
      language: saved.language ?? '',
      project_order: saved.project_order ?? DEFAULT_PROJECT_ORDER,
      wait_command: saved.wait_command !== '0',
      notify_idle: saved.notify_idle === '1',
      digest_minutes: Number(saved.digest_minutes ?? DEFAULT_DIGEST_MINUTES),
      digest_offset: Number(saved.digest_offset ?? 0),
    };
  }

  function updateSettings(input, { dryRun = false } = {}) {
    const next = getSettings();
    for (const key of ['quiet_start', 'quiet_end']) {
      if (input[key] === undefined) continue;
      if (typeof input[key] !== 'string' || (input[key] !== '' && !TIME_RE.test(input[key]))) {
        fail('error.time', { name: key });
      }
      next[key] = input[key];
    }
    if (Boolean(next.quiet_start) !== Boolean(next.quiet_end)) fail('error.quietBoth');
    if (next.quiet_start && next.quiet_start === next.quiet_end) fail('error.quietSame');
    if (input.language !== undefined) {
      if (input.language !== '' && (typeof input.language !== 'string' || !Object.hasOwn(LANGUAGES, input.language))) {
        fail('error.language', { allowed: Object.keys(LANGUAGES).join(' / ') });
      }
      next.language = input.language;
    }
    if (input.project_order !== undefined) {
      if (!PROJECT_ORDERS.includes(input.project_order)) fail('error.projectOrder', { allowed: PROJECT_ORDERS.join(' / ') });
      next.project_order = input.project_order;
    }
    next.wait_command = bool(input.wait_command, 'wait_command', next.wait_command);
    next.notify_idle = bool(input.notify_idle, 'notify_idle', next.notify_idle);
    if (input.digest_minutes !== undefined) next.digest_minutes = integer(input.digest_minutes, 'digest_minutes', 5, 1440);
    if (input.digest_offset !== undefined) next.digest_offset = integer(input.digest_offset, 'digest_offset', 0, 59);
    if (dryRun) return { current: getSettings(), next };
    const before = language();
    for (const [key, value] of Object.entries(next)) {
      system.prepare('INSERT INTO settings(key, value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
        .run(key, String(typeof value === 'boolean' ? Number(value) : value));
    }
    if (language() !== before) system.prepare('UPDATE projects SET guidelines_rev = guidelines_rev + 1').run();
    return next;
  }

  function getProject(slug) {
    const project = toProject(system.prepare('SELECT * FROM projects WHERE slug = ?').get(String(slug ?? '')));
    if (!project) {
      fail('error.noProject', { slug: String(slug), known: listProjects().map((p) => p.slug).join(', ') }, 404);
    }
    return project;
  }

  function updateProject(input, { dryRun = false } = {}) {
    const slug = String(input.project ?? '');
    if (!SLUG_RE.test(slug)) fail('error.slug');
    const limits = limitsFor(language());
    const settings = getSettings();
    const existing = toProject(system.prepare('SELECT * FROM projects WHERE slug = ?').get(slug), settings);
    const count = system.prepare('SELECT COUNT(*) AS n FROM projects').get().n;
    const base = existing ?? {
      name: slug,
      color: PROJECT_COLORS[count % PROJECT_COLORS.length],
      emoji: PROJECT_EMOJIS[count % PROJECT_EMOJIS.length],
      card_guidelines: t('defaults.guidelines'),
      guidelines_rev: 1,
      reasons: t('defaults.reasons'),
      digest_inherit: true,
      digest_minutes: settings.digest_minutes,
      digest_offset: settings.digest_offset,
      paused: false,
      notify_normal: true,
      notify_urgent: true,
      allow_swipe_high_risk: false,
      wait_command: true,
    };
    const next = { ...base };
    if (input.name !== undefined) next.name = text(input.name, 'name', limits.shortText, { required: true });
    if (input.emoji !== undefined) next.emoji = oneCharacter(input.emoji, 'emoji');
    if (input.color !== undefined) {
      if (typeof input.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(input.color)) fail('error.color');
      next.color = input.color.toLowerCase();
    }
    if (input.card_guidelines !== undefined) {
      next.card_guidelines = text(input.card_guidelines, 'card_guidelines', limits.guidelines, { required: true, multiline: true });
    }
    next.reasons = normalizeReasons(input.reasons, base.reasons);
    if (input.digest_offset !== undefined) next.digest_offset = integer(input.digest_offset, 'digest_offset', 0, 59);
    if (input.digest_minutes === 0) {
      // 0 は全体の設定に合わせる
      Object.assign(next, { digest_inherit: true, digest_minutes: settings.digest_minutes, digest_offset: settings.digest_offset });
    } else if (input.digest_minutes !== undefined || input.digest_offset !== undefined) {
      if (input.digest_minutes !== undefined) next.digest_minutes = integer(input.digest_minutes, 'digest_minutes', 5, 1440);
      next.digest_inherit = false;
    }
    for (const key of ['paused', 'notify_normal', 'notify_urgent', 'wait_command']) {
      if (input[key] !== undefined) next[key] = bool(input[key], key, base[key]);
    }
    const position = input.position === undefined ? null : integer(input.position, 'position', 1, 1000);
    if (input.allow_swipe_high_risk !== undefined) {
      next.allow_swipe_high_risk = bool(input.allow_swipe_high_risk, 'allow_swipe_high_risk');
      if (next.allow_swipe_high_risk && !allowHighRiskSwipe) {
        fail(strict ? 'error.riskStrict' : 'error.riskDisabled', {}, 403);
      }
    }
    // 変更前と、検証を済ませた変更後だけを返す（承認待ちにする項目を決めるため）
    if (dryRun) return { existing, next };
    // 作り方に関わる項目が変わったら版を上げる
    if (existing && (next.card_guidelines !== existing.card_guidelines || JSON.stringify(next.reasons) !== JSON.stringify(existing.reasons))) {
      next.guidelines_rev = existing.guidelines_rev + 1;
    }

    const at = nowIso();
    system.prepare(`INSERT INTO projects(slug, name, color, emoji, guidelines, guidelines_rev, reasons, digest_minutes, allow_swipe_high_risk, created_at, updated_at, position)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,(SELECT COALESCE(MAX(position), 0) + 1 FROM projects))
      ON CONFLICT(slug) DO UPDATE SET name=excluded.name, color=excluded.color, emoji=excluded.emoji,
      guidelines=excluded.guidelines, guidelines_rev=excluded.guidelines_rev, reasons=excluded.reasons,
      digest_minutes=excluded.digest_minutes, updated_at=excluded.updated_at`)
      .run(slug, next.name, next.color, next.emoji, next.card_guidelines, next.guidelines_rev,
        JSON.stringify(next.reasons), next.digest_minutes, next.allow_swipe_high_risk ? 1 : 0, at, at);
    system.prepare('UPDATE projects SET digest_inherit = ?, digest_offset = ?, paused = ?, notify_normal = ?, notify_urgent = ?, wait_command = ? WHERE slug = ?')
      .run(Number(next.digest_inherit), next.digest_offset, Number(next.paused), Number(next.notify_normal), Number(next.notify_urgent), Number(next.wait_command), slug);
    // 起動オプションなしでは常に false として扱うので、指定があるときだけ書き換える（保存済みの値を消さない）
    if (input.allow_swipe_high_risk !== undefined) {
      system.prepare('UPDATE projects SET allow_swipe_high_risk = ? WHERE slug = ?').run(Number(next.allow_swipe_high_risk), slug);
    }
    if (position !== null) moveProject(slug, position);
    // 知らない項目は残さない。値は確認と整形を済ませたもの
    const changes = Object.fromEntries(HISTORY_FIELDS.filter((key) => input[key] !== undefined)
      .map((key) => [key, key === 'position' ? position : key === 'digest_minutes' && next.digest_inherit ? 0 : next[key]]));
    system.prepare('INSERT INTO project_history(slug, changes, at) VALUES(?,?,?)').run(slug, JSON.stringify(changes), at);
    return getProject(slug);
  }

  // ---- 添付 ----

  function createUpload({ project, filename, content_type }) {
    getProject(project);
    const name = text(filename, 'filename', 120, { required: true }).replace(/[/\\\0\r\n"]/g, '_');
    const mime = MIME_BY_EXT[path.extname(name).toLowerCase()] ?? 'application/octet-stream';
    if (content_type !== undefined && typeof content_type !== 'string') fail('error.string', { name: 'content_type' });
    const pending = system.prepare('SELECT COUNT(*) AS n FROM uploads WHERE project = ? AND expires_at >= ?').get(project, now()).n;
    if (pending >= MAX_PENDING_UPLOADS) fail('error.tooManyUploads', {}, 429);
    const upload = { id: `up_${randomId()}`, token: randomId(24), mime, kind: kindOf(mime) };
    system.prepare('INSERT INTO uploads VALUES(?,?,?,?,?,?,NULL,?)')
      .run(upload.id, upload.token, project, name, upload.mime, upload.kind, now() + 10 * 60_000);
    return { upload_id: upload.id, token: upload.token, kind: upload.kind, max_bytes: UPLOAD_LIMITS[upload.kind] };
  }

  const incomingPath = (id) => path.join(incomingDir, id);

  // 使い捨てトークンを受け付けた時点で無効にする
  function claimUpload(token) {
    const row = system.prepare('SELECT * FROM uploads WHERE token = ?').get(String(token));
    if (!row || row.expires_at < now()) fail('error.uploadUrl', {}, 404);
    system.prepare('UPDATE uploads SET token = NULL WHERE id = ?').run(row.id);
    return { id: row.id, maxBytes: UPLOAD_LIMITS[row.kind], filePath: incomingPath(row.id) };
  }

  function finishUpload(id, size) {
    system.prepare('UPDATE uploads SET size = ?, expires_at = ? WHERE id = ?').run(size, now() + 24 * 3600_000, id);
  }

  // 人が回答に添える画像。uploads の project を「プロジェクト/カード」にして、そのカードの回答だけで使えるようにする
  // （AI の create_card は project が一致しないので使えず、AI の送信待ちの上限にも数えない）
  // owner は Slack ログインの人。ほかの人の送信で、自分の画像が押し出されないように分ける
  const answerScope = (slug, cardId, owner) => `${slug}/${cardId}${owner ? `/${owner}` : ''}`;

  function addAnswerImage(cardId, buffer, owner) {
    const { slug, row } = locate(cardId);
    if (row.closed) fail('error.cardClosed', {}, 409);
    if (!buffer.length || buffer.length > ANSWER_IMAGE_MAX_BYTES) fail('error.tooLarge', {}, 413);
    const type = imageType(buffer);
    if (!type) fail('error.notImage', {}, 415);
    const scope = answerScope(slug, cardId, owner);
    // 画面で外した画像はここに残るので、上限を超える分は古いものから消す
    const pending = system.prepare('SELECT id FROM uploads WHERE project = ? ORDER BY rowid').all(scope);
    for (const old of pending.slice(0, Math.max(0, pending.length - MAX_PENDING_ANSWER_IMAGES + 1))) {
      fs.rmSync(incomingPath(old.id), { force: true });
      system.prepare('DELETE FROM uploads WHERE id = ?').run(old.id);
    }
    const id = `up_${randomId()}`;
    const name = `image.${type.ext}`;
    try {
      fs.writeFileSync(incomingPath(id), buffer, { mode: 0o600, flag: 'wx' });
      system.prepare('INSERT INTO uploads VALUES(?,NULL,?,?,?,?,?,?)')
        .run(id, scope, name, type.mime, 'image', buffer.length, now() + 24 * 3600_000);
    } catch (error) {
      // 行がないファイルは掃除されないので、ここで消す
      fs.rmSync(incomingPath(id), { force: true });
      throw error;
    }
    return { id, name, mime: type.mime, size: buffer.length };
  }

  // このカードの回答に添えられた画像（取り消した回答のものも、付け直しに使える）
  const answeredImages = (db, cardId) => new Map(db.prepare('SELECT attachments FROM responses WHERE card_id = ? AND attachments IS NOT NULL')
    .all(cardId).flatMap((r) => JSON.parse(r.attachments)).map((a) => [a.id, a]));

  // 全部を確かめてから移すための計画。kept は前の回答の画像、added は今回送った画像
  function checkAnswerImages(slug, db, cardId, input, owner) {
    if (input === undefined || input === null) return { list: [], added: [] };
    if (!Array.isArray(input) || input.length > ANSWER_IMAGE_MAX || new Set(input).size !== input.length) {
      fail('error.answerImages', { max: ANSWER_IMAGE_MAX });
    }
    const kept = answeredImages(db, cardId);
    const added = [];
    const list = input.map((id) => {
      if (kept.has(id)) return kept.get(id);
      const row = system.prepare('SELECT * FROM uploads WHERE id = ?').get(String(id));
      if (!row || row.project !== answerScope(slug, cardId, owner) || row.expires_at < now() || !fs.existsSync(incomingPath(row.id))) {
        fail('error.imageExpired');
      }
      added.push(row.id);
      return { id: row.id, name: row.filename, mime: row.mime, size: row.size };
    });
    return { list, added };
  }

  function collectAttachments(slug, cardId, inputAttachments, data) {
    if (inputAttachments !== undefined && inputAttachments !== null && !Array.isArray(inputAttachments)) {
      fail('error.attachments');
    }
    const list = inputAttachments ? [...inputAttachments] : [];
    if (data.kind !== 'compare') return list.length ? list : undefined;
    const existing = new Set(projectDb(slug).prepare('SELECT id FROM attachments WHERE card_id = ?').all(cardId).map((r) => r.id));
    const seen = new Set(list.map((item) => String(item?.upload_id ?? '')));
    const refs = [
      ...(data.options ?? []).map((o) => ({ id: o.attachment_id, label: o.label })),
      ...(data.references ?? []).map((r) => ({ id: r.attachment_id, label: r.label })),
    ];
    for (const ref of refs) {
      if (!ref.id || existing.has(ref.id) || seen.has(ref.id)) continue;
      seen.add(ref.id);
      list.push({ upload_id: ref.id, caption: ref.label ?? '' });
    }
    return list.length ? list : undefined;
  }

  // 添付は、先に確認してから移動する。claimed は、まとめて作るときに、同じ upload_id を2枚で使わせないためのもの
  function checkAttach(slug, cardId, list, max = 10, claimed = new Set()) {
    if (list === undefined || list === null) return null;
    if (!Array.isArray(list) || list.length > max) fail('error.attachments');
    const ids = list.map((item) => String(item?.upload_id ?? ''));
    if (new Set(ids).size !== ids.length || ids.some((id) => claimed.has(id))) fail('error.attachmentDuplicate');
    const start = projectDb(slug).prepare('SELECT COUNT(*) AS n FROM attachments WHERE card_id = ?').get(cardId).n;
    if (start + list.length > max) fail('error.attachments');
    const rows = list.map((item, i) => {
      const row = system.prepare('SELECT * FROM uploads WHERE id = ?').get(ids[i]);
      if (!row || row.project !== slug || row.size === null || !fs.existsSync(incomingPath(row.id))) {
        fail('error.attachmentMissing', { id: ids[i] });
      }
      return { row, caption: text(item.caption, 'caption', MAX_LIMITS.shortText) };
    });
    for (const id of ids) claimed.add(id);
    return { slug, cardId, start, rows };
  }

  // moved があれば、移したファイルを記録して、uploads の行は呼び出し元が消す（失敗したら戻せるように）
  function moveAttachments(plan, moved) {
    if (!plan) return;
    const { slug, cardId, start, rows } = plan;
    const dir = path.join(filesDir, slug, cardId);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const db = projectDb(slug);
    rows.forEach(({ row, caption }, i) => {
      const to = path.join(dir, row.id);
      fs.renameSync(incomingPath(row.id), to);
      moved?.push({ id: row.id, to });
      db.prepare('INSERT INTO attachments VALUES(?,?,?,?,?,?,?,?)')
        .run(row.id, cardId, row.filename, row.mime, row.kind, row.size, caption, start + i);
      if (!moved) system.prepare('DELETE FROM uploads WHERE id = ?').run(row.id);
    });
  }

  function attachmentFile(slug, id) {
    getProject(slug);
    const db = projectDb(slug);
    let row = db.prepare('SELECT * FROM attachments WHERE id = ?').get(String(id));
    if (!row) {
      for (const response of db.prepare('SELECT card_id, attachments FROM responses WHERE instr(attachments, ?) > 0').all(String(id))) {
        const image = JSON.parse(response.attachments).find((a) => a.id === id);
        if (image) row = { ...image, kind: 'image', card_id: response.card_id };
      }
    }
    if (!row) fail('error.attachmentNotFound', {}, 404);
    return { ...row, filePath: path.join(filesDir, slug, row.card_id, row.id) };
  }

  // ---- カード ----

  function locate(cardId) {
    const entry = system.prepare('SELECT project FROM card_index WHERE card_id = ?').get(String(cardId ?? ''));
    if (!entry) fail('error.noCard', { id: String(cardId) }, 404);
    const db = projectDb(entry.project);
    const row = db.prepare('SELECT * FROM cards WHERE id = ?').get(cardId);
    return { slug: entry.project, db, row };
  }

  // viewer が 'agent' のときは、取り消し可能な時間内の回答を見せない
  function view(slug, row, viewer) {
    const db = projectDb(slug);
    const data = JSON.parse(row.data);
    const rows = db.prepare('SELECT * FROM responses WHERE card_id = ? AND undone_at IS NULL ORDER BY id').all(row.id);
    const visible = (r) => viewer === 'human' || r.effective_at <= now();
    const responses = rows.filter(visible)
      .map((r) => ({
        id: r.id,
        rev: r.card_rev,
        decision: r.decision,
        reasons: JSON.parse(r.reasons),
        note: r.note,
        selected: JSON.parse(r.selected),
        comments: r.comments ? JSON.parse(r.comments) : undefined,
        attachments: r.attachments ? JSON.parse(r.attachments) : undefined,
        via: r.via,
        by: r.actor ? JSON.parse(r.actor) : undefined,
        created_at: r.created_at,
      }));
    const current = responses.filter((r) => r.rev === row.rev).at(-1);
    const answered = current && (current.decision === 'other'
      ? (current.reasons.some((r) => HOLD_REASONS.includes(r)) ? 'hold' : 'returned')
      : 'answered');
    const status = row.closed ? 'closed' : answered ?? 'open';
    const verdict = current && {
      approved: current.decision === 'approve',
      decision: current.decision,
      has_conditions: current.decision === 'approve'
        && (current.reasons.length > 0 || current.note !== '' || Boolean(current.comments) || Boolean(current.attachments)),
      reasons: current.reasons,
      note: current.note,
      selected: current.selected,
      comments: current.comments,
      attachments: current.attachments,
      answered_rev: current.rev,
      answered_at: current.created_at,
      via: current.via,
      by: current.by,
      response_id: current.id,
      revised: responses.filter((r) => r.rev === row.rev).length > 1,
    };
    // 答え直しの取り消し可能な時間内は、前の回答のまま実行させない。新しい回答の中身は見せない
    if (verdict && rows.some((r) => r.card_rev === row.rev && !visible(r))) verdict.changing = true;
    if (verdict && data.kind === 'compare' && verdict.selected.length) {
      const chosen = verdict.selected.map((v) => data.options.find((o) => o.value === v));
      verdict.selected_labels = verdict.selected.map((v, i) => chosen[i]?.label ?? v);
      if (chosen.some((o) => o?.meta)) {
        verdict.selected_meta = chosen.map((o) => o?.meta ?? '');
      }
    }
    if (verdict?.approved && VALUE_KINDS.includes(data.kind)) {
      // 予想と違う値で承認された。エージェントは予想ではなく、この値に従う
      verdict.modified = JSON.stringify(verdict.selected) !== JSON.stringify(data.predicted);
      if (data.kind === 'number') {
        verdict.value = Number(verdict.selected[0]);
        verdict.unit = data.number.unit;
      }
      if (data.kind === 'datetime') verdict.value = verdict.selected[0];
      if (data.kind === 'rank') {
        verdict.selected_labels = verdict.selected.map((v) => data.options.find((o) => o.value === v)?.label ?? v);
      }
    }
    const normalizedOptions = data.kind === 'compare'
      ? data.options.map((o) => ({ ...o, detail: normalizeNewlines(o.detail ?? '') }))
      : data.options;
    const normalizedReferences = data.kind === 'compare'
      ? (data.references ?? []).map((r) => ({ ...r, text: normalizeNewlines(r.text ?? '') }))
      : undefined;
    const receipt = receiptOf(row, status, current, rows);
    return {
      id: row.id,
      project: slug,
      rev: row.rev,
      status,
      ...(receipt ? { receipt } : {}),
      closed_reason: row.closed ?? undefined,
      // 保留や差し戻しのまま終わったカードの、元の状態。画面から戻せるのは、人が終わらせたものだけ
      ...(viewer === 'human' && row.closed && UNDECIDED.includes(answered)
        ? { closed_from: answered, can_reopen: finishedByUser(row.id, current.id) } : {}),
      ...data,
      options: normalizedOptions,
      ...(normalizedReferences ? { references: normalizedReferences } : {}),
      question: normalizeNewlines(data.question),
      supplement: normalizeNewlines(data.supplement),
      created_at: row.created_at,
      updated_at: row.updated_at,
      verdict: verdict ?? null,
      history: responses,
      messages: db.prepare('SELECT author, text, created_at FROM messages WHERE card_id = ? ORDER BY id').all(row.id)
        .map((m) => ({ ...m, text: normalizeNewlines(m.text) })),
      attachments: db.prepare('SELECT id, name, mime, kind, size, caption FROM attachments WHERE card_id = ? ORDER BY position').all(row.id),
    };
  }

  // 人が画面から終わらせたカードか。AI や gate が閉じたカードは、理由があって閉じているので戻させない
  const finishedByUser = (cardId, responseId) => !readOnly
    && Boolean(system.prepare('SELECT 1 FROM finished WHERE card_id = ? AND response_id = ?').get(cardId, responseId));

  // 回答を AI が読んだかどうか。待ち受け用の読み取り専用では使わない
  function receiptOf(row, status, current, rows) {
    if (readOnly || !current || !['answered', 'hold', 'returned'].includes(status)) return null;
    const saved = system.prepare('SELECT read_at, nudged_at FROM receipts WHERE card_id = ? AND response_id = ?').get(row.id, current.id);
    const unread = !saved?.read_at && current.created_at >= receiptsSince;
    const settles = rows.find((r) => r.id === current.id).effective_at;
    // 差し戻しや内容の更新の前に読んだ回答は、「変更前の回答」に数えない
    const readBefore = unread && rows.some((r) => r.card_rev === row.rev && r.id < current.id
      && system.prepare('SELECT 1 FROM receipts WHERE card_id = ? AND response_id = ? AND read_at IS NOT NULL').get(row.id, r.id));
    return {
      unread,
      ...(saved?.read_at ? { read_at: saved.read_at } : {}),
      ...(saved?.nudged_at ? { nudged_at: saved.nudged_at } : {}),
      // 取り消せる時間内は、AI にはまだ見えない
      ...(unread && settles > now() ? { ready_at: settles } : {}),
      ...(readBefore ? { read_previous: true } : {}),
    };
  }

  function markRead(cardId, responseId) {
    system.prepare(`INSERT INTO receipts(card_id, response_id, read_at) VALUES(?,?,?)
      ON CONFLICT(card_id, response_id) DO UPDATE SET read_at = COALESCE(read_at, excluded.read_at)`)
      .run(cardId, responseId, new Date(now()).toISOString());
  }

  // 知らせる権利を1回分だけ取る。cooldown の間は null。送れなかったら release で戻す
  function reserveNudge(cardId, responseId, cooldown) {
    const at = now();
    const before = system.prepare('SELECT read_at, nudged_at FROM receipts WHERE card_id = ? AND response_id = ?').get(cardId, responseId);
    if (before?.read_at || before?.nudged_at && at - before.nudged_at < cooldown) return null;
    system.prepare(`INSERT INTO receipts(card_id, response_id, nudged_at) VALUES(?,?,?)
      ON CONFLICT(card_id, response_id) DO UPDATE SET nudged_at = excluded.nudged_at`).run(cardId, responseId, at);
    return {
      release: () => system.prepare('UPDATE receipts SET nudged_at = ? WHERE card_id = ? AND response_id = ? AND nudged_at = ?')
        .run(before?.nudged_at ?? null, cardId, responseId, at),
    };
  }

  function getCard(cardId, viewer = 'agent') {
    const { slug, row } = locate(cardId);
    return view(slug, row, viewer);
  }

  function listCards({ project, asker, status } = {}, viewer = 'agent') {
    const read = (slug) => projectDb(slug).prepare('SELECT * FROM cards').all().map((row) => view(slug, row, viewer));
    // 全体の一覧では、読めないプロジェクトを飛ばして、ほかを使えるようにする
    const readable = (slug) => {
      try {
        return read(slug);
      } catch (error) {
        console.error(`[swipe-decision-cards] cannot read the project database "${slug}": ${error.message}`);
        return [];
      }
    };
    return (project ? read(getProject(project).slug) : listProjects().flatMap((p) => readable(p.slug)))
      .filter((c) => (!asker || c.asker === asker) && (!status || c.status === status));
  }

  // プロジェクトと system の DB を、それぞれトランザクションにする。確定はプロジェクトが先で、
  // 間で止まって索引がないカードが残ったら、起動時に repairCardIndex が索引を補う
  function writePlans(plans) {
    const at = nowIso();
    const moved = [];
    const dbs = [...new Set(plans.map(({ slug }) => projectDb(slug))), system];
    const open = [];
    const committed = [];
    try {
      for (const db of dbs) {
        db.exec('BEGIN IMMEDIATE');
        open.push(db);
      }
      for (const { id, slug, data, attachments } of plans) {
        projectDb(slug).prepare('INSERT INTO cards VALUES(?,1,NULL,?,?,?)').run(id, JSON.stringify(data), at, at);
        system.prepare('INSERT INTO card_index VALUES(?,?)').run(id, slug);
        moveAttachments(attachments, moved);
      }
      for (const file of moved) system.prepare('DELETE FROM uploads WHERE id = ?').run(file.id);
      while (open.length) {
        open[0].exec('COMMIT');
        committed.push(open.shift());
      }
    } catch (error) {
      // 戻せるものは1件ずつ戻し、途中の失敗で残りをやめない
      const attempt = (undoStep) => {
        try {
          undoStep();
        } catch (failure) {
          console.error(`[swipe-decision-cards] rollback failed: ${failure.message}`);
        }
      };
      for (const db of open) attempt(() => db.isTransaction && db.exec('ROLLBACK'));
      for (const file of moved) attempt(() => fs.renameSync(file.to, incomingPath(file.id)));
      // system の確定だけが失敗したら、確定したカードを消す
      for (const { id, slug } of plans) {
        if (!committed.includes(projectDb(slug))) continue;
        attempt(() => projectDb(slug).prepare('DELETE FROM attachments WHERE card_id = ?').run(id));
        attempt(() => projectDb(slug).prepare('DELETE FROM cards WHERE id = ?').run(id));
      }
      throw error;
    }
  }

  // 索引（card_index）にないカードに、索引を補う。カードは消さない
  function repairCardIndex() {
    const indexed = new Set(system.prepare('SELECT card_id FROM card_index').all().map((r) => r.card_id));
    const insert = system.prepare('INSERT OR IGNORE INTO card_index VALUES(?,?)');
    for (const { slug } of system.prepare('SELECT slug FROM projects').all()) {
      if (!fs.existsSync(path.join(projectsDir, `${slug}.sqlite`))) continue;
      // 1つのプロジェクトの DB が壊れていても、ほかは使えるように起動を続ける
      try {
        for (const { id } of projectDb(slug).prepare('SELECT id FROM cards').all()) {
          if (!indexed.has(id)) insert.run(id, slug);
        }
      } catch (error) {
        console.error(`[swipe-decision-cards] cannot read the project database "${slug}": ${error.message}`);
      }
    }
  }

  // 全部の内容と添付を確かめてから書く。1枚でも不正なら、何も作らない
  function writeCards(inputs, { numbered = false } = {}) {
    const claimed = new Set();
    const plans = inputs.map((input, i) => {
      const project = getProject(input.project);
      if (input.guidelines_rev !== project.guidelines_rev) {
        fail('error.guidelinesRev', { rev: project.guidelines_rev, guidelines: project.card_guidelines }, 409);
      }
      try {
        const data = cardData(input, limitsFor(language()), t);
        const id = `c_${randomId(6)}`;
        const list = collectAttachments(project.slug, id, input.attachments, data);
        const attachments = checkAttach(project.slug, id, list, data.kind === 'compare' ? 12 : 10, claimed);
        return { id, slug: project.slug, data, attachments };
      } catch (error) {
        if (numbered) error.cardAt = i + 1;
        throw error;
      }
    });
    writePlans(plans);
    for (const { id } of plans) changed(id);
    return plans.map(({ id }) => getCard(id));
  }

  const createCard = (input) => writeCards([input])[0];
  const createCards = (inputs) => writeCards(inputs, { numbered: true });

  // 内容を変えると rev が上がり、それまでの回答は現在の回答ではなくなる
  function updateCard({ card_id, patch, close_reason, attachments }) {
    const { slug, db, row } = locate(card_id);
    if (close_reason !== undefined) {
      const reason = text(close_reason, 'close_reason', limitsFor(language()).yesReason, { required: true });
      system.prepare('DELETE FROM finished WHERE card_id = ?').run(card_id);
      db.prepare('UPDATE cards SET closed = ?, updated_at = ? WHERE id = ?').run(reason, nowIso(), card_id);
      changed(card_id);
      return getCard(card_id);
    }
    if (!patch && !attachments) fail('error.nothingToUpdate');
    // 直していない項目は、前の言語で書いたままでも通す
    const before = JSON.parse(row.data);
    const data = cardData({ ...before, ...(patch ?? {}) }, limitsFor(language()), t, patch ?? {});
    // 重要カードを通常に下げると、承認の確認を飛ばせてしまう
    if (before.risk === 'high' && data.risk !== 'high') fail('error.riskLower', {}, 403);
    const list = collectAttachments(slug, card_id, attachments, data);
    moveAttachments(checkAttach(slug, card_id, list, data.kind === 'compare' ? 12 : 10));
    db.prepare('UPDATE cards SET data = ?, rev = rev + 1, closed = NULL, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(data), nowIso(), card_id);
    changed(card_id);
    return getCard(card_id);
  }

  function replyCard({ card_id, text: body, reopen: reopenInput }) {
    const reopen = bool(reopenInput, 'reopen', true);
    const { db } = locate(card_id);
    const message = text(body, 'text', MAX_LIMITS.note, { required: true, multiline: true });
    db.prepare('INSERT INTO messages(card_id, author, text, created_at) VALUES(?,?,?,?)')
      .run(card_id, 'agent', message, nowIso());
    if (reopen) {
      db.prepare('UPDATE cards SET rev = rev + 1, closed = NULL, updated_at = ? WHERE id = ?').run(nowIso(), card_id);
    }
    changed(card_id);
    return getCard(card_id);
  }

  // since より後、until までに確定した回答があるカード。effective_at はその範囲でカードの一番新しいもので、その古い順
  function answeredSince(slug, since, until) {
    const project = getProject(slug).slug;
    // 読み取り専用では、カードがまだないプロジェクトのファイルは作れない
    if (readOnly && !fs.existsSync(path.join(projectsDir, `${project}.sqlite`))) return [];
    const db = projectDb(project);
    // +card_id は、card_id の索引で全件を読まずに、effective_at の索引を使わせるため
    return db.prepare(`SELECT card_id, MAX(effective_at) AS effective_at FROM responses
      WHERE undone_at IS NULL AND effective_at > ? AND effective_at <= ? GROUP BY +card_id ORDER BY 2`)
      .all(since, until)
      .map((row) => ({
        card: view(project, db.prepare('SELECT * FROM cards WHERE id = ?').get(row.card_id), 'agent'),
        effective_at: row.effective_at,
      }));
  }

  // ---- 人間の回答（Web・Slack・Minatto からだけ呼ぶ。MCP には出さない） ----

  // expected は、答える人が見ていた回答の id（未回答なら null）。違えば、先に別の回答があったので断る。
  function answer(cardId, input, via = 'web', { actor, expected } = {}) {
    const chat = via === 'slack' || via === 'minatto';
    const { slug, db, row } = locate(cardId);
    if (row.closed) fail('error.cardClosed', {}, 409);
    if (input.rev !== row.rev) fail('error.cardUpdated', {}, 409);
    if (expected !== undefined) {
      const latest = db.prepare('SELECT id FROM responses WHERE card_id = ? AND card_rev = ? AND undone_at IS NULL ORDER BY id DESC')
        .get(cardId, row.rev);
      if ((latest?.id ?? null) !== expected) fail('error.answeredByOther', {}, 409);
    }
    const project = getProject(slug);
    const data = JSON.parse(row.data);
    const decision = oneOf(input.decision, 'decision', ['approve', 'reject', 'other'], undefined);
    if (!decision) fail('error.decision');
    const method = oneOf(input.method, 'method', ['swipe', 'button', 'sheet'], 'button');
    const reasons = stringList(input.reasons, 'reasons', 8, MAX_LIMITS.reason);
    const allowed = [...project.reasons[decision], ...data.extra_reasons[decision]];
    // 初期値の理由は、切り替え前の言語で開いていた画面からも選べるようにする
    if (JSON.stringify(project.reasons[decision]) === JSON.stringify(t('defaults.reasons')[decision])) {
      allowed.push(...Object.values(LOCALES).flatMap((locale) => locale['defaults.reasons'][decision]));
    }
    if (reasons.some((r) => !allowed.includes(r))) fail('error.reasonUnknown');
    const note = text(input.note, 'note', MAX_LIMITS.note);
    const comments = lineComments(data, input.comments);
    // 画像は回答画面からだけ
    const images = checkAnswerImages(slug, db, cardId, via === 'web' ? input.attachments : undefined, actor?.id);
    if (decision === 'other' && !reasons.length && !note && !comments.length && !images.list.length) fail('error.otherNeedsReason');
    let selected = [];
    if (decision === 'approve' && via === 'web') {
      // 更新前から開いている画面は、中身や値を出さないまま承認できてしまう
      if ((data.kind === 'command' || data.kind === 'diff') && input.shown !== data.kind
        && !(needsDetail(data) && method !== 'sheet')) fail('error.reload', {}, 409);
      if (VALUE_KINDS.includes(data.kind) && input.selected === undefined) fail('error.reload', {}, 409);
    }
    if (decision === 'approve') {
      // 中身を見ないと判断できないカードは、回答画面の詳細シートだけで承認する（通知と Slack は不可）
      const onSheet = via === 'web' && method === 'sheet';
      if (data.kind === 'diff' && !onSheet) fail('error.diffNeedsSheet', {}, 403);
      if (data.kind === 'command') {
        if (commandWarnings(data).length && !onSheet) fail('error.dangerNeedsSheet', {}, 403);
        // 重要なコマンドは、スワイプや Slack を許可する設定があっても、詳細シートだけで承認する
        if (data.risk === 'high' && !onSheet) fail(chat ? 'error.commandSlack' : 'error.highRisk', {}, 403);
        if (chat && !slackApprovable(data)) fail('error.commandSlack', {}, 403);
      }
      if (VALUE_KINDS.includes(data.kind)) selected = answeredValue(data, input.selected, now());
    }
    // 中身を判断できないカードは、否認や差し戻しも Slack や Minatto では受けない
    if (chat && !slackApprovable(data)) fail('slack.webOnlyContent', {}, 403);
    if (data.kind === 'choice' && decision === 'approve') {
      selected = input.selected === undefined ? data.predicted : stringList(input.selected, 'selected', 6, MAX_LIMITS.shortText);
      const values = data.options.map((o) => o.value);
      if (!selected.length || selected.some((v) => !values.includes(v))) fail('notice.choose');
      if (!data.multi && selected.length > 1) fail('error.chooseOne');
    }
    if (data.kind === 'compare' && decision === 'approve') {
      if (method !== 'sheet') fail('error.compareNeedsSheet', {}, 403);
      if (input.selected === undefined) fail('notice.choose');
      selected = stringList(input.selected, 'selected', 6, MAX_LIMITS.shortText);
      const values = data.options.map((o) => o.value);
      if (!selected.length || selected.some((v) => !values.includes(v))) fail('notice.choose');
      if (!data.multi && selected.length > 1) fail('error.chooseOne');
    }
    if (data.risk === 'high' && decision === 'approve') {
      // Slack と Minatto では、承認のたびのパスキーの確認ができないので、strict では承認できない。Slack の直接のボタンでの承認は起動オプションが必要
      if (via === 'slack') {
        if (strict || (!allowHighRiskSlack && method !== 'sheet')) fail('error.highRiskSlack', {}, 403);
      } else if (via === 'minatto') {
        if (strict) fail('slack.webOnly', {}, 403);
      } else if (method !== 'sheet' && !project.allow_swipe_high_risk) {
        fail('error.highRisk', {}, 403);
      }
    }
    const at = now();
    // Slack には取り消しの秒読みがなく、Minatto は秒読みが終わってから届くので、回答はその場で確定する
    const effectiveAt = chat ? at : at + undoSeconds * 1000;
    const dir = path.join(filesDir, slug, cardId);
    const moved = [];
    let result;
    try {
      for (const id of images.added) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.renameSync(incomingPath(id), path.join(dir, id));
        moved.push(id);
      }
      result = db.prepare(`INSERT INTO responses(card_id, card_rev, decision, reasons, note, selected, via, created_at, effective_at, actor, comments, attachments)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(cardId, row.rev, decision, JSON.stringify(reasons), note, JSON.stringify(selected), via,
          new Date(at).toISOString(), effectiveAt, actor ? JSON.stringify(actor) : null,
          comments.length ? JSON.stringify(comments) : null, images.list.length ? JSON.stringify(images.list) : null);
    } catch (error) {
      for (const id of moved) fs.renameSync(path.join(dir, id), incomingPath(id));
      throw error;
    }
    for (const id of moved) system.prepare('DELETE FROM uploads WHERE id = ?').run(id);
    changed(cardId);
    return { response_id: Number(result.lastInsertRowid), undo_seconds: chat ? 0 : undoSeconds, card: getCard(cardId, 'human') };
  }

  function undo(cardId, responseId) {
    const { db } = locate(cardId);
    const response = db.prepare('SELECT * FROM responses WHERE id = ? AND card_id = ?').get(Number(responseId), cardId);
    if (!response || response.undone_at) fail('error.nothingToUndo', {}, 404);
    if (response.effective_at <= now()) fail('error.undoExpired', {}, 409);
    db.prepare('UPDATE responses SET undone_at = ? WHERE id = ?').run(nowIso(), response.id);
    changed(cardId);
    return { card: getCard(cardId, 'human') };
  }

  // 取り消し可能な時間を今で終えて、回答を確定する。responseId は、今の版の一番新しい回答だけ受け付ける
  // （権限を確かめた後に取り消しや答え直し、クローズがあったら、何もしない）。
  // 同じ版の、答え直す前の回答も一緒に確定する（残すと、いつまでも「答え直し中」に見える）
  function settle(cardId, responseId) {
    const { db, row } = locate(cardId);
    const latest = db.prepare('SELECT id FROM responses WHERE card_id = ? AND card_rev = ? AND undone_at IS NULL ORDER BY id DESC')
      .get(cardId, row.rev);
    if (row.closed || latest?.id !== Number(responseId)) return;
    const at = now();
    const result = db.prepare('UPDATE responses SET effective_at = ? WHERE card_id = ? AND card_rev = ? AND undone_at IS NULL AND effective_at > ?')
      .run(at, cardId, row.rev, at);
    if (result.changes) changed(cardId);
  }

  // 画面で見ていた回答（expected）が、今の版の一番新しい回答のままかを確かめる
  function expectLatest(db, row, expected) {
    const latest = db.prepare('SELECT id FROM responses WHERE card_id = ? AND card_rev = ? AND undone_at IS NULL ORDER BY id DESC')
      .get(row.id, row.rev);
    if (!latest || latest.id !== expected) fail('error.answeredByOther', {}, 409);
  }

  // 保留・差し戻しのカードを、人が終わらせる。回答は変えないので、承認にも否認にもならない
  function finish(cardId, expected, { actor } = {}) {
    const { db, row } = locate(cardId);
    if (row.closed) fail('error.cardClosed', {}, 409);
    expectLatest(db, row, expected);
    if (!UNDECIDED.includes(getCard(cardId, 'human').status)) fail('error.finishUndecided', {}, 409);
    // 取り消せる時間内でも、先に回答を確定する（閉じた後に回答だけが取り消されないように）
    settle(cardId, expected);
    system.prepare('INSERT OR REPLACE INTO finished VALUES(?,?)').run(cardId, expected);
    db.prepare('UPDATE cards SET closed = ?, updated_at = ? WHERE id = ?')
      .run(actor?.name ? t('closed.byName', { name: actor.name }) : t('closed.byUser'), nowIso(), cardId);
    changed(cardId);
    return { card: getCard(cardId, 'human') };
  }

  // 人が終わらせたカードを、保留・差し戻しに戻す。AI が閉じたカードには使えない
  function reopen(cardId, expected) {
    const { db, row } = locate(cardId);
    if (!row.closed) fail('error.cardNotClosed', {}, 409);
    expectLatest(db, row, expected);
    if (!getCard(cardId, 'human').can_reopen) fail('error.finishUndecided', {}, 409);
    db.prepare('UPDATE cards SET closed = NULL, updated_at = ? WHERE id = ?').run(nowIso(), cardId);
    system.prepare('DELETE FROM finished WHERE card_id = ?').run(cardId);
    changed(cardId);
    return { card: getCard(cardId, 'human') };
  }

  // ---- Slack に出したメッセージ ----

  // 閉じていないカードの id。Slack にまだ出していないものを探す
  const unclosedCardIds = (slug) => projectDb(slug).prepare('SELECT id FROM cards WHERE closed IS NULL ORDER BY created_at').all()
    .map((row) => row.id);
  const slackPost = (cardId) => system.prepare('SELECT * FROM slack_posts WHERE card_id = ?').get(cardId);
  // 送る内容は保存しない。送る直前に最新のカードから作る。dirty は、送っている間の変化を落とさないための数
  const slackTouch = (cardId) => system.prepare(`INSERT INTO slack_posts(card_id) VALUES(?)
    ON CONFLICT(card_id) DO UPDATE SET dirty = dirty + 1`).run(cardId);
  const slackDue = () => system.prepare('SELECT * FROM slack_posts WHERE dirty > 0 AND due_at <= ? ORDER BY rowid').all(now());
  const slackPosted = (cardId, channel, ts) =>
    system.prepare('UPDATE slack_posts SET channel = ?, ts = ? WHERE card_id = ?').run(channel, ts, cardId);
  // detail は、スレッドに出し終えた補足・比較詳細の目印。msg_count は、出し終えた AI 返答の件数
  function slackSent(cardId, { rev, detail, msgCount = 0, dirty }) {
    system.prepare('UPDATE slack_posts SET rev = ?, detail = ?, msg_count = ?, attempts = 0, due_at = 0 WHERE card_id = ?')
      .run(rev, detail, msgCount, cardId);
    system.prepare('UPDATE slack_posts SET dirty = 0 WHERE card_id = ? AND dirty = ?').run(cardId, dirty);
  }
  const slackRetry = (cardId, dueAt) =>
    system.prepare('UPDATE slack_posts SET attempts = attempts + 1, due_at = ? WHERE card_id = ?').run(dueAt, cardId);
  const slackGiveUp = (cardId) => system.prepare('UPDATE slack_posts SET dirty = 0 WHERE card_id = ?').run(cardId);
  const slackDrop = (cardId) => system.prepare('DELETE FROM slack_posts WHERE card_id = ?').run(cardId);
  // 一度も出せなかったカードは、起動し直したときにもう一度試す
  const slackForgetFailed = () => system.prepare('DELETE FROM slack_posts WHERE ts IS NULL').run();

  // ---- Minatto に出したカード ----

  const minattoPost = (cardId) => system.prepare('SELECT * FROM minatto_posts WHERE card_id = ?').get(cardId);
  const minattoPosts = () => system.prepare('SELECT * FROM minatto_posts').all();
  const minattoTouch = (cardId) => system.prepare(`INSERT INTO minatto_posts(card_id) VALUES(?)
    ON CONFLICT(card_id) DO UPDATE SET dirty = dirty + 1, due_at = CASE WHEN attempts = 0 THEN 0 ELSE due_at END`).run(cardId);
  const minattoDue = () => system.prepare('SELECT * FROM minatto_posts WHERE dirty > 0 AND due_at <= ? ORDER BY rowid').all(now());
  // 送るたびに増える番号。控えから戻しても戻らないように、時刻を元にする
  const minattoSeq = (cardId) => system.prepare('UPDATE minatto_posts SET seq = MAX(seq + 1, ?) WHERE card_id = ? RETURNING seq')
    .get(now(), cardId).seq;
  const minattoSeqAtLeast = (cardId, seq) => system.prepare('UPDATE minatto_posts SET seq = MAX(seq, ?) WHERE card_id = ?').run(seq, cardId);
  const minattoPosted = (cardId, channel, messageId) =>
    system.prepare('UPDATE minatto_posts SET channel = ?, message_id = ? WHERE card_id = ?').run(channel, messageId, cardId);
  // dirty と result は、送っている間に変わっていなければ消す。
  // laterAt があれば、変わらない限り、その時刻にもう一度だけ扱う（それまでは送り直さない）
  function minattoSent(cardId, { dirty, result }, laterAt) {
    system.prepare('UPDATE minatto_posts SET attempts = 0, due_at = CASE WHEN dirty = ? THEN ? ELSE 0 END WHERE card_id = ?').run(dirty, laterAt ?? 0, cardId);
    system.prepare('UPDATE minatto_posts SET result = NULL WHERE card_id = ? AND result IS ?').run(cardId, result);
    if (!laterAt) system.prepare('UPDATE minatto_posts SET dirty = 0 WHERE card_id = ? AND dirty = ?').run(cardId, dirty);
  }
  const minattoRetry = (cardId, dueAt) =>
    system.prepare('UPDATE minatto_posts SET attempts = attempts + 1, due_at = ? WHERE card_id = ?').run(dueAt, cardId);
  // つながり直したら、待たずに送る
  const minattoResume = () => system.prepare('UPDATE minatto_posts SET attempts = 0, due_at = 0 WHERE dirty > 0').run();
  // 送っている間に変わったカードは、もう一度送る
  function minattoGiveUp(cardId, { dirty, result }) {
    system.prepare('UPDATE minatto_posts SET result = NULL WHERE card_id = ? AND result IS ?').run(cardId, result);
    system.prepare('UPDATE minatto_posts SET dirty = 0 WHERE card_id = ? AND dirty = ?').run(cardId, dirty);
  }
  const minattoDrop = (cardId) => system.prepare('DELETE FROM minatto_posts WHERE card_id = ?').run(cardId);
  const minattoForgetFailed = () => system.prepare('DELETE FROM minatto_posts WHERE message_id IS NULL AND result IS NULL').run();
  const minattoReplied = (cardId, responseId) =>
    system.prepare('UPDATE minatto_posts SET replied = ? WHERE card_id = ?').run(responseId, cardId);
  // 初めての結果はすぐに送る。送れずに同じ申し込みが返り続けている間は、次の回まで待つ
  const minattoResult = (cardId, result, fresh) =>
    system.prepare(`UPDATE minatto_posts SET result = ?, dirty = dirty + 1${fresh ? ', due_at = 0' : ''} WHERE card_id = ?`).run(result, cardId);

  // ---- 通知の待ち行列 ----

  // 同じカード・版・送り先の未送信分が既にあれば、重ねて入れない
  function enqueue(cardId, rev, dueAt, channel = 'ntfy') {
    const queued = system.prepare('SELECT 1 FROM outbox WHERE card_id = ? AND rev = ? AND channel = ? AND sent_at IS NULL')
      .get(cardId, rev, channel);
    if (queued) return;
    system.prepare('INSERT INTO outbox(card_id, rev, due_at, channel) VALUES(?,?,?,?)').run(cardId, rev, dueAt, channel);
  }
  const pendingNotifications = () => system.prepare('SELECT * FROM outbox WHERE sent_at IS NULL').all();
  const postpone = (id, dueAt) => system.prepare('UPDATE outbox SET due_at = ? WHERE id = ?').run(dueAt, id);
  // 早めた分が通知しない時間帯に当たった場合。目印を外し、以後はふつうの分として扱う
  const hold = (id, dueAt) => system.prepare('UPDATE outbox SET due_at = ?, idle = 0 WHERE id = ?').run(dueAt, id);
  const dueNotifications = (channel = 'ntfy') =>
    system.prepare('SELECT * FROM outbox WHERE sent_at IS NULL AND due_at <= ? AND channel = ? ORDER BY id').all(now(), channel);
  const markNotified = (id, error = null) =>
    system.prepare('UPDATE outbox SET sent_at = ?, error = ? WHERE id = ?').run(now(), error, id);

  // 1, 2, 4, 8分後に再送し、5回失敗したら諦める
  function retryNotification(id, error) {
    const row = system.prepare('SELECT attempts FROM outbox WHERE id = ?').get(id);
    // 送信中に購読が消えると、待ち行列の行も消える
    if (!row) return null;
    const { attempts } = row;
    if (attempts >= 4) return markNotified(id, error);
    return system.prepare('UPDATE outbox SET attempts = ?, due_at = ?, error = ? WHERE id = ?')
      .run(attempts + 1, now() + 60_000 * 2 ** attempts, error, id);
  }

  // ---- 回答時の Webhook の待ち行列 ----

  // 今の版の一番新しい回答を入れる。戻り値は送ってよい時刻（取り消し可能な時間の終わり）。入れなければ null
  function queueAnswerEvent(cardId) {
    const { db, row } = locate(cardId);
    if (row.closed) {
      // 閉じた時点で確定していない回答は送らない。確定していた分は、閉じた後も送る
      const skip = system.prepare("UPDATE answer_events SET sent_at = ?, error = 'skipped' WHERE card_id = ? AND response_id = ? AND sent_at IS NULL");
      for (const { id } of db.prepare('SELECT id FROM responses WHERE card_id = ? AND effective_at > ?').all(cardId, now())) {
        skip.run(now(), cardId, id);
      }
      return null;
    }
    const response = db.prepare(`SELECT id, card_rev, effective_at FROM responses
      WHERE card_id = ? AND card_rev = ? AND undone_at IS NULL ORDER BY id DESC`).get(cardId, row.rev);
    // 回答の直後でなければ入れない（有効にする前の回答を、後の返事などで送らない）
    if (!response || response.effective_at < now() - 5000) return null;
    const result = system.prepare(`INSERT OR IGNORE INTO answer_events(id, card_id, rev, response_id, due_at, created_at)
      VALUES(?,?,?,?,?,?)`)
      .run(`msg_${randomId(16)}`, cardId, response.card_rev, response.id, response.effective_at, now());
    if (result.changes) return response.effective_at;
    // 早く確定した回答は、送る時刻も早める。一度でも送ろうとしたもの（再送待ち）は変えない
    const earlier = system.prepare(`UPDATE answer_events SET due_at = ?
      WHERE card_id = ? AND response_id = ? AND sent_at IS NULL AND attempts = 0 AND due_at > ?`)
      .run(response.effective_at, cardId, response.id, response.effective_at);
    return earlier.changes ? response.effective_at : null;
  }
  const dueAnswerEvents = () =>
    system.prepare('SELECT * FROM answer_events WHERE sent_at IS NULL AND due_at <= ? ORDER BY created_at, rowid').all(now());
  const markAnswerEvent = (id, error = null) =>
    system.prepare('UPDATE answer_events SET sent_at = ?, error = ? WHERE id = ?').run(now(), error, id);
  const postponeAnswerEvent = (id, dueAt) => system.prepare('UPDATE answer_events SET due_at = ? WHERE id = ?').run(dueAt, id);
  // 通知と同じ間隔（1, 2, 4, 8分後）で再送し、5回失敗したら諦める
  function retryAnswerEvent(id, error) {
    const { attempts } = system.prepare('SELECT attempts FROM answer_events WHERE id = ?').get(id);
    if (attempts >= 4) return markAnswerEvent(id, error);
    return system.prepare('UPDATE answer_events SET attempts = ?, due_at = ?, error = ? WHERE id = ?')
      .run(attempts + 1, now() + 60_000 * 2 ** attempts, error, id);
  }
  const expireAnswerEvents = (before) =>
    system.prepare("UPDATE answer_events SET sent_at = ?, error = 'expired' WHERE sent_at IS NULL AND due_at < ?").run(now(), before);

  // ---- Web Push ----

  // 鍵や秘密は、初回に作って settings に保存する
  function secret(key, make) {
    const saved = system.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
    if (saved) return saved;
    const value = make();
    system.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES(?,?)').run(key, value);
    return system.prepare('SELECT value FROM settings WHERE key = ?').get(key).value;
  }

  const listPushSubscriptions = () => system.prepare('SELECT * FROM push_subscriptions ORDER BY created_at').all();
  const getPushSubscription = (id) => system.prepare('SELECT * FROM push_subscriptions WHERE id = ?').get(String(id ?? ''));

  function savePushSubscription({ endpoint, p256dh, auth, credentialId, name, normalMode }) {
    if (!PUSH_MODES.includes(normalMode)) fail('error.pushMode', { allowed: PUSH_MODES.join(' / ') });
    const id = crypto.createHash('sha256').update(endpoint).digest('hex');
    const existing = getPushSubscription(id);
    const moved = existing !== undefined && existing.credential_id !== credentialId;
    const slack = isSlackOwner(credentialId);
    // この保存で、その側（Slack かパスキー）の購読が増えるか
    const added = !existing || isSlackOwner(existing.credential_id) !== slack;
    const all = listPushSubscriptions();
    const sameSide = all.filter((s) => isSlackOwner(s.credential_id) === slack).length;
    const full = slack
      ? (added && sameSide >= MAX_SLACK_PUSH_SUBSCRIPTIONS)
        || ((!existing || moved) && all.filter((s) => s.credential_id === credentialId).length >= MAX_SLACK_PUSH_PER_USER)
      : added && sameSide >= MAX_PUSH_SUBSCRIPTIONS;
    if (full) fail('error.pushTooMany', {}, 409);
    // 持ち主が変わったら、前の持ち主向けの未送信分は送らない
    if (moved) system.prepare('DELETE FROM outbox WHERE channel = ? AND sent_at IS NULL').run(`push:${id}`);
    system.prepare(`INSERT INTO push_subscriptions(id, endpoint, p256dh, auth, credential_id, name, normal_mode, created_at)
      VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth, credential_id=excluded.credential_id,
        name=excluded.name, normal_mode=excluded.normal_mode`)
      .run(id, endpoint, p256dh, auth, credentialId, name, normalMode, new Date(now()).toISOString());
    return getPushSubscription(id);
  }

  function setPushMode(id, mode) {
    if (!PUSH_MODES.includes(mode)) fail('error.pushMode', { allowed: PUSH_MODES.join(' / ') });
    if (!getPushSubscription(id)) fail('error.pushNotFound', {}, 404);
    system.prepare('UPDATE push_subscriptions SET normal_mode = ? WHERE id = ?').run(mode, id);
    return getPushSubscription(id);
  }

  function deletePushSubscription(id) {
    system.prepare('DELETE FROM outbox WHERE channel = ?').run(`push:${id}`);
    system.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(String(id ?? ''));
  }

  // 端末（パスキー）を消したら、その端末の購読も消す。credentialId を省くと全部
  function deletePushSubscriptions(credentialId) {
    const rows = credentialId === undefined
      ? listPushSubscriptions()
      : system.prepare('SELECT id FROM push_subscriptions WHERE credential_id = ?').all(credentialId);
    for (const row of rows) deletePushSubscription(row.id);
  }

  // ---- お知らせ（認証の操作と、設定の変更リクエスト） ----

  // 通知の停止、一時停止、通知しない時間帯に関係なく、すぐ送る
  function addNotice(kind, params = {}) {
    system.prepare('INSERT INTO notices(kind, params, at, due_at) VALUES(?,?,?,?)')
      .run(kind, JSON.stringify(params), new Date(now()).toISOString(), now());
  }
  const toNotice = (row) => ({ ...row, params: JSON.parse(row.params) });
  const dueNotices = () =>
    system.prepare('SELECT * FROM notices WHERE sent_at IS NULL AND due_at <= ? ORDER BY id').all(now()).map(toNotice);
  const markNotice = (id, error = null) =>
    system.prepare('UPDATE notices SET sent_at = ?, error = ? WHERE id = ?').run(now(), error, id);
  function retryNotice(id, error) {
    const { attempts } = system.prepare('SELECT attempts FROM notices WHERE id = ?').get(id);
    if (attempts >= 4) return markNotice(id, error);
    return system.prepare('UPDATE notices SET attempts = ?, due_at = ?, error = ? WHERE id = ?')
      .run(attempts + 1, now() + 60_000 * 2 ** attempts, error, id);
  }
  // 画面に出す認証のお知らせ。新しい順に10件まで
  const authNotices = (afterId) =>
    system.prepare("SELECT id, kind, params, at FROM notices WHERE kind LIKE 'auth.%' AND id > ? ORDER BY id DESC LIMIT 10")
      .all(afterId).map(toNotice);
  const lastNoticeId = () => system.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM notices').get().id;

  // 使われなかったアップロードを消す
  function sweepUploads() {
    for (const row of system.prepare('SELECT id FROM uploads WHERE expires_at < ?').all(now())) {
      fs.rmSync(incomingPath(row.id), { force: true });
      system.prepare('DELETE FROM uploads WHERE id = ?').run(row.id);
    }
  }

  // 送信が終わって 30 日を過ぎた通知とお知らせの履歴を消す
  const HISTORY_TTL = 30 * 24 * 3600_000;
  function sweepHistory() {
    const cutoff = now() - HISTORY_TTL;
    system.prepare('DELETE FROM outbox WHERE sent_at IS NOT NULL AND sent_at < ?').run(cutoff);
    system.prepare('DELETE FROM notices WHERE sent_at IS NOT NULL AND sent_at < ?').run(cutoff);
    system.prepare('DELETE FROM answer_events WHERE sent_at IS NOT NULL AND sent_at < ?').run(cutoff);
  }

  function close() {
    for (const db of projectDbs.values()) db.close();
    system.close();
  }

  return {
    db: system, addNotice, dueNotices, markNotice, retryNotice, authNotices, lastNoticeId,
    language, listProjects, getProject, updateProject, getSettings, updateSettings, pendingNotifications, postpone, hold,
    createUpload, claimUpload, finishUpload, attachmentFile, addAnswerImage,
    getCard, markRead, reserveNudge, listCards, createCard, createCards, updateCard, replyCard, answeredSince, now, repairCardIndex,
    answer, undo, settle, finish, reopen, subscribe,
    queueAnswerEvent, dueAnswerEvents, markAnswerEvent, postponeAnswerEvent, retryAnswerEvent, expireAnswerEvents,
    enqueue, markIdle: (cardIds) => hurry(system, cardIds, now()), dueNotifications, markNotified, retryNotification, sweepUploads, sweepHistory, close,
    secret, listPushSubscriptions, getPushSubscription, savePushSubscription, setPushMode,
    deletePushSubscription, deletePushSubscriptions,
    unclosedCardIds, slackPost, slackTouch, slackDue, slackPosted, slackSent, slackRetry, slackGiveUp, slackDrop, slackForgetFailed,
    minattoPost, minattoPosts, minattoTouch, minattoDue, minattoSeq, minattoSeqAtLeast, minattoPosted, minattoSent, minattoRetry,
    minattoResume, minattoGiveUp, minattoDrop, minattoForgetFailed, minattoReplied, minattoResult,
  };
}
