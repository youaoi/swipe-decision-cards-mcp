// カードのプロジェクト名を決める。読むだけで、ファイルも git も変えない
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'];
export const BLOCK = /<!-- decision-cards:start -->([\s\S]*?)<!-- decision-cards:end -->/;

// 「名前: `my-app`」の形の行だけを読む。文中の `decision-cards` などは名前と見なさない
export const NAME_LINE = /^[^`#:：\n]*[:：]\s*`([^`\n]+)`/m;
const HANDWRITTEN = [
  /\bproject(?: name)?\s*(?:is\s*|[:：]\s*)?`([^`\n]+)`/i,
  /プロジェクト(?:名は?)?\s*[:：]?\s*`([^`\n]+)`/,
  /项目(?:名称?)?[为是]?\s*[:：]?\s*`([^`\n]+)`/,
  /`([^`\n]+)`\s*프로젝트/,
  /프로젝트(?:\s*이름)?[은는]?\s*[:：]?\s*`([^`\n]+)`/,
];

// origin の URL は認証情報を含むことがあるので、名前だけを取り出して URL は出力しない
export function repoName(url) {
  let where = url.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(where)) {
    try {
      where = decodeURIComponent(new URL(where).pathname);
    } catch {
      return '';
    }
  }
  const name = where.replace(/[\\/]+$/, '').replace(/\.git$/i, '').split(/[\\/:]/).pop();
  return name.includes('@') ? '' : name;
}

export function toName(text) {
  const plain = text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const full = plain.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const project = full.slice(0, 40).replace(/-+$/, '');
  // 文字が落ちた名前や切り詰めた名前は、別のリポジトリと重なりうるので利用者に確かめる
  return { project: project || null, unsure: full.length > 40 || /[^\x00-\x7f]/.test(plain) };
}

// 手書きの節（README の例など）は、見出しに MCP の名前があるものだけを見る
function handwritten(text) {
  let level = 0;
  for (const line of text.split(/\r?\n/)) {
    const heading = /^(#{1,6})\s/.exec(line);
    if (heading && (!level || heading[1].length <= level)) level = line.includes('swipe-decision-cards') ? heading[1].length : 0;
    if (!level) continue;
    for (const pattern of HANDWRITTEN) {
      const found = pattern.exec(line);
      if (found) return found[1];
    }
  }
  return null;
}

function readRecorded(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const block = BLOCK.exec(text);
  // 目印だけが残っているときは、カードをやめたものとして扱う
  if (block?.[1].trim()) return { file, project: NAME_LINE.exec(block[1])?.[1] ?? '', managed: true };
  const project = handwritten(text);
  return project === null ? null : { file, project, managed: false };
}

function git(dir, ...args) {
  try {
    return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

export function resolveProject(start = process.cwd()) {
  const dir = fs.realpathSync(start);
  const top = git(dir, 'rev-parse', '--show-toplevel');
  const root = top ? fs.realpathSync(top) : dir;

  // 近いフォルダの指示ファイルを優先する。リポジトリの外までは見ない
  for (let at = dir; ; at = path.dirname(at)) {
    const recorded = INSTRUCTION_FILES.map((name) => readRecorded(path.join(at, name))).filter(Boolean);
    if (recorded.length) {
      const names = new Set(recorded.map((entry) => entry.project));
      const error = names.size > 1 ? 'conflict' : NAME.test(recorded[0].project) ? null : 'invalid';
      return { project: error ? null : recorded[0].project, source: 'file', configured: true, root, recorded, ...(error ? { error } : {}) };
    }
    if (at === root || at === path.dirname(at)) break;
  }

  const common = top ? git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir') : '';
  // ワークツリーは大元のフォルダ名にする。サブモジュールは自分のフォルダ名のまま
  const main = /[\\/]\.git$/.test(common) ? path.basename(path.dirname(common))
    : /[\\/]\.git[\\/]/.test(common) ? '' : repoName(common);
  const candidates = [
    ['origin', repoName(top ? git(dir, 'config', '--get', 'remote.origin.url') : '')],
    ['repository', main],
    ['folder', path.basename(root)],
  ];
  let skipped = false;
  for (const [source, text] of candidates) {
    const { project, unsure } = toName(text);
    if (project) return { project, source, configured: false, root, ...(unsure || skipped ? { unsure: true } : {}) };
    // 優先する名前があるのに使えなかったら、代わりの名前でよいか確かめてもらう
    if (text) skipped = true;
  }
  return { project: null, source: null, configured: false, root, error: 'no_name' };
}
