// MCP 側の待受口: /mcp（Bearer）、/uploads/<token>、/healthz だけを持つ
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { UserError, fail } from './errors.mjs';
import { limitsFor } from './rules.mjs';
import { searchCards } from './search.mjs';
import { MAX_WAIT_CARDS, createCheck, waitFor, waitQuery } from './wait.mjs';
import { LANGUAGES, translator } from './web/i18n.js';
import { KINDS } from './web/kinds.js';

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const LIST_LIMIT = { default: 50, max: 500 };

// AI 向けの説明は英語に統一する。カードを書く言語は、ルールと get_project で伝える
const reasonsSchema = object({
  approve: { type: 'array', items: { type: 'string' } },
  reject: { type: 'array', items: { type: 'string' } },
  other: { type: 'array', items: { type: 'string' } },
});

const ENGLISH_NAMES = { ja: 'Japanese', en: 'English', 'zh-CN': 'Simplified Chinese', ko: 'Korean' };

const englishRules = (lang) => [
  `Write the card title, question, labels and reasons in ${ENGLISH_NAMES[lang]}.`,
  ...translator('en')('rules.fixed', limitsFor(lang)),
].map((rule) => `- ${rule}`).join('\n');

// 文字数の上限は言語で変わるので、接続のたびに組み立てる
const EMBED_HELP = 'Up to 3 Figma or Canva designs the user can open inside the card. A private Figma file asks the user to log in. Canva can show only designs that are already shared publicly; never change sharing yourself, ask the user. A canva.link short link is accepted but only opens in the app (it cannot be shown inside the card); pass the /view URL to show it. The design can change after approval, so also attach an image of the version to be approved. In blind comparisons the link itself can reveal the source.';

