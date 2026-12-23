// unified diff（git diff の出力）の解析。サーバーと画面で共有する。
// 読めない行が1つでもあれば null を返す。画面に出ない行を残したまま承認させないため。

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const META = /^(?:index |new file mode |deleted file mode |old mode |new mode |similarity index |dissimilarity index |rename from |rename to |copy from |copy to )/;
const BINARY_DATA = /^(?:(?:literal|delta) \d+|[A-Za-z][0-9A-Za-z!#$%&()*+;<=>?@^_`{|}~-]*)?$/;

// git は日本語などのパスを "a/\346\227\245" のように引用符と8進で書く
function unquote(value) {
  if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) return value;
  const bytes = [];
  const escapes = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
  for (const [token, escape] of value.slice(1, -1).matchAll(/\\([0-7]{3}|.)|[^\\]+/g)) {
    if (escape === undefined) bytes.push(...new TextEncoder().encode(token));
    else if (escape.length === 3) bytes.push(parseInt(escape, 8));
    else bytes.push(escapes[escape] ?? escape.charCodeAt(0));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

// '--- a/path<TAB>日時' から path を取り出す
function headerPath(line) {
  const value = unquote(line.slice(4).split('\t')[0]);
  return value === '/dev/null' ? null : value;
}

// 'diff --git' の行。a/ b/ の接頭辞がない形（--no-prefix）も読む
function gitNames(rest) {
  const quoted = /^("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)$/.exec(rest);
  const prefixed = quoted && rest.includes('"') ? [unquote(quoted[1]), unquote(quoted[2])] : /^(a\/.*) (b\/.*)$/.exec(rest)?.slice(1);
  if (prefixed?.[0].startsWith('a/') && prefixed[1].startsWith('b/')) return { prefixed: true, names: prefixed.map((n) => n.slice(2)) };
  if (prefixed) return { prefixed: false, names: prefixed };
  // 同じ名前が2回並ぶ形なら、空白を含んでいても分けられる
  const half = (rest.length - 1) / 2;
  if (Number.isInteger(half) && rest.slice(0, half) === rest.slice(half + 1)) return { prefixed: false, names: [rest.slice(0, half), rest.slice(0, half)] };
  return { prefixed: false, names: quoted ? [quoted[1], quoted[2]] : [rest, rest] };
}

export function parseDiff(source) {
  // 見出しは行末の CR を除いて読む。本文の CR は残して、画面に出す
  const raws = String(source ?? '').split('\n');
  const lines = raws.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
  while (lines.length && lines.at(-1) === '') lines.pop();
  const files = [];
  let file = null;
  let i = 0;
  const start = (path = '') => {
    file = { path, oldPath: path, status: 'modified', binary: false, added: 0, removed: 0, meta: [], hunks: [], named: false };
    files.push(file);
  };
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('diff --git ')) {
      const { prefixed, names } = gitNames(line.slice(11));
      start(names[1]);
      file.oldPath = names[0];
      file.git = true;
      file.prefixed = prefixed;
      i += 1;
    } else if (file?.git && !file.hunks.length && META.test(line)) {
      file.meta.push(line);
      if (line.startsWith('new file')) file.status = 'added';
      if (line.startsWith('deleted file')) file.status = 'deleted';
      if (line.startsWith('old mode ')) file.modeChanged = true;
      const moved = /^(rename|copy) (from|to) (.*)$/.exec(line);
      if (moved) {
        file.status = moved[1] === 'rename' ? 'renamed' : 'copied';
        file[moved[2] === 'from' ? 'from' : 'to'] = unquote(moved[3]);
        if (moved[2] === 'from') file.oldPath = file.from;
        else file.path = file.to;
      }
      i += 1;
    } else if (file?.git && /^Binary files .* differ$/.test(line)) {
      file.binary = true;
      file.meta.push(line);
      i += 1;
    } else if (file?.git && line === 'GIT binary patch') {
      file.binary = true;
      file.meta.push(line);
      for (i += 1; i < lines.length && BINARY_DATA.test(lines[i]); i += 1);
    } else if (line.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ')) {
      let before = headerPath(line);
      let after = headerPath(lines[i + 1]);
      if (!file || file.named || file.hunks.length || !file.git) start();
      file.named = true;
      // git の見出しがない形は、両方が a/ b/ で始まるときだけ接頭辞とみなす
      if (file.git ? file.prefixed : (before === null || before.startsWith('a/')) && (after === null || after.startsWith('b/'))) {
        before = before?.replace(/^a\//, '') ?? null;
        after = after?.replace(/^b\//, '') ?? null;
      }
      // 見出しどうしが違うと、画面に出す名前と適用されるファイルがずれる
      if ((file.from !== undefined && before !== file.from) || (file.to !== undefined && after !== file.to)) return null;
      file.oldPath = before ?? after ?? '';
      file.path = after ?? before ?? '';
      if (before === null) file.status = 'added';
      else if (after === null) file.status = 'deleted';
      i += 2;
      // git の見出しがない形は、本文がなければ差分ではない
      if (!file.git && !HUNK.test(lines[i] ?? '')) return null;
    } else if (file && HUNK.test(line)) {
      const [, oldStart, oldCount = '1', newStart, newCount = '1'] = HUNK.exec(line);
      let oldLine = Number(oldStart);
      let newLine = Number(newStart);
      let oldLeft = Number(oldCount);
      let newLeft = Number(newCount);
      const hunk = { header: line, lines: [] };
      file.hunks.push(hunk);
      for (i += 1; oldLeft > 0 || newLeft > 0 || lines[i]?.startsWith('\\'); i += 1) {
        const body = i < lines.length ? raws[i] : undefined;
        if (body === undefined) return null;
        const mark = body === '' || body === '\r' ? ' ' : body[0];
        const text = body === '\r' ? body : body.slice(1);
        if (mark === '\\') {
          hunk.lines.push({ kind: 'note', text: body });
        } else if (mark === '+' && newLeft > 0) {
          hunk.lines.push({ kind: 'add', text, new: newLine });
          newLine += 1; newLeft -= 1; file.added += 1;
        } else if (mark === '-' && oldLeft > 0) {
          hunk.lines.push({ kind: 'del', text, old: oldLine });
          oldLine += 1; oldLeft -= 1; file.removed += 1;
        } else if (mark === ' ' && oldLeft > 0 && newLeft > 0) {
          hunk.lines.push({ kind: 'eq', text, old: oldLine, new: newLine });
          oldLine += 1; newLine += 1; oldLeft -= 1; newLeft -= 1;
        } else {
          return null;
        }
      }
    } else {
      return null;
    }
  }
  if (!files.length || files.some((f) => !f.path)) return null;
  return files.map(({ git, named, prefixed, from, to, ...rest }) => rest);
}

// 開かなくても分かるように出す状態。binary は中身を表示できない
export const fileStates = (file) => [
  file.status !== 'modified' && file.status,
  file.modeChanged && 'mode',
  file.binary && 'binary',
].filter(Boolean);

// コメントの位置にある行。なければ null
export function findLine(files, path, side, number) {
  const key = side === 'old' ? 'old' : 'new';
  for (const file of files.filter((f) => f.path === path)) {
    for (const hunk of file.hunks) {
      const found = hunk.lines.find((l) => l[key] === number);
      if (found) return found;
    }
  }
  return null;
}
