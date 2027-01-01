// 指示ファイルに書き込む計画を作り、了承の後で書き込む
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BLOCK, NAME, NAME_LINE, resolveProject } from './project-name.mjs';

const START = '<!-- decision-cards:start -->';
const END = '<!-- decision-cards:end -->';

// どの言語も「名前: `my-app`」の行を持つ（NAME_LINE が読む）
const TEXT = {
  en: (name) => `## Decision cards (swipe-decision-cards MCP)

- Card project: \`${name}\`. Use this name in every folder and worktree
- When you need my decision, make a card with the \`decision-cards\` skill (without it, follow the MCP server) instead of waiting in chat
- Before anything that cannot be undone (delete, publish, charge, send outside), make a \`risk: high\` card and wait for approval
- Between tasks and on resume, check this project's answers (\`list_cards\`, \`unread: true\`)
- If I will answer right away in chat, or MCP is unavailable, ask in chat. Never skip the approval`,
  ja: (name) => `## 判断カード（swipe-decision-cards MCP）

- カードのプロジェクト名: \`${name}\`。フォルダやワークツリーの名前が違っても、この名前を使う
- 判断が必要なら、チャットで待たずに、スキル \`decision-cards\`（なければ MCP の説明）に従ってカードを作る
- 元に戻せない操作（削除、公開、課金、外部への送信）は、\`risk: high\` のカードが承認されるまで実行しない
- 作業の区切りと再開時に、このプロジェクトの回答を確認する（\`list_cards\` の \`unread: true\`）
- 会話ですぐ答えが返るときと MCP が使えないときは、チャットで聞く。承認は省略しない`,
  'zh-CN': (name) => `## 决策卡片（swipe-decision-cards MCP）

- 卡片的项目名: \`${name}\`。文件夹或工作树名称不同时也使用它
- 需要我决定时，不要在对话中等待，按技能 \`decision-cards\`（没有则按 MCP 服务器说明）建卡
- 无法撤销的操作（删除、发布、付费、对外发送），在 \`risk: high\` 卡片获批前不执行
- 任务间隙和重新开始时，查看本项目的回答（\`list_cards\` 的 \`unread: true\`）
- 对话中能马上回答或 MCP 不可用时，在对话里询问。不要省略批准`,
  ko: (name) => `## 결정 카드 (swipe-decision-cards MCP)

- 카드의 프로젝트 이름: \`${name}\`. 폴더나 워크트리 이름이 달라도 이 이름을 사용한다
- 판단이 필요하면 채팅에서 기다리지 말고 스킬 \`decision-cards\`(없으면 MCP 서버의 설명)에 따라 카드를 만든다
- 되돌릴 수 없는 작업(삭제, 공개, 과금, 외부 전송)은 \`risk: high\` 카드가 승인될 때까지 실행하지 않는다
- 작업 단락과 재개 때 이 프로젝트의 답변을 확인한다(\`list_cards\`의 \`unread: true\`)
- 채팅에서 바로 답할 수 있을 때와 MCP를 쓸 수 없을 때는 채팅으로 묻는다. 승인은 생략하지 않는다`,
};
export const LANGUAGES = Object.keys(TEXT);

export function block(name, lang) {
  return `${START}\n${TEXT[lang](name)}\n${END}\n`;
}

const read = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
};

function languageOf(text) {
  if (/[ぁ-んァ-ヶ]/.test(text)) return 'ja';
  if (/[가-힣]/.test(text)) return 'ko';
  if (/\p{Script=Han}/u.test(text)) return 'zh-CN';
  return /[A-Za-z]{2}/.test(text) ? 'en' : null;
}

// 全プロジェクトに効くファイルには書かない。リンクをたどった先も確かめる
function checkTarget(root, file) {
  const link = fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink();
  // リンク先がまだないと、書き込みが外に新しいファイルを作ってしまう
  if (link && !fs.existsSync(file)) throw new Error(`${file} is a broken link. Fix it first`);
  const real = link ? fs.realpathSync(file) : file;
  const home = fs.realpathSync(os.homedir());
  const outside = path.relative(root, real);
  if (outside.startsWith('..') || path.isAbsolute(outside)) throw new Error(`${file} links to a file outside the project. Write it by hand`);
  if ([home, ...['.claude', '.codex', '.gemini', '.copilot'].map((name) => path.join(home, name))].includes(root)) {
    throw new Error('This folder holds global instruction files. Run the setup in a project folder');
  }
}