function toolsFor(lang, guarded, waitCommand = false, embeds = false, t3 = false) {
  const limits = limitsFor(lang);
  const cardProperties = {
    asker: str('Fixed name of the asking agent (spell it the same every time)'),
    source: str('Whose report or request this is based on'),
    tag: str('Topic'),
    title: str(`Title (up to ${limits.title} characters)`),
    question: str(`Question (up to ${limits.question} characters). Bullet points are fine; use actual newline characters (JSON \\n, not double-escaped \\\\n) for line breaks. For yesno, word it so that Yes is the expected answer`),
    supplement: str('Extra context, shown in the details sheet. Use actual newline characters (JSON \\n, not double-escaped \\\\n) for line breaks'),
    kind: str('yesno (default: approve/reject one proposal), choice (2-6 short options with a predicted pick), compare (side-by-side image/video/audio/text/proposal comparison; one question per card, reuse tag across related cards), command (approve running one shell command, shown verbatim), number (pick a value in a range), datetime (pick a date and time), rank (order 2-6 options), or diff (review a unified diff, with line comments)', { enum: KINDS }),
    command: str('For command: the exact command, up to 4000 characters. Stored and shown verbatim; after approval run exactly the command returned by get_card'),
    cwd: str('For command: the directory it runs in'),
    diff: str('For diff: unified diff text as printed by git diff, up to 50000 characters and 30 files. Pass it verbatim, without any other text'),
    number: object({
      min: { type: 'number' },
      max: { type: 'number' },
      step: { type: 'number', description: 'Allowed increment, counted from min' },
      unit: str('Unit shown after the value'),
    }, ['min', 'max']),
    datetime: object({
      min: str('Earliest allowed (ISO 8601 with Z or an offset)'),
      max: str('Latest allowed (ISO 8601 with Z or an offset)'),
    }),
    yes_label: str(`What happens on Yes (right swipe), up to ${limits.label} characters`),
    no_label: str(`What happens on No (left swipe), up to ${limits.label} characters. Required except for choice and compare`),
    yes_reason: str(`Why you expect the user to answer Yes (up to ${limits.yesReason} characters). Optional for compare`),
    urgency: str('urgent = notify now / normal = digest / low = no notification', { enum: ['urgent', 'normal', 'low'] }),
    complexity: { type: 'integer', enum: [1, 2, 3], description: '1 = quick 2 = read the supplement 3 = take time' },
    risk: str('high for anything irreversible such as delete, release or charge', { enum: ['normal', 'high'] }),
    blocking: { type: 'boolean', description: 'Whether your work is blocked until this is answered' },
    ...(t3 ? { t3_thread: str('Your T3 Code thread id (the output of `echo $T3CODE_THREAD_ID`; never build it from a folder name or guess it; an id that T3 Code does not know is refused). If set, the user can tell that thread about answers you have not read yet') } : {}),
    due_at: str('Deadline (ISO 8601)'),
    options: {
      type: 'array',
      description: 'Options for choice, compare or rank (2 to 6)',
      items: object({
        value: str('Identifier'),
        label: str('Label'),
        desc: str('Description'),
        detail: str('Full text or proposal for compare (use actual newline characters)'),
        badge: str('Short badge label (e.g. A, B, C), up to 4 characters (compare)'),
        upload_id: str('upload_id from create_upload for the image, video or audio of this option (compare)'),
        ...(embeds ? { embed_url: str('Figma or Canva link shown for this option instead of a file (compare)') } : {}),
        meta: str('Metadata such as model name; hidden while blind is true and card is open (compare)'),
        metrics: { type: 'object', description: 'Map of criterion label to short value (compare)', additionalProperties: { type: 'string' } },
      }, ['value', 'label']),
    },
    multi: { type: 'boolean', description: 'Whether several options can be picked (choice or compare)' },
    predicted: { type: 'array', items: { type: 'string' }, description: 'What you expect the user to pick. choice (required) and compare (optional): option values. rank (required): every option value in order. number (required): one value as a string, e.g. ["5000"]. datetime (required): one ISO 8601 value with Z or an offset. A swipe approves this prediction' },
    blind: { type: 'boolean', description: 'Hide meta and predicted until answered (compare)' },
    match_loudness: { type: 'boolean', description: 'Audio comparison: start with the loudness of the candidates matched (default true). Set false when the difference in volume is what the user should judge (compare)' },
    criteria: { type: 'array', items: { type: 'string' }, description: 'Comparison criteria labels, up to 5 (compare)' },
    references: {
      type: 'array',
      description: 'Up to 2 reference items (baseline image, video, audio or text) for compare',
      items: object({
        label: str('Reference label'),
        upload_id: str('upload_id from create_upload for the reference image, video or audio'),
        ...(embeds ? { embed_url: str('Figma or Canva link shown as this reference instead of a file') } : {}),
        text: str('Reference text for diff comparison (use actual newline characters)'),
      }, ['label']),
    },
    focus_box: object({
      x: { type: 'number', description: 'Left offset (0 to 1)' },
      y: { type: 'number', description: 'Top offset (0 to 1)' },
      w: { type: 'number', description: 'Width (0 to 1)' },
      h: { type: 'number', description: 'Height (0 to 1)' },
      label: str('Optional label for the cropped focus area (focus_box applies to images only)'),
    }, ['x', 'y', 'w', 'h']),
    extra_reasons: { ...reasonsSchema, description: 'Reason choices for this card only (3 in total at most)' },
    ...(embeds ? {
      embeds: {
        type: 'array',
        description: EMBED_HELP,
        items: object({ url: str('Figma (design, file, proto, board, slides, deck) or Canva (view or watch) https link'), label: str('Name shown to the user') }, ['url']),
      },
    } : {}),
  };
  const attachmentsSchema = {
    type: 'array',
    description: 'Files sent with create_upload',
    items: object({ upload_id: str('upload_id from create_upload'), caption: str('Caption') }, ['upload_id']),
  };

  // 認証が有効なら、安全に関わる変更は人の承認を待つ
  const approval = guarded
    ? ' Changes to paused, notifications, card_guidelines, quiet hours and enabling swipe approval are not applied at once: the user approves them on the web screen (pending_approval). Check each card_id with get_card.'
    : '';

  return [
    {
      name: 'get_project',
      description: 'Read a project\'s guidelines (card_guidelines), guidelines_rev, the card language, rules and length limits. Always call it before create_card. Omit project to list projects.',
      inputSchema: object({ project: str('Project identifier') }),
    },
    {
      name: 'update_project',
      description: `Create or change a project: visibility, notifications, color, guidelines, reason choices and so on. Only the given fields change.${approval}`,
      inputSchema: object({
        project: str('Identifier (lowercase letters, digits, hyphens). Use the name written in the instruction file of the project if there is one'),
        name: str('Display name'),
        emoji: str('Icon: a single character (any emoji or letter)'),
        color: str('Accent color #rrggbb (avoid green, red, blue and orange, which mean answers)'),
        card_guidelines: str('How to write cards for this project'),
        reasons: reasonsSchema,
        digest_minutes: { type: 'integer', description: 'Interval for digest notifications of normal cards (minutes, 5 to 1440). Projects follow the global interval by default; 0 goes back to it (digest_offset too)' },
        digest_offset: { type: 'integer', description: 'Minute past the hour to align digests to (0 to 59). Setting it stops following the global interval' },
        notify_normal: { type: 'boolean', description: 'Notify normal cards (default true). Change only when the user asks' },
        notify_urgent: { type: 'boolean', description: 'Notify urgent cards (default true). Change only when the user asks' },
        paused: { type: 'boolean', description: 'Pause: hide from the screen and stop notifications (default false). Change only when the user asks' },
        position: { type: 'integer', description: 'Display order (1 is first)' },
        allow_swipe_high_risk: { type: 'boolean', description: 'Allow swipe approval of high-risk cards (default false). Set true only when the user asks' },
        ...(waitCommand ? { wait_command: { type: 'boolean', description: 'Return wait_command from create_card for this project (default true; the global setting must be on too). Change only when the user asks' } } : {}),
      }, ['project']),
    },
    {
      name: 'get_settings',
      description: 'All settings: global settings (quiet hours, digest interval, language), every project, and what the server allows.',
      inputSchema: object({}),
    },
    {
      name: 'update_settings',
      description: `Change global settings. normal notifications wait until quiet hours end (urgent ones are sent). Use only when the user asks.${approval}`,
      inputSchema: object({
        quiet_start: str('Start of quiet hours (HH:MM). To turn off, send empty strings for both'),
        quiet_end: str('End of quiet hours (HH:MM)'),
        digest_minutes: { type: 'integer', description: 'Interval for digest notifications of normal cards, for projects that follow the global one (minutes, 5 to 1440, default 30)' },
        digest_offset: { type: 'integer', description: 'Minute past the hour to align digests to (0 to 59, default 0)' },
        language: str('Display language. Empty string follows the server default', { enum: ['', ...Object.keys(LANGUAGES)] }),
        notify_idle: { type: 'boolean', description: 'When an agent waits with --idle, send the pending notifications of those cards right away (default false). Change only when the user asks' },
        ...(waitCommand ? { wait_command: { type: 'boolean', description: 'Return wait_command from create_card (default true). false turns it off for every project. Change only when the user asks' } } : {}),
      }),
    },
    {
      name: 'create_upload',
      description: 'Make a one-time URL to attach an image, video, audio (wav, mp3, m4a, ogg) or file. In a compare card the user can view images and videos side by side or with a slider (videos play in sync), and listen to audio as waveforms. Video should be H.264 MP4 (yuv420p); for audio prefer m4a, mp3 or wav (older iPhones cannot play ogg). Limits: image 20 MB, video 95 MB, audio and other files 50 MB. Send it with the returned curl, then pass upload_id in attachments of create_card — or in options[].upload_id / references[].upload_id for kind "compare" (attached automatically, up to 12).',
      inputSchema: object({ project: str('Project'), filename: str('File name with extension') }, ['project', 'filename']),
    },
    {
      name: 'create_card',
      description: `Create a card for the user to decide.${waitCommand ? ' If the result has wait_command, run it in the background: it ends when the card is answered, then read the answer with get_card (exit 0 no longer waiting, 2 time limit passed so run it again, 1 error). When you have nothing else to do until the answer, add --idle to that command (run it again with --idle if it is already running).' : ''}\n${englishRules(lang)}`,
      inputSchema: object({
        project: str('Project'),
        guidelines_rev: { type: 'integer', description: 'The revision read with get_project' },
        ...cardProperties,
        attachments: attachmentsSchema,
      }, ['project', 'guidelines_rev', 'asker', 'title', 'question']),
    },
    {
      name: 'create_cards',
      description: `Create 1 to ${MAX_CREATE_CARDS} cards at once: all of them are created, or none. The rules and limits of create_card apply to each card.${waitCommand ? ' wait_command in the result waits for all of the created cards.' : ''}`,
      inputSchema: object({
        project: str('Project'),
        guidelines_rev: { type: 'integer', description: 'The revision read with get_project' },
        asker: str('asker of every card (a card may override it)'),
        tag: str('tag of every card (a card may override it)'),
        cards: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_CREATE_CARDS,
          description: 'Each item takes the same fields as create_card, except project and guidelines_rev',
          items: { type: 'object' },
        },
      }, ['project', 'guidelines_rev', 'cards']),
    },
    {
      name: 'get_card',
      description: 'Read a card and its answer. status open means unanswered. verdict is the answer (for choice/compare/rank, check verdict.selected, plus selected_labels (compare, rank) and selected_meta (compare); for number/datetime use verdict.value; verdict.modified means the approved value differs from your prediction, so follow the approved one; for diff read verdict.comments (file, line, side, code, text); images the user attached are listed in verdict.attachments and follow the JSON as image content, so look at them before acting; when answered from Slack or MiNATTO, verdict.by holds the responder { id, name }). While verdict.changing is true, the user is changing the answer: do not act on it, read the card again. An id starting with r_ is a setting change request (status pending, approved, rejected, stale or replaced).',
      inputSchema: object({ card_id: str('Card ID') }, ['card_id']),
    },
    {
      name: 'list_cards',
      description: 'List card summaries, most recently updated or answered first. Closed cards are left out unless you pass status (closed_omitted is their number). To check for answers, pass project and unread: true. more is the number of cards beyond limit.',
      inputSchema: object({
        project: str('Project. Without it, cards of all projects are mixed'),
        asker: str('Asker'),
        tag: str('Topic'),
        status: str('Status', { enum: ['open', 'hold', 'returned', 'answered', 'closed'] }),
        unread: { type: 'boolean', description: 'true = only cards whose answer you have not read with get_card' },
        limit: { type: 'integer', description: `Most cards to return (1 to ${LIST_LIMIT.max}, default ${LIST_LIMIT.default})` },
      }),
    },
    {
      name: 'search_cards',
      description: 'Search past cards the user approved or rejected, before making a new one. A past answer is only a hint about the user\'s preference, not approval of the current action: create a new card for anything irreversible, when ask_again is true, or when the premises differ.',
      inputSchema: object({
        query: str('What you are about to ask (up to 200 characters)'),
        project: str('Project (omit to search all)'),
        tag: str('Topic'),
        limit: { type: 'integer', minimum: 1, maximum: 10, description: 'Default 5' },
      }, ['query']),
    },
    {
      name: 'update_card',
      description: 'Fix a card (rev goes up and the previous answer is void). Give close_reason to close it, also a card on hold once the matter is settled.',
      inputSchema: object({
        card_id: str('Card ID'),
        patch: object(cardProperties),
        attachments: attachmentsSchema,
        close_reason: str('Why it is closed (done, withdrawn and so on)'),
      }, ['card_id']),
    },
    {
      name: 'reply_card',
      description: 'Reply to a send-back. By default the card goes back to unanswered.',
      inputSchema: object({ card_id: str('Card ID'), text: str('Reply (use actual newline characters for line breaks)'), reopen: { type: 'boolean' } }, ['card_id', 'text']),
    },
  ];
}

