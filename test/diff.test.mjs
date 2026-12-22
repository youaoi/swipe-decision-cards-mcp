import assert from 'node:assert/strict';
import test from 'node:test';
import { fileStates, findLine, parseDiff } from '../src/web/diff.js';

const DIFF = [
  'diff --git a/src/a.js b/src/a.js',
  'index 111..222 100644',
  '--- a/src/a.js',
  '+++ b/src/a.js',
  '@@ -1,3 +1,3 @@',
  ' one',
  '--- not a header',
  '+++ not a header either',
  ' three',
  'diff --git a/new.txt b/new.txt',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/new.txt',
  '@@ -0,0 +1 @@',
  '+hello',
  '\\ No newline at end of file',
  'diff --git a/gone.txt b/gone.txt',
  'deleted file mode 100644',
  '--- a/gone.txt',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-bye',
  'diff --git a/old name.txt b/new name.txt',
  'similarity index 100%',
  'rename from old name.txt',
  'rename to new name.txt',
  'diff --git a/logo.png b/logo.png',
  'index 111..222 100644',
  'Binary files a/logo.png and b/logo.png differ',
  '',
].join('\n');

test('追加・削除・名前変更・バイナリと、--- で始まる本文の行を読む', () => {
  const files = parseDiff(DIFF);
  assert.deepEqual(files.map((f) => [f.path, f.status, f.binary, f.added, f.removed]), [
    ['src/a.js', 'modified', false, 1, 1],
    ['new.txt', 'added', false, 1, 0],
    ['gone.txt', 'deleted', false, 0, 1],
    ['new name.txt', 'renamed', false, 0, 0],
    ['logo.png', 'modified', true, 0, 0],
  ]);
  assert.equal(files[3].oldPath, 'old name.txt');
  assert.equal(findLine(files, 'src/a.js', 'old', 2).text, '-- not a header');
  assert.equal(findLine(files, 'src/a.js', 'new', 2).text, '++ not a header either');
  assert.equal(findLine(files, 'src/a.js', 'new', 9), null);
  assert.equal(findLine(files, 'gone.txt', 'new', 1), null);
  assert.equal(parseDiff(DIFF.replaceAll('\n', '\r\n')).length, 5);
  assert.equal(parseDiff('--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n')[0].path, 'x');
});

test('読めない行があれば、全体を断る', () => {
  for (const bad of [
    '', 'ただの文章', 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n+数より多い行\n',
    'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n-a\n+b\n', '--- a/x\n+++ b/x\n',
    `${DIFF}これは差分ではない\n`,
    'diff --git a/x b/x\nGIT binary patch\nliteral 1\n\n--- a/evil\nsome text here\n',
  ]) assert.equal(parseDiff(bad), null, JSON.stringify(bad));
});

test('本文の CR は残し、状態は見出しで分かる', () => {
  const [file] = parseDiff('diff --git a/x b/x\r\nold mode 100644\r\nnew mode 100755\r\n--- a/x\r\n+++ b/x\r\n@@ -1 +1 @@\r\n-a\r\n+a\r\n');
  assert.deepEqual(file.hunks[0].lines.map((l) => l.text), ['a\r', 'a\r']);
  assert.deepEqual(fileStates(file), ['mode']);
  assert.deepEqual(parseDiff(DIFF).map(fileStates), [[], ['added'], ['deleted'], ['renamed'], ['binary']]);
});

test('引用符つきの日本語パスを復号し、--no-prefix は接頭辞を削らない', () => {
  const quoted = '"a/\\346\\227\\245\\346\\234\\254.txt"';
  const after = quoted.replace('a/', 'b/');
  assert.equal(parseDiff(`diff --git ${quoted} ${after}\n--- ${quoted}\n+++ ${after}\n@@ -1 +1 @@\n-a\n+b\n`)[0].path, '日本.txt');
  const [plain] = parseDiff('diff --git src/a b.js src/a b.js\n--- src/a b.js\t\n+++ src/a b.js\t\n@@ -1 +1 @@\n-a\n+b\n');
  assert.deepEqual([plain.path, plain.oldPath], ['src/a b.js', 'src/a b.js']);
  assert.equal(parseDiff('--- a/x\n+++ a/x\n@@ -1 +1 @@\n-a\n+b\n')[0].path, 'a/x');
});

test('rename と ---・+++ の名前が違う差分は断る', () => {
  const head = 'diff --git a/x b/y\nsimilarity index 90%\nrename from x\nrename to y\n';
  assert.ok(parseDiff(`${head}--- a/x\n+++ b/y\n@@ -1 +1 @@\n-a\n+b\n`));
  assert.equal(parseDiff(`${head}--- a/x\n+++ b/evil\n@@ -1 +1 @@\n-a\n+b\n`), null);
  assert.equal(parseDiff(`${head}--- a/other\n+++ b/y\n@@ -1 +1 @@\n-a\n+b\n`), null);
});