const imports = (text, name) => text !== null && new RegExp(`^\\s*@(\\./)?${name.replace('.', '\\.')}\\s*$`, 'm').test(text);

function chooseFiles(root) {
  const agents = path.join(root, 'AGENTS.md');
  const claude = path.join(root, 'CLAUDE.md');
  const [a, c] = [read(agents), read(claude)];
  if (a === null && c === null) return { targets: [agents], pointer: claude };
  if (a === null) return { targets: [claude] };
  if (c === null) return { targets: [agents], noClaude: true };
  if (fs.realpathSync(agents) === fs.realpathSync(claude) || imports(c, 'AGENTS.md')) return { targets: [agents] };
  if (imports(a, 'CLAUDE.md')) return { targets: [claude] };
  return { targets: [agents, claude] };
}

const plain = (name) => name.replaceAll('-', '');
const similar = (name, known) => known.filter((other) => other !== name
  && (other.startsWith(`${name}-`) || name.startsWith(`${other}-`) || plain(other) === plain(name)));

// known は get_project の一覧。渡されなければ、サーバー側のことは何も言わない
export function planSetup(dir, { project, known, lang, claudeMd = false } = {}) {
  const now = resolveProject(dir);
  const name = project ?? now.project;
  if (!name || !NAME.test(name)) {
    return { ok: false, now, next: `Ask the user for the project name (${now.error ?? 'invalid'}): lowercase letters, digits and hyphens, up to 40 characters. Then run setup again with --project <name>.` };
  }
  const near = known && !known.includes(name) ? similar(name, known) : [];
  const unsure = !project && !now.configured && (now.unsure || near.length > 0);
  const writes = [];
  const byHand = [];
  let noClaude = false;
  let guessed = false;

  if (now.configured) {
    const seen = new Set();
    for (const { file, project: written, managed } of now.recorded) {
      const real = fs.realpathSync(file);
      if (written === name || seen.has(real)) continue;
      seen.add(real);
      const text = read(file);
      // 利用者が足した行を残すため、名前だけを直す
      if (managed && NAME_LINE.test(BLOCK.exec(text)[1])) {
        writes.push({ file, text: text.replace(BLOCK, (all, inner) => START + inner.replace(NAME_LINE, (line, old) => line.slice(0, line.lastIndexOf(`\`${old}\``)) + `\`${name}\``) + END), change: `\`${written}\` -> \`${name}\`` });
      } else byHand.push(file);
    }
  } else {
    const chosen = chooseFiles(now.root);
    noClaude = Boolean(chosen.noClaude);
    for (const file of chosen.targets) {
      const before = read(file);
      const detected = lang ?? languageOf(before ?? '');
      guessed ||= !detected;
      const added = block(name, detected ?? 'en');
      const eol = before?.includes('\r\n') ? '\r\n' : '\n';
      // 中身を消した目印が残っていれば、そこへ書く
      const text = before === null ? `# AGENTS.md\n\n${added}`
        : BLOCK.test(before) ? before.replace(BLOCK, () => added.trimEnd().replaceAll('\n', eol))
          : `${before.trimEnd()}${before.trim() ? eol + eol : ''}${added.replaceAll('\n', eol)}`;
      writes.push({ file, text, change: added });
    }
    const pointer = chosen.pointer ?? (claudeMd && noClaude ? path.join(now.root, 'CLAUDE.md') : null);
    if (pointer) writes.push({ file: pointer, text: '@AGENTS.md\n', change: '@AGENTS.md\n' });
  }
  for (const { file } of writes) checkTarget(now.root, file);

  const create = known ? !known.includes(name) : undefined;
  return { ok: true, now, name, near, unsure, writes, byHand, create, guessed, noClaude: noClaude && !claudeMd };
}

export function write(plan) {
  for (const { file, text } of plan.writes) fs.writeFileSync(file, text);
}
