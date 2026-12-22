// コマンドの危険な箇所の検出と、見えない文字の可視化。サーバーと画面で共有する。
// 検出は目安で、印がなくても安全とは限らない。長い入力でも止まらないように、正規表現は後戻りしない形にする。

// 制御文字（CR を含む）、書式文字、私用領域、未割り当て、行区切り、表示されない文字、通常の空白以外の空白。改行・タブ・空白は除く
const INVISIBLE = /(?![\n\t ])[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}\u2800]/gu;
const codePoint = (char) => `⟨U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`;

// 表示順の偽装（Trojan Source）は textContent では防げないので、文字の番号にして見せる
export const visible = (text) => String(text).replace(INVISIBLE, codePoint);
export const hasInvisible = (text) => String(text).search(INVISIBLE) !== -1;

// macOS は大文字の名前（RM）でも実行できるので、大文字と小文字を区別しない
const word = (names) => new RegExp(`(?<![\\w-])(?:${names})(?![\\w-])`, 'gi');

const WORDS = [
  ['delete', word('rm|rmdir|shred|unlink|dd|truncate|wipefs|fdisk|parted|dropdb|mkfs(?:\\.\\w+)?|rmtree|rmSync|unlinkSync|rmdirSync|flushall|flushdb|unpublish')],
  ['delete', /(?<![\w-])(?:-delete|--delete(?:-[\w-]+)?)(?![\w-])/g],
  ['delete', /(?<![\w-])crontab[ \t]+-r(?![\w-])/g],
  ['overwrite', word('mv|cp|tee|rsync')],
  // install.sh のようなファイル名は、コマンドではない
  ['overwrite', /(?<![\w-])install(?![\w-]|\.\w)/gi],
  ['sql', /(?<![\w-])(?:DROP|TRUNCATE)(?![\w-])/gi],
  ['sql', /(?<![\w-])DELETE\s+FROM(?![\w-])/gi],
  ['sudo', word('sudo|doas')],
  ['obscure', word('eval')],
  // 文字コードで書いた語（$'\x72\x6d'）、語の途中の展開（r$@m）、16進からの復元
  // 英字になる番号だけを見る（色の指定 \033 などは含めない）
  ['obscure', /\$'[^']{0,200}?\\(?:x[4-7][0-9a-fA-F]|1[0-7][0-7]|u00[4-7][0-9a-fA-F])/g],
  ['obscure', /(?<=[A-Za-z])\$(?:[@*]|\{\w\})(?=[A-Za-z])/g],
  ['obscure', /(?<![\w-])xxd[ \t]+(?:-[a-zA-Z]+[ \t]+)*-r(?![\w-])/g],
];

