// Slack に出すメッセージと入力画面を、カードから組み立てる。
// カードの文は AI が書くので、すべて plain_text にする（メンションやリンク記法にならない）。
import { parseEmbed } from './web/embeds.js';
import { translator } from './web/i18n.js';
import { visible } from './web/danger.js';
import { fileStates, parseDiff } from './web/diff.js';
import {
  SLACK_COMMAND_MAX, VALUE_KINDS, commandWarnings, constraintTexts, dateTimeText, numberText, slackApprovable, titleText, valueText,
} from './web/kinds.js';

// Block Kit の上限
const LIMIT = { header: 150, section: 3000, button: 75, option: 75, value: 150, supplement: 2800 };

export const clip = (value, max) => {
  const text = String(value);
  // 絵文字などの上位サロゲートで切らない
  return text.length <= max ? text : `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
};

// emoji: false にして、:name: のような文字列が絵文字に置き換わらないようにする
const plain = (text, max = LIMIT.section) => ({ type: 'plain_text', text: clip(text, max), emoji: false });
const section = (text) => ({ type: 'section', text: plain(text) });
const context = (text) => ({ type: 'context', elements: [plain(text)] });
// 埋め込みのリンク。mrkdwn には、確かめて組み立て直した URL とサービス名だけを入れる
const embedLinks = (card) => [...(card.embeds ?? []), ...(card.options ?? []), ...(card.references ?? [])]
  .flatMap((item) => {
    const found = parseEmbed(item.url ?? item.embed_url);
    return found ? [{ ...found, badge: item.badge }] : [];
  })
  // 比較の候補は A・B の印で、どれのリンクか分かるようにする（印は mrkdwn の記号を含まない英数字だけ使う）
  .map((found, i) => `<${found.url.replaceAll('&', '&amp;')}|${found.service} ${/^\w{1,4}$/.test(found.badge ?? '') ? found.badge : i + 1}>`)
  // Slack の上限を超えると投稿できなくなるので、収まる数だけ出す（残りは Web で）
  .reduce((text, link) => (text.length + link.length + 3 > LIMIT.section ? text : [text, link].filter(Boolean).join(' · ')), '');
const button = (actionId, text, value, extra = {}) => ({
  type: 'button', action_id: actionId, text: plain(text, LIMIT.button), value, ...extra,
});
const option = (value, label, description) => ({
  text: plain(label, LIMIT.option), value: clip(value, LIMIT.value),
  ...(description ? { description: plain(description, LIMIT.option) } : {}),
});

export const isLongSupplement = (card) => card.supplement.length > LIMIT.supplement;

const isBlind = (card) => Boolean(card.kind === 'compare' && card.blind && card.status === 'open');

// サロゲートペアを途中で切らずに、Slack の上限ごとに分ける
function chunkText(text) {
  const chunks = [];
  for (let rest = String(text); rest;) {
    let size = Math.min(rest.length, LIMIT.section);
    if (size < rest.length && /[\uD800-\uDBFF]/.test(rest[size - 1])) size -= 1;
    chunks.push(rest.slice(0, size));
    rest = rest.slice(size);
  }
  return chunks;
}

// 長い補足は、分けてスレッドに出す
export function supplementChunks(card) {
  if (!isLongSupplement(card)) return [];
  return chunkText(card.supplement);
}

// 比較カードの長い本文や基準テキストをスレッドに出す（ブラインドを壊さないよう meta と predicted は含めない）
export function compareChunks(card) {
  if (card.kind !== 'compare') return [];
  const sections = [];
  for (const r of card.references ?? []) {
    if (r.text) sections.push(`[${r.label}]\n${r.text}`);
  }
  for (const o of card.options ?? []) {
    if (o.detail && (o.detail.length > 200 || o.detail.includes('\n'))) {
      sections.push(`[${o.badge || '?'}] ${o.label}\n${o.detail}`);
    }
  }
  return sections.flatMap(chunkText);
}

// ボタンに残す情報: カード、版、そのとき表示していた回答
export const buttonValue = (card) => `${card.id}:${card.rev}:${card.verdict?.response_id ?? ''}`;
export function parseValue(value) {
  const [cardId, rev, responseId] = String(value).split(':');
  return { cardId, rev: Number(rev), responseId: responseId ? Number(responseId) : null };
}

function optionLabels(card, values) {
  const blind = isBlind(card);
  return values.map((value) => {
    const found = card.options.find((o) => o.value === value);
    if (!found) return value;
    if (card.kind !== 'compare') return found.label;
    const base = found.badge ? `[${found.badge}] ${found.label}` : found.label;
    return !blind && found.meta ? `${base} (${found.meta})` : base;
  });
}

// コマンドは整形済みの欄に出す。文字はそのまま扱われ、メンションやリンク記法にならない
const preformatted = (text) => ({
  type: 'rich_text',
  elements: [{ type: 'rich_text_preformatted', elements: [{ type: 'text', text }] }],
});

// 画面で見せて、そのまま送る値。承認済みなら人が承認した値で、そうでなければ予想
export const shownValues = (card) => (card.verdict?.approved && card.verdict.selected?.length ? card.verdict.selected : card.predicted);
const predictedMark = (card, t) => (shownValues(card).join('\n') === card.predicted.join('\n') ? t('predicted') : '');

// 種類ごとの中身（command・number・datetime・rank・diff）
function kindBlocks(card, lang, t) {
  if (card.kind === 'command') {
    const reasons = [...new Set(commandWarnings(card).map((w) => t(`danger.${w.reason}`)))];
    return [
      preformatted(clip(visible(card.command), SLACK_COMMAND_MAX)),
      ...(card.cwd ? [context(t('command.cwd', { cwd: visible(card.cwd) }))] : []),
      ...(reasons.length ? [context(`⚠️ ${reasons.join(t('listSeparator'))}`)] : []),
      context(t('command.disclaimer')),
    ];
  }
  if (card.kind === 'diff') {
    const files = parseDiff(card.diff) ?? [];
    return [section(files.map((f) => {
      const name = f.oldPath !== f.path ? `${f.oldPath} → ${f.path}` : f.path;
      const states = fileStates(f).map((key) => t(`diff.${key}`)).join(' · ');
      return `• ${visible(name)}  +${f.added} / -${f.removed}${states ? `  [${states}]` : ''}`;
    }).join('\n'))];
  }
  if (card.kind === 'number' || card.kind === 'datetime') {
    const [shown] = shownValues(card);
    const value = card.kind === 'number' ? numberText(card, shown) : dateTimeText(shown, lang);
    const constraints = constraintTexts(card, t, lang);
    return [
      section(`${value}${predictedMark(card, t)}`),
      ...(constraints.length ? [context(constraints.join('\n'))] : []),
    ];
  }
  if (card.kind === 'rank') {
    return [section(shownValues(card)
      .map((v, i) => {
        const found = card.options.find((o) => o.value === v);
        return `${i + 1}. ${found?.label ?? v}${found?.desc ? ` — ${found.desc}` : ''}`;
      })
      .join('\n'))];
  }
  return [];
}

// 回答済み・取り下げのカードは目立たないように、小さな文字で1〜2行にまとめる。全文は Web で見る
function doneBlocks(card, project, { t, lang, url }) {
  const verdict = card.verdict;
  const closed = card.status === 'closed';
  let result = '';
  let detail = '';
  let by = '';
  if (verdict) {
    const { decision, reasons, note, selected } = verdict;
    const picked = (card.kind === 'choice' || card.kind === 'compare') && decision === 'approve'
      ? optionLabels(card, selected).join(t('listSeparator'))
      : VALUE_KINDS.includes(card.kind) && decision === 'approve'
        ? valueText(card, selected, lang)
        : { approve: card.yes_label, reject: card.no_label }[decision];
    const mark = { approve: '✅', reject: '❌', other: '↩️' }[decision];
    const head = card.status === 'answered' || closed ? t(`decision.${decision}`) : t(`status.${card.status}`);
    result = `${mark} ${head}${picked ? `: ${picked}` : ''}`;
    detail = [
      reasons.join(t('listSeparator')),
      note,
      ...(verdict.comments ?? []).map((c) => `${visible(c.file)}:${c.line} ${c.text}`),
      verdict.attachments ? t('slack.images', { count: verdict.attachments.length }) : '',
    ].filter(Boolean).join(' / ').replace(/\s+/g, ' ');
    by = verdict.by ? t('slack.by', { name: verdict.by.name }) : t('slack.byWeb');
  }
  const line = [
    closed ? t('sheet.closed', { reason: card.closed_reason }) : '',
    result,
    `${project.emoji} ${project.name}: ${titleText(card)}`,
    by,
  ].filter(Boolean).join(' · ');
  return [{
    type: 'context',
    elements: [
      plain([clip(line, 600), detail ? clip(detail, 200) : ''].filter(Boolean).join('\n')),
      // mrkdwn にはサーバーの値だけを入れる（カードの文は入れない）
      ...(url ? [{ type: 'mrkdwn', text: `<${url}|${t('slack.openWeb')}>` }] : []),
    ],
  }];
}

export function messageFor(card, project, { lang, webUrl, allowHighRisk, strict }) {
  const t = translator(lang);
  const high = card.risk === 'high';
  const blind = isBlind(card);
  const title = `${project.emoji} ${project.name}: ${titleText(card)}`;
  const url = webUrl?.startsWith('https:') ? `${webUrl}/#card=${card.id}` : '';
  // 取り下げたカードは開く必要がないので、リンクも出さない
  if (card.status !== 'open') {
    return { blocks: doneBlocks(card, project, { t, lang, url: card.status === 'closed' ? '' : url }), title };
  }
  const blocks = [{ type: 'header', text: plain(title, LIMIT.header) }];
  blocks.push(context([
    high ? `⚠️ ${t('important')}` : '',
    card.kind === 'compare' ? t('compare.badge') : '',
    card.kind === 'compare' && card.tag ? card.tag : '',
    blind ? `🙈 ${t('compare.blind')}` : '',
    t(`urgency.${card.urgency}`),
    card.source ? t('asker', { asker: card.asker, source: card.source }) : card.asker,
  ].filter(Boolean).join(' · ')));
  blocks.push(section(card.question));
  if (card.kind !== 'compare') {
    blocks.push(context(`${t('yesArrow', { label: card.yes_label })}\n${t('yesReason', { reason: card.yes_reason })}`));
  } else if (card.yes_reason) {
    blocks.push(context(t('yesReason', { reason: card.yes_reason })));
  }
  if (blind) blocks.push(context(t('compare.blindNote')));
  if (card.kind === 'choice') {
    blocks.push(section(card.options
      .map((o) => `• ${o.label}${card.predicted.includes(o.value) ? t('predicted') : ''}${o.desc ? ` — ${o.desc}` : ''}`)
      .join('\n')));
  }
  if (card.kind === 'compare') {
    const lines = card.options.map((o) => {
      const head = `• [${o.badge || '?'}] ${o.label}${!blind && card.predicted.includes(o.value) ? t('predicted') : ''}${!blind && o.meta ? ` (${o.meta})` : ''}${o.desc ? ` — ${o.desc}` : ''}`;
      const metrics = (card.criteria ?? [])
        .filter((c) => o.metrics?.[c])
        .map((c) => `${c}: ${o.metrics[c]}`)
        .join(' / ');
      const detail = o.detail ? `  ${clip(o.detail.replace(/\s+/g, ' '), 200)}` : '';
      return [head, metrics ? `  ${metrics}` : '', detail].filter(Boolean).join('\n');
    });
    const extra = compareChunks(card).length ? `\n${t('slack.moreInThread')}` : '';
    blocks.push(section(`${lines.join('\n')}${extra}`));
  }
  blocks.push(...kindBlocks(card, lang, t));
  if (card.supplement) {
    blocks.push(section(isLongSupplement(card)
      ? `${clip(card.supplement, LIMIT.supplement)}\n${t('slack.moreInThread')}`
      : card.supplement));
  }
  if (card.attachments.length) blocks.push(context(t('slack.attachments', { count: card.attachments.length })));
  const links = embedLinks(card);
  if (links) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: links }] });

  const reply = card.messages.at(-1);
  if (reply) blocks.push(section(t('slack.reply', { text: reply.text })));

  const value = buttonValue(card);
  const elements = [];
  // 重要カードは、strict でなければ入力画面から承認できる。直接のボタンは起動オプションがあるときだけ
  const direct = !high || (allowHighRisk && !strict);
  const highNote = () => blocks.push(context(t(strict ? 'slack.webOnly' : 'slack.highInModal')));
  if (card.kind === 'compare') {
    // 比較カードは候補を選んで回答する必要があるので、直接の承認・否認ボタンは出さない
    elements.push(direct || !strict
      ? button('details', t('compare.choose'), value, { style: 'primary' })
      : button('details', t('slack.details'), value));
    if (!direct) highNote();
  } else if (!slackApprovable(card)) {
    // 中身を見ないと判断できないカードは、Slack では回答させない
    blocks.push(context(t('slack.webOnlyContent')));
  } else {
    // 承認ボタンを出せないときは、否認ボタンも出さない（否認だけが並ぶと押し間違える）
    if (direct) {
      const confirm = high ? {
        confirm: {
          title: plain(t('slack.confirmTitle'), 100),
          text: plain([t('slack.confirmText'), isLongSupplement(card) ? t('slack.confirmClipped') : ''].filter(Boolean).join('\n'), 300),
          confirm: plain(t('slack.confirmOk'), 30),
          deny: plain(t('cancel'), 30),
        },
      } : {};
      // 先頭の語と色はサーバーが決める（AI がラベルで意味を取り違えさせないように）
      elements.push(button('approve', `${t('decision.approve')}: ${card.yes_label}`, value, { style: 'primary', ...confirm }));
      if (card.kind !== 'choice') {
        elements.push(button('reject', `${t('decision.reject')}: ${card.no_label}`, value, { style: 'danger' }));
      }
    }
    elements.push(button('details', t('slack.details'), value));
    if (!direct) highNote();
  }
  if (url) elements.push(button('open', t('slack.openWeb'), value, { url }));
  if (elements.length) blocks.push({ type: 'actions', elements });
  return { blocks, title };
}

