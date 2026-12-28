// Minatto に出すカードの写しを作る。取り決めは docs/minatto.ja.md。
// 文はすべて素の文字列で送り、見せ方は Minatto に任せる
import { clip } from './slack-view.mjs';
import { translator } from './web/i18n.js';
import { visible } from './web/danger.js';
import { parseDiff } from './web/diff.js';
import { parseEmbed } from './web/embeds.js';
import { VALUE_KINDS, commandWarnings, slackApprovable, titleText, valueText } from './web/kinds.js';

// Minatto が受け取る本文は 128 KiB まで。包む部分の分を残す
export const MAX_CARD_BYTES = 100 * 1024;
const LONG = 6000;

const compact = (object) => Object.fromEntries(Object.entries(object)
  .filter(([, value]) => value !== undefined && value !== '' && value !== null && !(Array.isArray(value) && !value.length)));

// Minatto で受け付ける回答の種類と、その受け方。confirm は、画面で確認を1回挟む（docs/security-policy.ja.md）
export function actionsFor(card, { strict = false } = {}) {
  if (!slackApprovable(card)) return { approve: 'web', reject: 'web', other: 'web' };
  const approve = card.risk !== 'high' ? 'button' : strict ? 'web' : 'confirm';
  return { approve, reject: 'button', other: 'button' };
}

const labelOf = (card, value) => {
  const found = card.options.find((o) => o.value === value);
  if (!found) return value;
  return card.kind === 'compare' && found.badge ? `[${found.badge}] ${found.label}` : found.label;
};

// 結果を1行にする。理由やコメントは入れない
export function resultText(card, { t, lang }) {
  const { decision, selected } = card.verdict;
  const picked = decision !== 'approve' ? { reject: card.no_label }[decision]
    : ['choice', 'compare'].includes(card.kind) ? selected.map((v) => labelOf(card, v)).join(t('listSeparator'))
      : VALUE_KINDS.includes(card.kind) ? valueText(card, selected, lang) : card.yes_label;
  const head = card.status === 'hold' || card.status === 'returned' ? t(`status.${card.status}`) : t(`decision.${decision}`);
  return picked ? `${head}: ${picked}` : head;
}

export const viaName = (via) => ({ slack: 'Slack', minatto: 'Minatto' }[via] ?? 'Web');

function resultOf(card, { t, lang, notice }) {
  const { verdict } = card;
  if (!verdict) return undefined;
  const note = [
    verdict.reasons.join(t('listSeparator')),
    verdict.note,
    ...(verdict.comments ?? []).map((c) => `${visible(c.file)}:${c.line} ${c.text}`),
    verdict.attachments ? t('slack.images', { count: verdict.attachments.length }) : '',
  ].filter(Boolean).join(' / ');
  return compact({
    decision: verdict.decision,
    text: resultText(card, { t, lang }),
    note: note && clip(note, 2000),
    by: verdict.by?.name,
    via: viaName(verdict.via),
    at: verdict.answered_at,
    notice,
  });
}

function build(card, project, { lang, webUrl, strict, canNotify, notice }, long) {
  const t = translator(lang);
  // ブラインド比較では、回答するまで作成元と予想を送らない
  const blind = Boolean(card.kind === 'compare' && card.blind && card.status === 'open');
  const media = (id) => card.attachments.find((a) => a.id === id)?.kind;
  const actions = actionsFor(card, { strict });
  const embeds = [...(card.embeds ?? []), ...(card.options ?? []), ...(card.references ?? [])].flatMap((item) => {
    const found = parseEmbed(item.url ?? item.embed_url);
    return found ? [{ label: [found.service, item.badge ?? item.label].filter(Boolean).join(' '), url: found.url }] : [];
  });
  const warnings = card.kind === 'command' ? [...new Set(commandWarnings(card).map((w) => t(`danger.${w.reason}`)))] : [];
  const spec = card.kind === 'number' || card.kind === 'datetime' ? { [card.kind]: card[card.kind] } : {};
  return {
    ...compact({
      project: { slug: project.slug, name: project.name, emoji: project.emoji },
      kind: card.kind,
      risk: card.risk,
      urgency: card.urgency,
      title: titleText(card),
      question: card.question,
      supplement: clip(card.supplement, long),
      clipped: card.supplement.length > long || undefined,
      asker: card.asker,
      source: card.source,
      tag: card.tag,
      yes_label: card.yes_label,
      no_label: card.no_label,
      yes_reason: blind ? '' : card.yes_reason,
      criteria: card.criteria,
      references: (card.references ?? []).map((r) => compact({
        label: r.label, text: r.text && clip(r.text, long), media: media(r.attachment_id),
      })),
      initial: blind ? [] : card.predicted,
      predicted: blind ? [] : card.predicted,
      ...spec,
      command: card.kind === 'command' ? visible(card.command) : '',
      cwd: card.kind === 'command' && card.cwd ? visible(card.cwd) : '',
      files: card.kind === 'diff'
        ? (parseDiff(card.diff) ?? []).slice(0, 100).map((f) => ({
          path: clip(visible(f.oldPath !== f.path ? `${f.oldPath} → ${f.path}` : f.path), 300), added: f.added, removed: f.removed,
        }))
        : [],
      notes: [
        warnings.length ? `⚠️ ${warnings.join(t('listSeparator'))}` : '',
        card.kind === 'command' ? t('command.disclaimer') : '',
        blind ? t('compare.blindNote') : '',
        !slackApprovable(card) ? t('slack.webOnlyContent') : actions.approve === 'web' ? t('slack.webOnly') : '',
      ].filter(Boolean),
      links: embeds,
      attachments: card.attachments.length || undefined,
      reply: card.messages.at(-1)?.text,
      url: webUrl?.startsWith('https:') && card.status !== 'closed' ? `${webUrl}/#card=${card.id}` : '',
      result: resultOf(card, { t, lang, notice }),
    }),
    options: (card.options ?? []).map((o) => compact({
      value: o.value,
      label: o.label,
      desc: o.desc,
      badge: o.badge,
      meta: blind ? '' : o.meta,
      detail: o.detail && clip(o.detail, long),
      metrics: o.metrics && Object.keys(o.metrics).length ? o.metrics : undefined,
      media: media(o.attachment_id),
    })),
    multi: Boolean(card.multi),
    blind,
    reasons: Object.fromEntries(['approve', 'reject', 'other']
      .map((key) => [key, [...new Set([...project.reasons[key], ...card.extra_reasons[key]])]])),
    actions,
    can_notify: Boolean(canNotify),
    // 回答の後で、まとめて連絡を頼める
    ...(canNotify ? { can_notify_later: true } : {}),
    expected: card.verdict?.response_id ?? null,
  };
}

// 長い文が多いカードは、収まるまで切る長さを縮める（全文は Web で見られる）
export function cardFor(card, project, options) {
  for (let long = LONG; ; long = Math.floor(long / 2)) {
    const view = build(card, project, options, long);
    if (long < 200 || Buffer.byteLength(JSON.stringify(view)) <= MAX_CARD_BYTES) return view;
  }
}
