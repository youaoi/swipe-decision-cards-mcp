import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { repoName, resolveProject, toName } from '../skills/decision-cards/scripts/project-name.mjs';
import { block as setupBlock } from '../skills/decision-cards/scripts/setup.mjs';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cards-skill-')));
after(() => fs.rmSync(base, { recursive: true, force: true }));

const skill = new URL('../skills/decision-cards/', import.meta.url);
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'pipe' });

function folder(name, files = {}) {
  const dir = path.join(base, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), text);
  return dir;
}

function repo(name, { origin, files } = {}) {
  const dir = folder(name, files);
  git(dir, 'init', '-q');
  if (origin) git(dir, 'remote', 'add', 'origin', origin);
  return dir;
}

const block = (name) => `# x\n\n<!-- decision-cards:start -->\n## Cards\n\n- Card project: \`${name}\`\n- \`risk: high\`\n<!-- decision-cards:end -->\n`;

test('origin の URL からリポジトリ名だけを取り出す', () => {
  for (const url of ['https://user:secret@github.com/o/my-app.git', 'git@github.com:o/my-app.git', 'ssh://git@host/o/my-app/', 'host:my-app', '/srv/git/my-app.git\n']) {
    assert.equal(repoName(url), 'my-app');
  }
});

test('パスのない URL から認証情報を出さない', () => {
  for (const url of ['https://user:secret@example.com', 'https://user:secret@example.com/', 'user@example.com', '']) assert.equal(repoName(url), '');
  assert.equal(repoName('https://example.com/o/%E7%94%BA%E5%86%85%E4%BC%9A.git'), '町内会');
});

test('origin の名前が使えず別の名前で代えるときは、確認を求める', () => {
  const dir = repo('fallback', { origin: 'https://example.com/o/町内会.git' });
  const { project, source, unsure } = resolveProject(dir);
  assert.deepEqual({ project, source, unsure }, { project: 'fallback', source: 'repository', unsure: true });
});

test('目印だけが残っていれば未設定に戻る', () => {
  const dir = folder('stopped', { 'AGENTS.md': '<!-- decision-cards:start -->\n\n<!-- decision-cards:end -->\n' });
  assert.equal(resolveProject(dir).configured, false);
});

test('目印の中の順序や見出しを変えても、名前の行だけを読む', () => {
  const edited = '<!-- decision-cards:start -->\n## Cards (`swipe-decision-cards` MCP)\n\n- スキル `decision-cards` に従う\n- カードのプロジェクト名：`real-app`\n<!-- decision-cards:end -->\n';
  assert.equal(resolveProject(folder('edited', { 'AGENTS.md': edited })).project, 'real-app');
  const lost = edited.replace(/^.*real-app.*\n/m, '');
  assert.equal(resolveProject(folder('lost', { 'AGENTS.md': lost })).error, 'invalid');
});

test('手書きの節で、ツール名などを名前と間違えない', () => {
  const lines = ['このプロジェクトを `list_cards` で確認する', 'Check this project with `list_cards`', 'Create the project with `update_project`', 'In this project, use `yesno` cards by default.', '用 `update_project` 创建项目', '없으면 `update_project`로 만든다'];
  const head = '## Cards (swipe-decision-cards MCP)\n\n';
  assert.equal(resolveProject(folder('tools', { 'AGENTS.md': head + lines.join('\n') })).configured, false);
  assert.equal(resolveProject(folder('tools-real', { 'AGENTS.md': `${head}${lines.join('\n')}\nUse project \`real-app\`` })).project, 'real-app');
});

test('使えない文字を直し、文字が落ちたときは確認を求める', () => {
  assert.deepEqual(toName('sample-my_app-Demo.Web'), { project: 'sample-my-app-demo-web', unsure: false });
  assert.deepEqual(toName('Café'), { project: 'cafe', unsure: false });
  assert.deepEqual(toName('町内会'), { project: null, unsure: true });
  assert.deepEqual(toName('町内会-app'), { project: 'app', unsure: true });
  const long = toName(`${'a'.repeat(39)}-${'b'.repeat(10)}`);
  assert.deepEqual(long, { project: 'a'.repeat(39), unsure: true });
});