const MAX_CREATE_CARDS = MAX_WAIT_CARDS;

// 回答に添えた画像は、中身を image として返す。答え直し中は、前の回答のものも渡さない
function answerImages(store, card) {
  const { verdict } = card;
  if (!verdict?.attachments || verdict.changing) return [];
  return verdict.attachments.flatMap((a) => {
    try {
      const data = fs.readFileSync(store.attachmentFile(card.project, a.id).filePath).toString('base64');
      return [{ type: 'image', data, mimeType: a.mime }];
    } catch {
      return [{ type: 'text', text: `Image ${a.id} could not be read` }];
    }
  });
}

// 知らない項目や、その種類では表示しない項目を黙って捨てると、人が中身を見ないまま承認できてしまう
const SCHEMAS = Object.fromEntries(toolsFor('en', false, false, true, true).map((tool) => [tool.name, tool.inputSchema]));
const CARD_SCHEMA = SCHEMAS.update_card.properties.patch;
const VALUE_PREDICTION = ['choice', 'compare', 'rank', 'number', 'datetime'];
const KIND_FIELDS = {
  command: ['command'], cwd: ['command'], diff: ['diff'], number: ['number'], datetime: ['datetime'],
  options: ['choice', 'compare', 'rank'], predicted: VALUE_PREDICTION, multi: ['choice', 'compare'],
  blind: ['compare'], match_loudness: ['compare'], criteria: ['compare'], references: ['compare'], focus_box: ['compare'],
};
const COMPARE_OPTION_FIELDS = ['detail', 'badge', 'upload_id', 'attachment_id', 'meta', 'metrics', 'embed_url'];

