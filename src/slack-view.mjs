// Slack に出すメッセージと入力画面を、カードから組み立てる。
// カードの文は AI が書くので、すべて plain_text にする（メンションやリンク記法にならない）。
import { translator } from './web/i18n.js';

// Block Kit の上限
const LIMIT = { header: 150, section: 3000, button: 75, option: 75, value: 150, supplement: 2800 };

export const clip = (value, max) => {
  const text = String(value);
  // 絵文字などの上位サロゲートで切らない
  return text.length <= max ? text : `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
};

const plain = (text, max = LIMIT.section) => ({ type: 'plain_text', text: clip(text, max) });
const section = (text) => ({ type: 'section', text: plain(text) });
const context = (text) => ({ type: 'context', elements: [plain(text)] });
const button = (actionId, text, value, extra = {}) => ({
  type: 'button', action_id: actionId, text: plain(text, LIMIT.button), value, ...extra,
});
const option = (value, label, description) => ({
  text: plain(label, LIMIT.option), value: clip(value, LIMIT.value),
  ...(description ? { description: plain(description, LIMIT.option) } : {}),
});

export const isLongSupplement = (card) => card.supplement.length > LIMIT.supplement;

// 長い補足は、分けてスレッドに出す
export function supplementChunks(card) {
  if (!isLongSupplement(card)) return [];
  const chunks = [];
  for (let rest = card.supplement; rest;) {
    let size = Math.min(rest.length, LIMIT.section);
    if (size < rest.length && /[\uD800-\uDBFF]/.test(rest[size - 1])) size -= 1;
    chunks.push(rest.slice(0, size));
    rest = rest.slice(size);
  }
  return chunks;
}

// ボタンに残す情報: カード、版、そのとき表示していた回答
export const buttonValue = (card) => `${card.id}:${card.rev}:${card.verdict?.response_id ?? ''}`;
export function parseValue(value) {
  const [cardId, rev, responseId] = String(value).split(':');
  return { cardId, rev: Number(rev), responseId: responseId ? Number(responseId) : null };
}

function optionLabels(card, values) {
  return values.map((value) => card.options.find((o) => o.value === value)?.label ?? value);
}

function resultText(card, t) {
  const verdict = card.verdict;
  const { decision, reasons, note, selected, by } = verdict;
  const picked = card.kind === 'choice' && decision === 'approve'
    ? optionLabels(card, selected).join(t('listSeparator'))
    : { approve: card.yes_label, reject: card.no_label }[decision];
  const mark = { approve: '✅', reject: '❌', other: '↩️' }[decision];
  const head = card.status === 'answered' ? t(`decision.${decision}`) : t(`status.${card.status}`);
  return [
    `${mark} ${head}${picked ? `: ${picked}` : ''}`,
    reasons.length ? reasons.join(t('listSeparator')) : '',
    note,
    by ? t('slack.by', { name: by.name }) : t('slack.byWeb'),
  ].filter(Boolean).join('\n');
}

export function messageFor(card, project, { lang, webUrl, allowHighRisk }) {
  const t = translator(lang);
  const high = card.risk === 'high';
  const title = `${project.emoji} ${project.name}: ${card.title}`;
  const blocks = [{ type: 'header', text: plain(title, LIMIT.header) }];
  blocks.push(context([
    high ? `⚠️ ${t('important')}` : '',
    t(`urgency.${card.urgency}`),
    card.source ? t('asker', { asker: card.asker, source: card.source }) : card.asker,
  ].filter(Boolean).join(' · ')));
  blocks.push(section(card.question));
  blocks.push(context(`${t('yesArrow', { label: card.yes_label })}\n${t('yesReason', { reason: card.yes_reason })}`));
  if (card.kind === 'choice') {
    blocks.push(section(card.options
      .map((o) => `• ${o.label}${card.predicted.includes(o.value) ? t('predicted') : ''}${o.desc ? ` — ${o.desc}` : ''}`)
      .join('\n')));
  }
  if (card.supplement) {
    blocks.push(section(isLongSupplement(card)
      ? `${clip(card.supplement, LIMIT.supplement)}\n${t('slack.moreInThread')}`
      : card.supplement));
  }
  if (card.attachments.length) blocks.push(context(t('slack.attachments', { count: card.attachments.length })));

  const reply = card.messages.at(-1);
  if (reply && card.status === 'open') blocks.push(section(t('slack.reply', { text: reply.text })));

  const value = buttonValue(card);
  const elements = [];
  if (card.status === 'open') {
    if (!high || allowHighRisk) {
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
    }
    if (card.kind === 'yesno') {
      elements.push(button('reject', `${t('decision.reject')}: ${card.no_label}`, value, { style: 'danger' }));
    }
    elements.push(button('details', t('slack.details'), value));
    if (high && !allowHighRisk) blocks.push(context(t('slack.webOnly')));
  } else if (card.status === 'closed') {
    if (card.verdict) blocks.push(section(resultText({ ...card, status: 'answered' }, t)));
    blocks.push(context(t('sheet.closed', { reason: card.closed_reason })));
  } else {
    blocks.push(section(resultText(card, t)));
    elements.push(button('change', t('slack.change'), value));
  }
  if (card.status !== 'closed' && webUrl?.startsWith('https:')) {
    elements.push(button('open', t('slack.openWeb'), value, { url: `${webUrl}/#card=${card.id}` }));
  }
  if (elements.length) blocks.push({ type: 'actions', elements });
  return { blocks, title };
}

export function modalFor(card, project, { lang, allowHighRisk, decision, meta }) {
  const t = translator(lang);
  const decisions = ['approve', 'reject', 'other']
    .filter((d) => d !== 'approve' || card.risk !== 'high' || allowHighRisk);
  const blocks = [
    section(`${project.emoji} ${project.name}: ${card.title}\n\n${card.question}`),
    ...(card.supplement ? [context(isLongSupplement(card) ? t('slack.confirmClipped') : card.supplement)] : []),
    ...(card.risk === 'high' ? [context(allowHighRisk ? `⚠️ ${t('slack.confirmText')}` : t('slack.webOnly'))] : []),
    {
      type: 'input', block_id: 'decision', dispatch_action: true, label: plain(t('slack.decision')),
      element: {
        type: 'radio_buttons', action_id: 'decision',
        options: decisions.map((d) => option(d, t(`decision.${d}`))),
      },
    },
  ];
  if (decision === 'approve' && card.kind === 'choice') {
    const options = card.options.map((o) => option(o.value, o.label, o.desc));
    const initial = options.filter((o) => card.predicted.includes(o.value));
    blocks.push({
      type: 'input', block_id: 'selected', label: plain(t('slack.choices')),
      element: card.multi
        ? { type: 'checkboxes', action_id: 'value', options, initial_options: initial }
        : { type: 'radio_buttons', action_id: 'value', options, initial_option: initial[0] },
    });
  }
  if (decision) {
    const reasons = [...project.reasons[decision], ...card.extra_reasons[decision]];
    if (reasons.length) {
      blocks.push({
        // 回答の種類ごとに別の入力にして、切り替えたときに前の選択が残らないようにする
        type: 'input', block_id: `reasons_${decision}`, optional: true, label: plain(t('sheet.reasons')),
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