test('作業フォルダの名前が違っても origin の名前にそろう', () => {
  const dir = repo('sample-app-extra', { origin: 'https://user:secret@example.com/o/Sandbox.git' });
  const result = resolveProject(dir);
  assert.deepEqual(result, { project: 'sandbox', source: 'origin', configured: false, root: dir });
  assert.ok(!JSON.stringify(result).includes('secret'));
});

test('origin がなければ、ワークツリーでも大元のフォルダ名にする', () => {
  const dir = repo('main-repo');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'x');
  const tree = path.join(base, 'wt-1');
  git(dir, 'worktree', 'add', '-q', tree);
  assert.equal(resolveProject(tree).project, 'main-repo');
  assert.equal(resolveProject(tree).source, 'repository');
  assert.equal(resolveProject(tree).root, tree);
});

test('git の外ではフォルダ名。名前を作れなければ error', () => {
  assert.equal(resolveProject(folder('Plain Folder')).project, 'plain-folder');
  assert.equal(resolveProject(folder('町内会')).error, 'no_name');
});

test('指示ファイルに書いた名前が最優先で、近いフォルダが勝つ', () => {
  const dir = repo('mono', { origin: 'https://example.com/o/other.git', files: { 'AGENTS.md': block('written'), 'CLAUDE.md': '@AGENTS.md\n' } });
  const sub = folder('mono/packages/a');
  const result = resolveProject(sub);
  assert.equal(result.project, 'written');
  assert.equal(result.configured, true);
  assert.deepEqual(result.recorded, [{ file: path.join(dir, 'AGENTS.md'), project: 'written', managed: true }]);
  fs.writeFileSync(path.join(sub, 'AGENTS.md'), block('package-a'));
  assert.equal(resolveProject(sub).project, 'package-a');
  assert.equal(resolveProject(dir).project, 'written');
});

test('ファイルごとに名前が違う・使えない名前のときは決めない', () => {
  const conflict = resolveProject(folder('conflict', { 'AGENTS.md': block('a'), 'CLAUDE.md': block('b') }));
  assert.equal(conflict.project, null);
  assert.equal(conflict.error, 'conflict');
  const invalid = resolveProject(folder('invalid', { 'AGENTS.md': block('My App') }));
  assert.equal(invalid.project, null);
  assert.equal(invalid.error, 'invalid');
});

test('README の例（4言語）をそのまま書いたファイルから名前を読む', () => {
  for (const file of ['README.md', 'README.ja.md', 'README.zh-CN.md', 'README.ko.md']) {
    const text = fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    const example = [...text.matchAll(/```markdown\n([\s\S]*?)```/g)].map((m) => m[1]).find((part) => part.includes('swipe-decision-cards MCP'));
    const result = resolveProject(folder(`hand-${file}`, { 'AGENTS.md': `# x\n\n${example}` }));
    assert.equal(result.project, 'my-app', file);
    assert.equal(result.recorded[0].managed, false, file);
  }
});

test('判断カードと関係ない記述は、設定済みと見なさない', () => {
  const dir = folder('unrelated', { 'AGENTS.md': '# swipe-decision-cards MCP\n\n本体\n\n# 別の節\n\nプロジェクト `other` を使う\n' });
  assert.equal(resolveProject(dir).configured, false);
});

const cli = (...args) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL('scripts/cards.mjs', skill)), ...args], { encoding: 'utf8' });
  return { status, stderr, ...(status === 0 && stdout.startsWith('{') ? JSON.parse(stdout) : {}) };
};
const readAt = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');

test('SKILL.md は短く、案内しているコマンドが実在する', () => {
  const text = fs.readFileSync(new URL('SKILL.md', skill), 'utf8');
  assert.match(text, /^---\nname: decision-cards\ndescription: .+\n/);
  assert.ok(text.length < 3000, String(text.length));
  assert.equal(cli('--help').status, 0);
  assert.equal(cli('unknown').status, 1);
  assert.equal(cli('toString').status, 1);
  assert.match(cli('setup', '--lang', '').stderr, /--lang must be/);
  assert.match(cli('connect', '--url', 'file:///x').stderr, /http or https/);
});

test('status は設定の有無で next を変える', () => {
  const dir = folder('status', { 'AGENTS.md': block('app') });
  assert.match(cli('--dir', dir).next, /"app" exactly/);
  const none = cli('--dir', folder('status-none'));
  assert.equal(none.configured, false);
  assert.match(none.next, /do not make cards/);
});