// カードに書かれた埋め込みのリンク
const embedUrls = (card) => (isObject(card) ? [card.embeds, card.options, card.references]
  .flatMap((list) => (Array.isArray(list) ? list : []))
  .flatMap((item) => [item?.url, item?.embed_url].filter(given)) : []);

// 埋め込みは、起動オプションがないと使えない。使おうとした呼び出しは、理由をつけて断る。
// 有効だったときに保存したリンクは、そのまま送り返せる
function usesEmbeds(args, stored) {
  const kept = new Set(embedUrls(stored));
  return isObject(args) && [args, args.patch, ...(Array.isArray(args.cards) ? args.cards : [])]
    .some((card) => embedUrls(card).some((url) => !kept.has(url)));
}
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
// 既定値を埋めて送る呼び出しは通す
const given = (value) => value !== undefined && value !== null && value !== '' && value !== false
  && !(typeof value === 'object' && !Object.keys(value).length);
// 既定値が true の項目は、false が指定にあたる
const DEFAULT_TRUE = new Set(['match_loudness']);

// 知らせる先の指定があるか（起動オプションがないときは、受け付けない）
const usesT3 = (args) => [args, args?.patch, ...(Array.isArray(args?.cards) ? args.cards : [])]
  .some((item) => isObject(item) && item.t3_thread !== undefined && item.t3_thread !== null && item.t3_thread !== '');

// additionalProperties: false の入れ子を、スキーマに沿って調べる
function checkUnknown(schema, value, prefix = '') {
  if (schema.type === 'array' && Array.isArray(value)) {
    value.forEach((item) => checkUnknown(schema.items, item, prefix));
  }
  if (schema.type !== 'object' || schema.additionalProperties !== false || !isObject(value)) return;
  for (const [name, item] of Object.entries(value)) {
    if (!given(item)) continue;
    // attachment_id は、保存された形の options をそのまま送り返す場合のもの
    if (Object.hasOwn(schema.properties, name)) checkUnknown(schema.properties[name], item, `${prefix}${name}.`);
    else if (name !== 'attachment_id') fail('error.unknownField', { name: `${prefix}${name}` });
  }
}