export function modalFor(card, project, { lang, strict, decision, meta }) {
  const t = translator(lang);
  const blind = isBlind(card);
  const approvable = slackApprovable(card);
  const decisions = ['approve', 'reject', 'other']
    .filter((d) => d !== 'approve' || (approvable && (card.risk !== 'high' || !strict)));
  const decisionOptions = decisions.map((d) => option(d, t(`decision.${d}`)));
  const initialDecision = decisionOptions.find((o) => o.value === decision);
  const blocks = [
    section(`${project.emoji} ${project.name}: ${titleText(card)}\n\n${card.question}`),
    ...kindBlocks(card, lang, t),
    ...(approvable ? [] : [context(t('slack.webOnlyContent'))]),
    ...(card.supplement ? [context(isLongSupplement(card) ? t('slack.confirmClipped') : card.supplement)] : []),
    ...(blind ? [context(t('compare.blindNote'))] : []),
    ...(card.risk === 'high' ? [context(strict ? t('slack.webOnly') : `⚠️ ${t('slack.confirmText')}`)] : []),
    {
      type: 'input', block_id: 'decision', dispatch_action: true, label: plain(t('slack.decision')),
      element: {
        type: 'radio_buttons', action_id: 'decision',
        options: decisionOptions,
        ...(initialDecision ? { initial_option: initialDecision } : {}),
      },
    },
  ];
  if (initialDecision?.value === 'approve' && (card.kind === 'choice' || card.kind === 'compare')) {
    const options = card.options.map((o) => {
      if (card.kind !== 'compare') return option(o.value, o.label, o.desc);
      const label = o.badge ? `[${o.badge}] ${o.label}` : o.label;
      const desc = [!blind && o.meta ? o.meta : '', o.desc].filter(Boolean).join(' · ');
      return option(o.value, label, desc);
    });
    const initial = blind && !card.verdict?.approved ? [] : options.filter((o) => shownValues(card).includes(o.value));
    blocks.push({
      type: 'input', block_id: 'selected', label: plain(t('slack.choices')),
      element: card.multi
        ? { type: 'checkboxes', action_id: 'value', options, ...(initial.length ? { initial_options: initial } : {}) }
        : { type: 'radio_buttons', action_id: 'value', options, ...(initial[0] ? { initial_option: initial[0] } : {}) },
    });
  }
  if (initialDecision?.value === 'approve' && card.kind === 'number') {
    const { min, max } = card.number;
    blocks.push({
      type: 'input', block_id: 'selected', label: plain(card.number.unit || t('slack.value')),
      element: {
        type: 'number_input', action_id: 'value', is_decimal_allowed: true,
        // 指数表記の値は渡さない（Slack が数として読めないおそれがある）
        ...Object.fromEntries(Object.entries({ initial_value: shownValues(card)[0], min_value: String(min), max_value: String(max) })
          .filter(([, value]) => !value.includes('e'))),
      },
    });
  }
  if (initialDecision?.value === 'approve' && card.kind === 'datetime') {
    blocks.push({
      type: 'input', block_id: 'selected', label: plain(t('slack.value')),
      element: { type: 'datetimepicker', action_id: 'value', initial_date_time: Math.floor(Date.parse(shownValues(card)[0]) / 1000) },
    });
  }
  if (initialDecision && ['approve', 'reject', 'other'].includes(initialDecision.value)) {
    const reasons = [...project.reasons[initialDecision.value], ...card.extra_reasons[initialDecision.value]];
    if (reasons.length) {
      blocks.push({
        // 回答の種類ごとに別の入力にして、切り替えたときに前の選択が残らないようにする
        type: 'input', block_id: `reasons_${initialDecision.value}`, optional: true, label: plain(t('sheet.reasons')),
        element: { type: 'multi_static_select', action_id: 'value', options: [...new Set(reasons)].map((r) => option(r, r)) },
      });
    }
  }
  blocks.push({
    type: 'input', block_id: 'note', optional: true, label: plain(t('sheet.note')),
    element: { type: 'plain_text_input', action_id: 'value', multiline: true, max_length: 2000 },
  });
  return {
    type: 'modal',
    callback_id: 'answer',
    private_metadata: JSON.stringify(meta),
    title: plain(t('slack.modalTitle'), 24),
    submit: plain(t('slack.submit'), 24),
    close: plain(t('cancel'), 24),
    blocks,
  };
}