test('setup は了承まで何も書かず、書いた後は何度実行しても変えない', () => {
  const dir = folder('setup-new');
  const plan = cli('setup', '--dir', dir, '--known', 'other', '--lang', 'ja');
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(plan.create_project, true);
  assert.deepEqual(plan.files.map(({ file }) => path.basename(file)), ['AGENTS.md', 'CLAUDE.md']);
  assert.equal(cli('setup', '--dir', dir, '--write').status, 1, 'the agreed name is required');
  assert.deepEqual(fs.readdirSync(dir), []);

  assert.equal(cli('setup', '--dir', dir, '--project', 'setup-new', '--lang', 'ja', '--write').configured, true);
  assert.ok(readAt(dir, 'AGENTS.md').includes(plan.files[0].change));
  assert.equal(readAt(dir, 'CLAUDE.md'), '@AGENTS.md\n');
  const before = readAt(dir, 'AGENTS.md');
  assert.match(cli('setup', '--dir', dir, '--known', 'setup-new').next, /^Already set up/);
  cli('setup', '--dir', dir, '--project', 'setup-new', '--write');
  assert.equal(readAt(dir, 'AGENTS.md'), before);
});

test('4言語の文は、どれも書き込むと名前を読める。言語は既存の文に合わせる', () => {
  for (const [lang, text] of [['ja', 'これはテスト'], ['ko', '테스트'], ['zh-CN', '测试'], ['en', 'test']]) {
    const dir = folder(`lang-${lang}`, { 'AGENTS.md': `${text}\n` });
    assert.equal(cli('setup', '--dir', dir, '--project', 'my-app', '--write').configured, true, lang);
    assert.equal(readAt(dir, 'AGENTS.md'), `${text}\n\n${setupBlock('my-app', lang)}`);
  }
});

test('書き込み先は、読み込みやリンクの関係で決める', () => {
  const targets = (name, files, link) => {
    const dir = folder(name, files);
    if (link) fs.symlinkSync(...link(dir));
    return cli('setup', '--dir', dir).files.map(({ file }) => path.basename(file));
  };
  assert.deepEqual(targets('t1', { 'AGENTS.md': 'a', 'CLAUDE.md': '@AGENTS.md\n' }), ['AGENTS.md']);
  assert.deepEqual(targets('t2', { 'AGENTS.md': 'a', 'CLAUDE.md': 'b' }), ['AGENTS.md', 'CLAUDE.md']);
  assert.deepEqual(targets('t3', { 'CLAUDE.md': 'b' }), ['CLAUDE.md']);
  assert.deepEqual(targets('t4', { 'AGENTS.md': 'a' }, (dir) => ['AGENTS.md', path.join(dir, 'CLAUDE.md')]), ['AGENTS.md']);
  const dir = folder('t5', { 'AGENTS.md': 'a' });
  assert.match(cli('setup', '--dir', dir).next, /--claude-md/);
  assert.equal(cli('setup', '--dir', dir, '--claude-md').files.length, 2);
});

test('名前を変えるときは名前だけを直し、利用者が足した行と改行コードを残す', () => {
  const text = `${block('old').replace('- `risk', '- 足した行 `old`\n- `risk')}\n後ろ $& の文\n`.replaceAll('\n', '\r\n');
  const dir = folder('rename', { 'AGENTS.md': text });
  cli('setup', '--dir', dir, '--project', 'new', '--write');
  assert.equal(readAt(dir, 'AGENTS.md'), text.replace('Card project: `old`', 'Card project: `new`'));
});

test('リンクで同じファイルなら1回だけ直し、1行の目印でも名前を変えられる', () => {
  const dir = folder('linked-rename', { 'AGENTS.md': '<!-- decision-cards:start --> Project: `old` <!-- decision-cards:end -->\n' });
  fs.symlinkSync('AGENTS.md', path.join(dir, 'CLAUDE.md'));
  const done = cli('setup', '--dir', dir, '--project', 'new', '--write');
  assert.equal(done.written.length, 1);
  assert.equal(done.configured, true);
  assert.equal(readAt(dir, 'AGENTS.md'), '<!-- decision-cards:start --> Project: `new` <!-- decision-cards:end -->\n');
});