function checkKind(input, kind) {
  for (const [name, value] of Object.entries(input)) {
    const set = DEFAULT_TRUE.has(name) ? value !== undefined && value !== null && value !== true : given(value);
    if (set && Object.hasOwn(KIND_FIELDS, name) && !KIND_FIELDS[name].includes(kind)) {
      fail('error.fieldKind', { name, kind: KIND_FIELDS[name].join(' / ') });
    }
  }
  if (kind === 'compare' || !Array.isArray(input.options)) return;
  for (const option of input.options) {
    const name = COMPARE_OPTION_FIELDS.find((key) => isObject(option) && given(option[key]));
    if (name) fail('error.fieldKind', { name: `options.${name}`, kind: 'compare' });
  }
}

const summary = (c) => ({
  card_id: c.id, project: c.project, asker: c.asker, title: c.title, status: c.status, rev: c.rev,
  urgency: c.urgency, ...(c.receipt?.unread ? { unread: true } : {}), verdict: c.verdict && { approved: c.verdict.approved, decision: c.verdict.decision, has_conditions: c.verdict.has_conditions, modified: c.verdict.modified, changing: c.verdict.changing },
});

// changes があれば（認証が有効なら）、安全に関わる設定の変更は承認待ちにする
export function createToolHandler({ store, notifier, changes, webUrl, serverInfo, dataId, needsDevice = () => false, sharedToSlack = () => false, sharedToMinatto = () => false, waitCommand = null, embeds = false, t3 = false, threadMissing = null }) {
  const cardUrl = (id) => (webUrl ? `${webUrl}/#card=${id}` : undefined);
  const t = (key, params) => translator(store.language())(key, params);
  // カードを書く言語、その言語の固定ルールと文字数の上限
  // 起動オプションに加えて、全体とプロジェクトの両方の設定がオンのときだけ、wait_command を返す
  const returnsWaitCommand = (project) => Boolean(waitCommand) && store.getSettings().wait_command && store.getProject(project).wait_command;
  const writing = (project) => {
    const code = store.language();
    const limits = limitsFor(code);
    return {
      language: { code, name: LANGUAGES[code] },
      fixed_rules: [t('rules.writeIn'), ...t('rules.fixed', limits), ...(embeds ? [t('rules.embeds')] : []), ...(t3 ? [t('rules.t3Thread')] : []), ...(returnsWaitCommand(project) ? [t('rules.waitCommand')] : [])],
      limits: { title: limits.title, question: limits.question, label: limits.label, yes_reason: limits.yesReason },
    };
  };
  const waiting = (requests) => {
    if (!requests.length) return {};
    void notifier.flush();
    return {
      pending_approval: requests.map(({ id, field, before, after, status }) => ({ card_id: id, field, before, after, status })),
      note: t('notice.pendingApproval'),
      url: webUrl ? `${webUrl}/#requests` : undefined,
    };
  };
  // 端末がまだないと、ユーザーは回答できない。登録は受け付けて、AI から案内してもらう（コードは渡さない）
  const setup = () => (needsDevice() ? { setup_notice: t('notice.noDevice') } : {});
  // 作ったカードを通知して、戻り値の形にする
  const announce = (cards) => cards.map((card) => {
    notifier.schedule(card);
    return { card_id: card.id, rev: card.rev, status: card.status, url: cardUrl(card.id) };
  });
  // 作成の戻り値に付けるもの。まとめて作るカードは、同じプロジェクト
  const afterCreate = (cards) => ({
    notice: store.getProject(cards[0].project).paused ? t('notice.pausedProject') : undefined,
    ...(returnsWaitCommand(cards[0].project) ? { wait_command: waitCommand(cards.map((card) => card.id)) } : {}),
    ...setup(),
  });
  // 存在しないスレッド ID を保存すると、通知が届かないまま気づけないので、保存する前に確かめる。
  // threads はカードごとの t3_thread。確かめるものがなければ、そのまま save を呼ぶ
  const withThreads = (threads, save, at = false) => {
    const ids = threads.map((id) => (typeof id === 'string' ? id.trim() : ''));
    if (!threadMissing || !ids.some(Boolean)) return save();
    const unique = [...new Set(ids.filter(Boolean))];
    return Promise.all(unique.map(async (id) => ((await threadMissing(id)) ? id : null))).then((missing) => {
      const bad = ids.findIndex((id) => id && missing.includes(id));
      if (bad >= 0) {
        try {
          fail('error.t3UnknownThread');
        } catch (error) {
          if (at) error.cardAt = bad + 1;
          throw error;
        }
      }
      return save();
    });
  };

  const handlers = {
    get_project: ({ project }) => (project
      ? {
        project: store.getProject(project),
        ...writing(project),
        ...(sharedToSlack(project) ? { slack_notice: t('notice.slackShared') } : {}),
        ...(sharedToMinatto(project) ? { minatto_notice: t('notice.minattoShared') } : {}),
        ...setup(),
      }
      : { projects: store.listProjects().map(({ slug, name, emoji, guidelines_rev, paused }) => ({ project: slug, name, emoji, guidelines_rev, paused })), ...setup() }),
    update_project: (args) => {
      const { project, requests } = changes ? changes.updateProject(args) : { project: store.updateProject(args), requests: [] };
      if (args.digest_minutes !== undefined || args.digest_offset !== undefined) notifier.reschedule(project.slug);
      return { project, ...waiting(requests), ...setup() };
    },
    get_settings: () => ({ settings: store.getSettings(), server: { ...serverInfo, data_id: dataId }, projects: store.listProjects() }),
    update_settings: (args) => {
      const { settings, requests } = changes ? changes.updateSettings(args) : { settings: store.updateSettings(args), requests: [] };
      notifier.reschedule(undefined, { digest: args.digest_minutes !== undefined || args.digest_offset !== undefined });
      return { settings, ...waiting(requests) };
    },
    create_upload: (args, { baseUrl }) => {
      if (!baseUrl) fail('error.host');
      const { token, ...upload } = store.createUpload(args);
      const url = `${baseUrl}/uploads/${token}`;
      return { ...upload, upload_url: url, curl: `curl -fsS -T <FILE> '${url}'`, expires_in_seconds: 600 };
    },
    create_card: (args) => {
      if (!t3 && usesT3(args)) fail('error.t3Disabled');
      if (!embeds && usesEmbeds(args)) fail('error.embedsDisabled');
      checkUnknown(SCHEMAS.create_card, args);
      checkKind(args, args.kind || 'yesno');
      return withThreads([args.t3_thread], () => {
        const card = store.createCard(args);
        return { ...announce([card])[0], ...afterCreate([card]) };
      });
    },
    create_cards: (args) => {
      if (!t3 && usesT3(args)) fail('error.t3Disabled');
      if (!embeds && usesEmbeds(args)) fail('error.embedsDisabled');
      checkUnknown(SCHEMAS.create_cards, args);
      const { project, guidelines_rev, asker, tag, cards } = args;
      if (!Array.isArray(cards) || !cards.length || cards.length > MAX_CREATE_CARDS || !cards.every(isObject)) {
        fail('error.cards', { max: MAX_CREATE_CARDS });
      }
      cards.forEach((card, i) => {
        try {
          checkUnknown(SCHEMAS.create_card, card);
          checkKind(card, card.kind || 'yesno');
          // カードごとの project と guidelines_rev は使わないので、違う指定は拒否する
          const outside = Object.entries({ project, guidelines_rev })
            .find(([name, value]) => given(card[name]) && card[name] !== value);
          if (outside) fail('error.cardOutside', { name: outside[0] });
        } catch (error) {
          error.cardAt = i + 1;
          throw error;
        }
      });
      return withThreads(cards.map((card) => card.t3_thread), () => {
        const created = store.createCards(cards.map((card) => (
          { ...card, asker: card.asker ?? asker, tag: card.tag ?? tag, project, guidelines_rev })));
        return { cards: announce(created), ...afterCreate(created) };
      }, true);
    },
    get_card: ({ card_id }) => {
      if (changes && String(card_id).startsWith('r_')) return changes.get(card_id);
      const { receipt, ...card } = store.getCard(card_id);
      // AI が回答の中身を受け取ったことを残す。答え直し中のものは、まだ受け取っていない
      if (card.verdict && !card.verdict.changing) store.markRead(card.id, card.verdict.response_id);
      return card;
    },
    list_cards: (args) => {
      // 条件の名前を間違えたときに、全件を返さない
      checkUnknown(SCHEMAS.list_cards, args);
      const limit = args.limit ?? LIST_LIMIT.default;
      if (!Number.isInteger(limit) || limit < 1 || limit > LIST_LIMIT.max) fail('error.integer', { name: 'limit', min: 1, max: LIST_LIMIT.max });
      const found = store.listCards(args).filter((c) => (!args.tag || c.tag === args.tag) && (args.unread !== true || c.receipt?.unread));
      // 閉じたカードは増え続けるので、求められたときだけ返し、ほかは枚数だけ伝える
      const cards = args.status || args.unread === true ? found : found.filter((c) => c.status !== 'closed');
      const omitted = found.length - cards.length;
      const more = cards.length - limit;
      // 回答しても updated_at は変わらないので、回答の時刻も見る
      const latest = (c) => (c.verdict?.answered_at > c.updated_at ? c.verdict.answered_at : c.updated_at);
      cards.sort((a, b) => latest(b).localeCompare(latest(a)));
      return { cards: cards.slice(0, limit).map(summary), ...(more > 0 ? { more } : {}), ...(omitted ? { closed_omitted: omitted } : {}) };
    },
    search_cards: (args) => searchCards(store, args),
    update_card: (args) => {
      checkUnknown(SCHEMAS.update_card, args);
      const { patch, close_reason: closing } = args;
      // 保存してある値をそのまま送り返すのは、変更ではない
      if (!t3 && closing === undefined && usesT3(args) && patch?.t3_thread !== store.getCard(args.card_id).t3_thread) fail('error.t3Disabled');
      if (!embeds && closing === undefined && usesEmbeds(args, store.getCard(args.card_id))) fail('error.embedsDisabled');
      if (closing === undefined && isObject(patch)) checkKind(patch, patch.kind || store.getCard(args.card_id).kind);
      const thread = closing === undefined && patch?.t3_thread;
      const changed = thread && thread !== store.getCard(args.card_id).t3_thread;
      return withThreads([changed ? thread : undefined], () => {
        const card = store.updateCard(args);
        if (card.status === 'open') notifier.schedule(card);
        return { card_id: card.id, rev: card.rev, status: card.status };
      });
    },
    reply_card: (args) => {
      const card = store.replyCard(args);
      if (card.status === 'open') notifier.schedule(card);
      return { card_id: card.id, rev: card.rev, status: card.status };
    },
  };

  return (name, args = {}, context = {}) => {
    const handler = handlers[name];
    if (!handler) fail('error.unknownTool', { name }, 404);
    return handler(args, context);
  };
}

