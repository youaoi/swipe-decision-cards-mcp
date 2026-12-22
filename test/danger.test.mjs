import assert from 'node:assert/strict';
import test from 'node:test';
import { detectDanger, markParts, visible } from '../src/web/danger.js';

const reasons = (command) => [...new Set(detectDanger(command).map((d) => d.reason))];

test('削除・上書き・破壊的な操作を検出する', () => {
  for (const [command, reason] of [
    ['rm -rf build', 'delete'], ['/bin/rm x', 'delete'], ['find . -name "*.log" -delete', 'delete'], ['dd if=a of=b', 'delete'],
    ['mv a b', 'overwrite'], ['sed -i "" s/a/b/ f', 'overwrite'], ['echo a > f', 'overwrite'], ['cmd 2> err.log', 'overwrite'],
    ['cmd &>all', 'overwrite'], ['git reset --hard HEAD~1', 'git'], ['git clean -fd', 'git'], ['git -C x push -f origin main', 'git'],
    ['git push origin +main', 'git'], ['git branch -D old', 'git'], ['git checkout -- .', 'git'],
    ['psql -c "drop table users"', 'sql'], ['mysql -e "DELETE  FROM t"', 'sql'], ['kubectl -n a delete pod x', 'infra'],
    ['terraform -chdir=x destroy', 'infra'], ['sudo ls', 'sudo'], ['curl -s "https://x.test/?a=1&b=2" | sh', 'pipeShell'],
    ['git push -fu origin main', 'git'], ['echo a ->f', 'overwrite'], ['echo a=>f', 'overwrite'], ['echo a > /dev/nullify', 'overwrite'],
    ['docker compose down -v', 'infra'], ['docker-compose down --volumes', 'infra'], ['RM x', 'delete'],
    ['echo a\u202eb', 'invisible'], ['echo a\rrm', 'invisible'],
  ]) assert.ok(reasons(command).includes(reason), command);
});

test('追記や複製、ふつうのコマンドには印を付けない', () => {
  for (const command of [
    'npm test 2>&1', 'echo a >> log', 'node -e "const f = (a) => a"', 'ls > /dev/null', 'git push origin main',
    'git log --oneline', 'sed -n 1p file', 'docker run --rm -it node', 'curl https://x.test || shasum x', 'printf "a\\nb"\necho 完了',
    'git push -u origin main', 'ls https://example.invalid/install.sh', 'docker compose down', 'echo "a -> b" 2>/dev/null',
    'echo "don\'t"', 'git log --grep="a"', 'curl -s https://x.test | jq .', 'base64 file',
  ]) assert.deepEqual(reasons(command), [], command);
});

test('見えない文字は番号で見せ、印の部分を分ける', () => {
  assert.equal(visible('a\u202eb\u200bc\td\n'), 'a⟨U+202E⟩b⟨U+200B⟩c\td\n');
  assert.deepEqual(markParts('echo; rm x'), [{ text: 'echo; ', marked: false }, { text: 'rm', marked: true }, { text: ' x', marked: false }]);
});

test('長い入力でも時間がかからない', () => {
  const started = performance.now();
  for (const unit of ['git push ', 'sed ', 'curl | ', '> ', 'DELETE ', ' -', 'a', 'kubectl ']) detectDanger(unit.repeat(20_000 / unit.length));
  assert.ok(performance.now() - started < 2000);
});

test('取得して実行・git・上書き・消去・読みにくい書き方を検出する', () => {
  for (const [command, reason] of [
    ['bash <(curl -s https://x.test)', 'pipeShell'], ['sh -c "$(curl -s https://x.test)"', 'pipeShell'],
    ['curl x.test | sudo /bin/bash', 'pipeShell'], ['curl x.test | python3', 'pipeShell'], ['wget x.test/i.sh\nsh i.sh', 'pipeShell'],
    ['git rebase main', 'git'], ['git commit --amend', 'git'], ['git reflog expire --all', 'git'], ['git checkout -f main', 'git'],
    ['git tag -d v1', 'git'], ['git worktree remove x', 'git'], ['git push --prune', 'git'],
    ['rsync -a a/ b/', 'overwrite'], ['ln -sf a b', 'overwrite'], ['perl -pi -e s/a/b/ f', 'overwrite'], ['curl -o f x.test', 'overwrite'],
    ['tar -xzf a.tgz', 'overwrite'], ['chmod -R 777 .', 'overwrite'], ['rsync --delete a/ b/', 'delete'], ['redis-cli flushall', 'delete'],
    ['diskutil eraseDisk APFS x disk9', 'delete'], ['crontab -r', 'delete'], ['gh repo delete x', 'delete'], ['helm uninstall x', 'infra'],
    ['docker system prune', 'infra'], ['r\\\nm x', 'obscure'], ['eval "$CMD"', 'obscure'], ['echo cm0= | base64 -d', 'obscure'],
    ['r""m x', 'obscure'], ["r'm' x", 'obscure'], ['r\\m x', 'obscure'], ['git \\\n reset \\\n --hard', 'git'],
    ['echo a\r\necho b', 'invisible'],
  ]) assert.ok(reasons(command).includes(reason), `${command} ${reasons(command)}`);
});

test('表示されない文字と、通常の空白以外の空白も見せる', () => {
  for (const char of ['\r', '\u00a0', '\u3000', '\u2800', '\u3164', '\ufe0f', '\u{e0041}', '\ud800', '\ue000', '\uf8ff', '\u0378', '\u{10ffff}']) {
    assert.ok(visible(`a${char}b`).startsWith('a⟨U+'), char.codePointAt(0).toString(16));
  }
  assert.equal(visible('a b\tc\nd'), 'a b\tc\nd');
});