test('手書きの節は書き換えず、手で直すよう伝える', () => {
  const text = '## Cards (swipe-decision-cards MCP)\n\nUse project `old`\n';
  const dir = folder('byhand', { 'AGENTS.md': text });
  const { next } = cli('setup', '--dir', dir, '--project', 'new', '--known', 'other');
  assert.match(next, /by hand/);
  assert.doesNotMatch(next, /update_project/);
  cli('setup', '--dir', dir, '--project', 'new', '--write');
  assert.equal(readAt(dir, 'AGENTS.md'), text);
});

test('似た名前のプロジェクトがあれば、どちらを使うか聞かせる', () => {
  const dir = repo('similar', { origin: 'https://example.com/o/my_app.git' });
  const plan = cli('setup', '--dir', dir, '--known', 'my-app-v2,myapp,app');
  assert.deepEqual(plan.similar, ['my-app-v2', 'myapp']);
  assert.match(plan.next, /^Ask the user whether/);
  assert.equal(cli('setup', '--dir', dir, '--known', 'my-app').similar, undefined);
});

test('プロジェクトの外のファイルには、リンク経由でも書かない', () => {
  const outside = folder('global', { 'CLAUDE.md': 'global\n' });
  const dir = folder('escape');
  fs.symlinkSync(path.join(outside, 'CLAUDE.md'), path.join(dir, 'CLAUDE.md'));
  assert.equal(cli('setup', '--dir', dir, '--project', 'x', '--write').status, 1);
  assert.equal(readAt(outside, 'CLAUDE.md'), 'global\n');
  const broken = folder('broken-link');
  fs.symlinkSync(path.join(outside, 'new.md'), path.join(broken, 'CLAUDE.md'));
  assert.equal(cli('setup', '--dir', broken, '--project', 'x', '--write').status, 1);
  assert.deepEqual(fs.readdirSync(outside), ['CLAUDE.md']);
  assert.deepEqual(fs.readdirSync(broken), ['CLAUDE.md']);
  assert.equal(cli('setup', '--dir', os.homedir(), '--project', 'x').status, 1);
});

test('connect はサーバーの応答で next を変える', async (t) => {
  const server = http.createServer((req, res) => res.end(req.url === '/healthz' ? 'ok' : 'no'));
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const url = `http://user:secret@127.0.0.1:${server.address().port}/mcp`;
  const run = (target) => new Promise((done) => execFile(process.execPath, [fileURLToPath(new URL('scripts/cards.mjs', skill)), 'connect', '--url', target], (error, out) => done(out)));
  const up = await run(url);
  assert.equal(JSON.parse(up).up, true);
  assert.ok(!up.includes('secret'));
  server.close();
  assert.equal(JSON.parse(await run('http://127.0.0.1:9')).up, false);
});

test('リンク経由でもコマンドとして動く', () => {
  const link = path.join(base, 'linked');
  fs.symlinkSync(new URL('.', skill), link);
  const out = execFileSync(process.execPath, [path.join(link, 'scripts/cards.mjs'), '--dir', folder('cli')], { encoding: 'utf8' });
  assert.equal(JSON.parse(out).project, 'cli');
});

test('言語が分からないときだけ --lang を案内し、0件の一覧でも作成を促す', () => {
  const empty = cli('setup', '--dir', folder('no-lang', {}), '--project', 'my-app', '--known', '');
  assert.match(empty.next, /--lang/);
  assert.equal(empty.create_project, true);
  const english = cli('setup', '--dir', folder('english', { 'AGENTS.md': '# Project\n\nUse Node 24.\n' }), '--project', 'my-app');
  assert.doesNotMatch(english.next, /--lang/);
});

test('手で直すファイルしかないときは、--write でも書いたと言わない', () => {
  const dir = folder('hand-only', { 'AGENTS.md': '## Cards (swipe-decision-cards MCP)\n\nUse project `old`\n' });
  const result = cli('setup', '--dir', dir, '--project', 'new', '--write');
  assert.equal(result.written, undefined);
  assert.match(result.next, /by hand/);
  assert.doesNotMatch(result.next, /Tell the user what changed/);
});