// API キーは1行に1つ。`#` で始まる行はコメント
export const readKeys = (file) =>
  fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

function createKeyVerifier(apiKeyFile) {
  let cached = { stamp: '', keys: [] };
  return (header) => {
    const match = String(header || '').match(/^Bearer\s+(\S+)\s*$/i);
    if (!match) return false;
    const token = Buffer.from(match[1]);
    try {
      // 書き換えられたときだけ読み直す
      const { mtimeMs, ctimeMs, size, ino } = fs.statSync(apiKeyFile);
      const stamp = `${mtimeMs}:${ctimeMs}:${size}:${ino}`;
      if (stamp !== cached.stamp) cached = { stamp, keys: readKeys(apiKeyFile) };
    } catch {
      return false;
    }
    return cached.keys.some((key) => {
      const candidate = Buffer.from(key);
      return candidate.length === token.length && crypto.timingSafeEqual(candidate, token);
    });
  };
}

async function receiveUpload(req, store, token) {
  const upload = store.claimUpload(token);
  let size = 0;
  const limit = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      callback(size > upload.maxBytes ? new UserError('error.fileTooLarge', { max: upload.maxBytes }, 413) : null, chunk);
    },
  });
  try {
    await pipeline(req, limit, fs.createWriteStream(upload.filePath, { mode: 0o600 }));
  } catch (error) {
    fs.rmSync(upload.filePath, { force: true });
    throw error;
  }
  if (!size) {
    fs.rmSync(upload.filePath, { force: true });
    fail('error.emptyFile');
  }
  store.finishUpload(upload.id, size);
  return { upload_id: upload.id, size };
}

