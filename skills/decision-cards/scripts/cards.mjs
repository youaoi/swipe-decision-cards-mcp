#!/usr/bin/env node
// スキルの入口。状態を調べ、次にすることを next で返す（SKILL.md を短く保つため、分岐はここに置く）
import { parseArgs } from 'node:util';
import { resolveProject } from './project-name.mjs';
import { LANGUAGES, planSetup, write } from './setup.mjs';

const USAGE = `Usage: node cards.mjs [status] [--dir <folder>]
       node cards.mjs connect [--url <server>]
       node cards.mjs setup [--dir <folder>] [--known <a,b,c>] [--project <name>] [--lang <${LANGUAGES.join('|')}>] [--claude-md] [--write]`;
const DOCS = 'https://github.com/youaoi/swipe-decision-cards-mcp#connect-an-agent';

function status(dir) {
  const now = resolveProject(dir);
  if (now.error) return { ...now, next: `The project name is not settled (${now.error}). Ask the user which name to use, then run setup with --project <name>.` };
  if (now.configured) return { project: now.project, configured: true, next: `Use the card project "${now.project}" exactly. If it is missing on the server, there are no answers to check; create it with update_project under this name only when you make a card.` };
  return {
    project: now.project, configured: false, ...(now.unsure ? { unsure: true } : {}),
    next: `This project does not use cards yet. If the user asked for a card, offer setup once; if they decline, use "${now.project}" for this card only. If the user's global instructions say to use cards, use "${now.project}" and mention setup once in your report. Otherwise do not make cards: ask in chat.`,
  };
}

// 登録の有無は AI の側でしか分からない（設定の置き場が製品ごとに違い、キーも入っている）。サーバーの応答だけを見る
async function connect(url) {
  const { origin, protocol } = new URL(url);
  if (!/^https?:$/.test(protocol)) throw new Error('--url must be http or https');
  let up = false;
  try {
    const res = await fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(3000), redirect: 'error' });
    up = res.ok && (await res.text()).trim() === 'ok';
  } catch {
    // 応答なし
  }
  const meanwhile = 'Until then ask in chat, one question at a time, with the answer you expect. When working alone, collect the questions in your report. Do not run anything that cannot be undone without approval. Setup also works without the connection.';
  return {
    server: origin, up,
    next: up
      ? `The server is running, but this session is not connected. Tell the user to restart the agent if it is already registered, or to register ${origin}/mcp (${DOCS}); if neither helps, the API key may be wrong. Do not look for the key or print it. ${meanwhile}`
      : `No server answers here. Tell the user to start it, or to give its address if it runs elsewhere (then run connect again with --url). ${DOCS} . ${meanwhile}`,
  };
}

function setup(dir, { known, project, lang, 'claude-md': claudeMd, write: apply }) {
  if (apply && !project) throw new Error('--write needs --project <the name the user agreed on>');
  if (lang !== undefined && !LANGUAGES.includes(lang)) throw new Error(`--lang must be one of ${LANGUAGES.join(', ')}`);
  const list = known === undefined ? undefined : known.split(',').map((name) => name.trim()).filter(Boolean);
  const plan = planSetup(dir, { project, known: list, lang, claudeMd });
  if (!plan.ok) return { next: plan.next };
  const { name, near, unsure, writes, byHand, create, guessed } = plan;
  const files = writes.map(({ file, change }) => ({ file, change }));
  const server = create === undefined ? `It is not known whether "${name}" exists on the server; say so. Create it with update_project when you make the first card.`
    : create ? `${files.length ? '' : 'The user already chose this name, so no need to ask again. '}Create it on the server: update_project with only project "${name}". If that fails, say that the project is not created${files.length ? ' although the file is written' : ''}.` : '';
  const hand = byHand.length ? `Propose fixing the name by hand in: ${byHand.join(', ')}.` : '';

  // 書くものがなく、手で直すファイルだけがある
  if (!writes.length && byHand.length) return { project: name, files, ...(create === undefined ? {} : { create_project: create }), next: `${hand} After that, run setup again.` };

  if (apply) {
    write(plan);
    const after = resolveProject(dir);
    const done = after.project === name;
    return { project: name, written: writes.map(({ file }) => file), configured: done, next: [hand, done ? server : 'The name is not readable yet. Show the user the file and fix it.', 'Tell the user what changed. Do not commit unless they ask.'].filter(Boolean).join(' ') };
  }
  if (!writes.length && !byHand.length) return { project: name, files, next: ['Already set up; nothing to write.', server].filter(Boolean).join(' ') };
  const again = `setup --project <name> --write${lang ? ` --lang ${lang}` : ''}${claudeMd ? ' --claude-md' : ''}`;
  return {
    project: name, files, ...(near.length ? { similar: near } : {}), ...(create === undefined ? {} : { create_project: create }),
    next: [
      unsure ? `Ask the user whether "${name}" is right${near.length ? ` or one of the similar projects (${near.join(', ')}) should be used` : ''}. If the name changes, run setup again with --project.` : '',
      'Show the user the name, the files, the exact text and whether a project will be created on the server, and get a yes. The text is public if the repository is.',
      guessed ? `The language could not be told from the files, so the text is in English. If the user writes in another one, run setup again with --lang <${LANGUAGES.join('|')}>.` : '',
      plan.noClaude ? 'There is no CLAUDE.md. If they use Claude Code here, offer --claude-md, which adds one that only imports AGENTS.md.' : '',
      hand, `After the yes, run ${again} (with the same --dir and --known). If nobody is there to answer, write nothing and report this plan.`,
    ].filter(Boolean).join(' '),
  };
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dir: { type: 'string' }, url: { type: 'string' }, known: { type: 'string' }, project: { type: 'string' },
      lang: { type: 'string' }, 'claude-md': { type: 'boolean' }, write: { type: 'boolean' }, help: { type: 'boolean' },
    },
  });
  const [command = 'status'] = positionals;
  const dir = values.dir ?? process.cwd();
  const commands = { status: () => status(dir), connect: () => connect(values.url ?? process.env.CARDS_URL ?? 'http://127.0.0.1:8792'), setup: () => setup(dir, values) };
  const run = Object.hasOwn(commands, command) && commands[command];
  if (values.help || !run || positionals.length > 1) {
    console.log(USAGE);
    process.exitCode = values.help ? 0 : 1;
  } else console.log(JSON.stringify(await run(), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
