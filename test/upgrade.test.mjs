import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createStore } from '../src/store.mjs';
import { cli, setup } from './ops-helper.mjs';

test('upgrade：成功は 0、更新の失敗は 2（再起動しない）、版の不一致は 3。控えは残る', async (t) => {
  const { dir, dataDir, apiKeyFile, ports, seed } = await setup(t);
  await seed();
  const run = (name, ...extra) => cli(['upgrade', '--data-dir', dataDir, '--api-key-file', apiKeyFile, ...ports,
    '--out', path.join(dir, name), ...extra]);
  const backedUp = (name) => fs.existsSync(path.join(dir, name, 'manifest.json'));

  const ok = await run('one', '--restart-cmd', 'true');
  assert.equal(ok.status, 0, ok.out);
  assert.ok(ok.out.includes(`Data directory to back up: ${dataDir}`), ok.out);
  assert.match(ok.out, /version did not change/);
  assert.ok(backedUp('one'));

  const marker = path.join(dir, 'restarted');
  const failed = await run('two', '--update-cmd', 'false', '--restart-cmd', `touch '${marker}'`);
  assert.equal(failed.status, 2, failed.out);
  assert.ok(!fs.existsSync(marker));
  assert.match(failed.out, /nothing to restore/);
  assert.doesNotMatch(failed.out, /swipe-decision-cards-mcp restore/);
  assert.ok(backedUp('two'));

  const restart = await run('three', '--restart-cmd', 'false');
  assert.equal(restart.status, 3, restart.out);
  assert.match(restart.out, /Restore only if the data is damaged.*restore '.*three' --data-dir '/);

  const mismatch = await run('four', '--restart-cmd', 'true', '--expect-version', '99.0.0', '--health-timeout', '1');
  assert.equal(mismatch.status, 3, mismatch.out);
  assert.match(mismatch.out, /99\.0\.0/);
  assert.ok(backedUp('four'));
});

test('upgrade は、前提がそろわなければ何も変えずに 1', async (t) => {
  const { dir, dataDir, apiKeyFile, ports, stop } = await setup(t);
  const out = path.join(dir, 'backup');
  const base = ['upgrade', '--data-dir', dataDir, '--api-key-file', apiKeyFile, ...ports, '--out', out];
  const noRestart = await cli(base);
  assert.equal(noRestart.status, 1);
  assert.match(noRestart.out, /--restart-cmd/);
  await stop();
  const stopped = await cli([...base, '--restart-cmd', 'true']);
  assert.equal(stopped.status, 1);
  assert.match(stopped.out, /Nothing was changed/);
  assert.ok(!fs.existsSync(out));
});

test('upgrade は、稼働中のサーバーが使っていない data-dir なら控えずに 1', async (t) => {
  const { dir, apiKeyFile, ports, seed } = await setup(t);
  await seed();
  const other = path.join(dir, 'other');
  createStore({ dataDir: other, lang: 'en' }).close();
  const out = path.join(dir, 'backup');
  const run = () => cli(['upgrade', '--data-dir', other, '--api-key-file', apiKeyFile, ...ports, '--out', out, '--restart-cmd', 'true']);
  const unused = await run();
  assert.equal(unused.status, 1, unused.out);
  assert.match(unused.out, /not using the data/);
  // 別のサーバーが開いていても、中身が違えば控えない
  const store = createStore({ dataDir: other, lang: 'en' });
  t.after(() => store.close());
  assert.equal((await run()).status, 1);
  assert.ok(!fs.existsSync(out));
});

test('upgrade の控えには、稼働中の版を記録する。--out の誤用は両方のコマンドを示す', async (t) => {
  const { dir, dataDir, apiKeyFile, ports, app } = await setup(t);
  assert.ok(app);
  const out = path.join(dir, 'backup');
  const result = await cli(['upgrade', '--data-dir', dataDir, '--api-key-file', apiKeyFile, ...ports, '--out', out, '--restart-cmd', 'true']);
  assert.equal(result.status, 0, result.out);
  const running = /Done: (\S+) →/.exec(result.out)[1];
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8')).version, running);
  assert.match((await cli(['doctor', '--out', 'x'])).out, /--out is only for backup and upgrade/);
});

test('upgrade は、プロジェクトの一覧が同じ写しを、稼働中のデータと取り違えない', async (t) => {
  const { app, dir, dataDir, apiKeyFile, ports, seed } = await setup(t);
  await seed();
  const copy = path.join(dir, 'copy');
  fs.cpSync(dataDir, copy, { recursive: true });
  const store = createStore({ dataDir: copy, lang: 'en' });
  t.after(() => store.close());
  assert.ok(app);
  const out = path.join(dir, 'backup');
  const result = await cli(['upgrade', '--data-dir', copy, '--api-key-file', apiKeyFile, ...ports, '--out', out, '--restart-cmd', 'true']);
  assert.equal(result.status, 1, result.out);
  assert.match(result.out, /not using the data/);
  assert.ok(!fs.existsSync(out));
});