const WAIT_HOLD_SECONDS = 25;
const MAX_WAIT_HOLD_SECONDS = 55; // プロキシの時間切れより短くする
const MAX_CONCURRENT_WAITS = 50; // 保留中の応答は、毎秒データを調べるので、全体で制限する

// GET /wait：回答が付くまで応答を保留する。回答は作れない（idle=1 は通知の予定を早める）
async function serveWait(req, res, store, params) {
  const hold = params.has('hold') ? Number(params.get('hold') || NaN) : WAIT_HOLD_SECONDS;
  if (!Number.isInteger(hold) || hold < 0 || hold > MAX_WAIT_HOLD_SECONDS) {
    fail('error.integer', { name: 'hold', min: 0, max: MAX_WAIT_HOLD_SECONDS });
  }
  const query = waitQuery({
    cardIds: params.getAll('card'),
    mode: params.get('mode') ?? undefined,
    project: params.get('project') ?? undefined,
    since: params.get('since') ?? undefined,
    idle: params.get('idle') === '1',
  });
  // 指定がなければ、この要求を受けた後の回答を待つ
  if (query.project !== undefined) query.since ??= store.now();
  const check = createCheck(store, query);
  // 知らないカードは check で断るので、その後で早める
  if (query.idle) {
    check();
    store.markIdle(query.cardIds);
  }
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  const result = await waitFor({
    // 接続が切れた後は、閉じたかもしれない store に触れない
    check: () => (req.socket.destroyed ? { done: true } : check()),
    timeoutMs: hold * 1000,
    intervalMs: 1000,
    signal: abort.signal,
  });
  if (!req.socket.destroyed) sendJson(res, 200, result);
}

const sendJson = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
};

// クライアントに渡すアップロード URL の起点
export function baseUrlFrom(headers, publicUrl) {
  if (publicUrl) return publicUrl;
  const host = String(headers.host || '');
  // curl の例にそのまま入るので、ホスト名とポート以外の文字は通さない
  if (!/^([a-z0-9._-]+|\[[0-9a-f:.]+\])(:\d+)?$/i.test(host)) return null;
  const local = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host);
  return `${local ? 'http' : 'https'}://${host}`;
}