// 1つのコマンドの中に、すべてがそろったら印を付ける（語ごとに調べて、後戻りを避ける）
const TOGETHER = [
  ['overwrite', ['sed'], /(?<!\S)(?:-[a-zA-Z]*i|--in-place)/],
  ['overwrite', ['perl'], /(?<!\S)-[a-zA-Z]*i/],
  ['overwrite', ['ln'], /(?<!\S)(?:-[a-zA-Z]*f|--force)/],
  ['overwrite', ['curl'], /(?<!\S)(?:-[a-zA-Z]*[oO](?![a-zA-Z])|--output|--remote-name)/],
  ['overwrite', ['wget'], /(?<!\S)(?:-[a-zA-Z]*O(?!-)|--output-document(?!=-))/],
  ['overwrite', ['sort'], /(?<!\S)(?:-o|--output)/],
  ['overwrite', ['unzip'], /(?<!\S)-[a-zA-Z]*o/],
  ['overwrite', ['tar'], /(?<!\S)(?:-?[a-zA-Z]*x[a-zA-Z]*(?![\w-])|--extract)/],
  ['overwrite', ['chmod'], /(?<!\S)(?:-[a-zA-Z]*R|--recursive)/],
  ['overwrite', ['chown'], /(?<!\S)(?:-[a-zA-Z]*R|--recursive)/],
  ['git', ['git', 'reset'], /(?<!\S)--(?:hard|merge|keep)(?![\w-])/],
  ['git', ['git', 'clean'], /(?<!\S)(?:-[a-zA-Z]*f|--force)/],
  ['git', ['git', 'push'], /(?<!\S)(?:-[a-zA-Z]*[fd][a-zA-Z]*(?![\w-])|--force|--delete|--mirror|--prune|\+[^\s]|:[^\s])/],
  ['git', ['git', 'branch'], /(?<!\S)(?:-[a-zA-Z]*[dDfM]|--delete|--force)/],
  ['git', ['git', 'checkout'], /(?<!\S)(?:--|\.|-f|-B|--force)(?!\S)/],
  ['git', ['git', 'checkout'], /(?<!\S)(?:HEAD[~^\d]*|origin\/\S+)[ \t]+[^\s-]/],
  ['git', ['git', 'switch'], /(?<!\S)(?:-f|-C|--force|--discard-changes)(?!\S)/],
  ['git', ['git', 'restore'], /(?<!\S)\S/],
  ['git', ['git', 'stash'], /(?<!\S)(?:drop|clear)(?![\w-])/],
  ['git', ['git', 'rebase'], /(?:)/],
  ['git', ['git', 'filter-branch'], /(?:)/],
  ['git', ['git', 'filter-repo'], /(?:)/],
  ['git', ['git', 'commit'], /(?<!\S)--amend(?![\w-])/],
  ['git', ['git', 'reflog'], /(?<!\S)(?:expire|delete)(?![\w-])/],
  ['git', ['git', 'gc'], /(?<!\S)--prune/],
  ['git', ['git', 'update-ref'], /(?<!\S)-d(?![\w-])/],
  ['git', ['git', 'tag'], /(?<!\S)(?:-d|-f|--delete|--force)(?![\w-])/],
  ['git', ['git', 'worktree'], /(?<!\S)(?:remove|prune)(?![\w-])/],
  ['git', ['git', 'remote'], /(?<!\S)(?:remove|rm)(?![\w-])/],
  ['infra', ['kubectl'], /(?<![\w-])(?:delete|drain)(?![\w-])/],
  ['infra', ['terraform'], /(?<![\w-])(?:destroy|apply)(?![\w-])/],
  ['infra', ['helm'], /(?<![\w-])(?:uninstall|delete)(?![\w-])/],
  ['infra', ['docker'], /(?<![\w-])prune(?![\w-])/],
  ['infra', ['docker', 'down'], /(?<!\S)(?:-v|--volumes)(?![\w-])/],
  ['infra', ['docker-compose', 'down'], /(?<!\S)(?:-v|--volumes)(?![\w-])/],
  ['infra', ['gcloud'], /(?<![\w-])delete(?![\w-])/],
  ['infra', ['aws'], /(?<![\w-])(?:delete-[\w-]+|terminate-[\w-]+)/],
  ['infra', ['aws', 's3'], /(?<![\w-])rb(?![\w-])/],
  ['delete', ['curl'], /(?<!\S)(?:-[a-zA-Z]*X[ \t=]*|--request[ \t=]+)['"]?(?:DELETE|delete)(?![\w-])/],
  ['delete', ['gh', 'api'], /(?<!\S)(?:-X|--method)[ \t=]*['"]?DELETE(?![\w-])/i],
  ['infra', ['az'], /(?<![\w-])delete(?![\w-])/],
  ['delete', ['gh'], /(?<![\w-])delete(?![\w-])/],
  ['delete', ['diskutil'], /(?<![\w-])(?:erase\w*|partitionDisk|apfs\s+delete\w*)/i],
  ['obscure', ['base64'], /(?<!\S)(?:-[a-zA-Z]*[dD](?![a-zA-Z])|--decode)/],
];
const SEGMENT = /[^\n;|&]+/g;

// 引用符の中にある位置
function quotedPositions(command) {
  const quoted = new Set();
  let quote = '';
  for (let i = 0; i < command.length; i += 1) {
    const char = command[i];
    if (quote) {
      quoted.add(i);
      if (char === '\\' && quote === '"') quoted.add((i += 1));
      else if (char === quote) quote = '';
    } else if (char === '\\') i += 1;
    else if (char === '"' || char === "'") quote = char;
  }
  return quoted;
}

function redirects(command, add) {
  const quoted = quotedPositions(command);
  for (const match of command.matchAll(/>+/g)) {
    const at = match.index;
    // >> は追記。引用符の中の => や -> は矢印（外では、その後ろのファイルを上書きする）
    const previous = command[at - 1] || ' ';
    if (match[0].length !== 1 || previous === '<' || ('=-'.includes(previous) && quoted.has(at))) continue;
    const next = command[at + 1] ?? '';
    // 2>&1 のような複製は、ファイルを書き換えない
    if (next === '=' || (next === '&' && /[\d-]/.test(command[at + 2] ?? ''))) continue;
    let target = at + 1;
    while ('|& \t'.includes(command[target] || '.')) target += 1;
    if (/^\/dev\/null(?![\w./-])/.test(command.slice(target, target + 10))) continue;
    add('overwrite', at, at + 1);
  }
}

const RUNNERS = '(?:sh|bash|zsh|dash|ksh|fish|python[\\d.]*|node|perl|ruby|php)';

// 別のコマンドの出力を、そのままシェルで実行する（引用符の中の | は除く）
function pipedShell(source, add) {
  const quoted = quotedPositions(source);
  for (const match of source.matchAll(/(?<!\|)\|(?!\|)&?[ \t]*(?:(?:sudo|env|exec|command|nohup)[ \t]+)*(?:[\w./]*\/)?(?:sh|bash|zsh|dash|ksh|fish)(?![\w-])/g)) {
    if (!quoted.has(match.index)) add('obscure', match.index, match.index + match[0].length);
  }
}

// 取得した内容の実行（パイプ、プロセス置換、コマンド置換、保存してから実行）
function downloads(source, add) {
  const download = /(?<![\w-])(?:curl|wget)(?![\w-])/.exec(source);
  if (!download) return;
  const patterns = [
    new RegExp(`(?<!\\|)\\|(?!\\|)&?[ \\t]*(?:(?:sudo|env|exec|command|nohup)[ \\t]+)*(?:[\\w./]*/)?${RUNNERS}(?![\\w-])`, 'g'),
    new RegExp(`(?:^|[\\n;&])[ \\t]*(?:(?:sudo|env)[ \\t]+)?(?:(?:[\\w./]*/)?${RUNNERS}|source|\\.|chmod[ \\t]+\\+x)[ \\t]+(?![-\\s])`, 'g'),
  ];
  for (const pattern of patterns) {
    pattern.lastIndex = download.index;
    const match = pattern.exec(source);
    if (match) add('pipeShell', download.index, match.index + match[0].length);
  }
  for (const match of source.matchAll(/(?:<\(|\$\(|`)[ \t]*(?:curl|wget)(?![\w-])/g)) {
    add('pipeShell', match.index, match.index + match[0].length);
  }
}

// 語の途中の引用符や \ は、語を読み取りにくくする（r""m や r\m）。引用符の中は見ない
function brokenWords(source, add) {
  const letter = (char) => /[A-Za-z]/.test(char ?? '');
  let quote = '';
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quote) {
      if (char === '\\' && quote === '"') i += 1;
      else if (char === quote) {
        if (letter(source[i + 1])) add('obscure', i, i + 2);
        quote = '';
      }
    } else if (char === '\\') {
      if (letter(source[i + 1])) add('obscure', i, i + 2);
      i += 1;
    } else if (char === '"' || char === "'") {
      if (letter(source[i - 1])) add('obscure', i - 1, i + 1);
      quote = char;
    }
  }
}

// 戻り値は、開始位置の順に並んだ { start, end, reason } の列
export function detectDanger(command) {
  const original = String(command ?? '');
  // 行の継続は空白とみなす（長さは変えず、印の位置をそろえる）
  const source = original.replace(/\\\n/g, '  ');
  const found = [];
  const add = (reason, start, end) => found.push({ reason, start, end });
  for (const [reason, pattern] of WORDS) {
    for (const match of source.matchAll(pattern)) add(reason, match.index, match.index + match[0].length);
  }
  const together = TOGETHER.map(([reason, names, option]) => [reason, names.map((n) => new RegExp(`(?<![\\w-])${n}(?![\\w-])`)), option]);
  for (const segment of source.matchAll(SEGMENT)) {
    const text = segment[0];
    for (const [reason, names, option] of together) {
      let first = -1;
      let end = 0;
      for (const name of names) {
        const match = name.exec(text.slice(end));
        if (!match) { first = -1; break; }
        if (first < 0) first = end + match.index;
        end += match.index + match[0].length;
      }
      if (first < 0) continue;
      const match = option.exec(text.slice(end));
      if (match) add(reason, segment.index + first, segment.index + end + match.index + match[0].length);
    }
  }
  // 語の途中の行継続は、つなげて1語になる
  for (const match of original.matchAll(/(?<=[A-Za-z])\\\n(?=[A-Za-z])/g)) add('obscure', match.index, match.index + 2);
  redirects(source, add);
  downloads(source, add);
  pipedShell(source, add);
  brokenWords(source, add);
  for (const match of original.matchAll(INVISIBLE)) add('invisible', match.index, match.index + match[0].length);
  return found.sort((a, b) => a.start - b.start || b.end - a.end);
}

// 重なる範囲をまとめて、{ text, marked } の列にする（見えない文字は番号にする）
export function markParts(command, found = detectDanger(command)) {
  const parts = [];
  let done = 0;
  for (let i = 0; i < found.length;) {
    const { start } = found[i];
    let { end } = found[i];
    for (i += 1; i < found.length && found[i].start <= end; i += 1) end = Math.max(end, found[i].end);
    if (start > done) parts.push({ text: visible(command.slice(done, start)), marked: false });
    parts.push({ text: visible(command.slice(start, end)), marked: true });
    done = end;
  }
  if (done < command.length) parts.push({ text: visible(command.slice(done)), marked: false });
  return parts;
}