export function createMcpHttpServer({ store, notifier, changes, serverInfo, apiKeyFile, webUrl, publicMcpUrl, needsDevice, sharedToSlack, sharedToMinatto, waitCommand, version, dataId, embeds = false, t3 = false, threadMissing = null, log = console.error }) {
  const verify = createKeyVerifier(apiKeyFile);
  const handle = createToolHandler({ store, notifier, changes, webUrl, serverInfo, dataId, needsDevice, sharedToSlack, sharedToMinatto, waitCommand, embeds, t3, threadMissing });

  function createServer() {
    const server = new Server(
      { name: 'swipe-decision-cards', version },
      {
        capabilities: { tools: {} },
        instructions: `Use decision cards when the user asks for them or when the project's or user's instruction file (AGENTS.md, CLAUDE.md and so on) says so; otherwise ask in chat. Where they are in use and you need a decision from the user, make a decision card instead of waiting in chat. Use the card project name written in the instruction file exactly, even if the folder or worktree has another name; do not create a project under a different name. Read the guidelines with get_project first. Keep working on other things while you wait. Before asking, you can look up similar past answers with search_cards (they are not approval of the current action). Choose kind by decision shape: "yesno" (default) to approve/reject one proposal, "choice" for 2-6 short options, or "compare" (one question per card; give related cards the same tag to group them) when the user needs to compare images, videos, audio, text diffs, or multiple detailed proposals side by side.\n${englishRules(store.language())}`,
      },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolsFor(store.language(), Boolean(changes), Boolean(waitCommand), embeds, t3) }));
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      try {
        const result = await handle(request.params.name, request.params.arguments, {
          baseUrl: baseUrlFrom(extra.requestInfo?.headers ?? {}, publicMcpUrl),
        });
        const content = [{ type: 'text', text: JSON.stringify(result, null, 2) }];
        if (request.params.name === 'get_card') content.push(...answerImages(store, result));
        return { content };
      } catch (error) {
        if (!(error instanceof UserError)) log(`[swipe-decision-cards] ${request.params.name}: ${error.stack}`);
        const t = translator(store.language());
        const message = t(...(error instanceof UserError ? [error.key, error.params] : ['error.internal']));
        return {
          isError: true,
          content: [{ type: 'text', text: error.cardAt ? t('error.cardAt', { n: error.cardAt, message }) : message }],
        };
      }
    });
    return server;
  }

  // セッションごとにトランスポートを持つ Streamable HTTP
  const sessions = new Map();
  const sweeper = setInterval(() => {
    for (const [id, entry] of sessions) {
      if (Date.now() - entry.lastAccess > 30 * 60_000) {
        sessions.delete(id);
        void entry.transport.close().catch(() => {});
      }
    }
  }, 60_000);
  sweeper.unref();

  let waiting = 0;

  async function onRequest(req, res) {
    const { pathname, searchParams } = new URL(req.url || '/', 'http://localhost');
    if (req.method === 'GET' && pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('ok');
    }
    const upload = pathname.match(/^\/uploads\/([a-f0-9]{48})$/);
    if (upload && req.method === 'PUT') return sendJson(res, 201, await receiveUpload(req, store, upload[1]));
    if (pathname !== '/mcp' && pathname !== '/wait') return sendJson(res, 404, { error: 'Not Found' });
    if (!verify(req.headers.authorization)) return sendJson(res, 401, { error: 'Unauthorized' });
    if (pathname === '/wait') {
      if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method Not Allowed' });
      res.setHeader('cache-control', 'no-store');
      if (waiting >= MAX_CONCURRENT_WAITS) return sendJson(res, 429, { error: 'Too Many Requests' });
      waiting += 1;
      try {
        return await serveWait(req, res, store, searchParams);
      } finally {
        waiting -= 1;
      }
    }

    const sid = req.headers['mcp-session-id'];
    if (sid) {
      const entry = sessions.get(sid);
      if (!entry) return sendJson(res, 404, { jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null });
      entry.lastAccess = Date.now();
      return entry.transport.handleRequest(req, res);
    }
    if (req.method !== 'POST') return sendJson(res, 400, { error: 'mcp-session-id header is required' });

    const server = createServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (id) => sessions.set(id, { transport, lastAccess: Date.now() }),
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    await server.connect(transport);
    return transport.handleRequest(req, res);
  }

  const httpServer = http.createServer((req, res) => {
    onRequest(req, res).catch((error) => {
      if (!(error instanceof UserError)) log(`[swipe-decision-cards] MCP: ${error.stack}`);
      if (!res.headersSent) {
        sendJson(res, error.status ?? 500, {
          error: error instanceof UserError ? translator(store.language())(error.key, error.params) : 'Internal server error',
        });
      }
    });
  });
  httpServer.on('close', () => clearInterval(sweeper));
  return httpServer;
}
