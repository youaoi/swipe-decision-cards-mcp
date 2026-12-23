import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { startApp } from '../src/app.mjs';
import { restoreBackup } from '../src/backup.mjs';
import { interruptedRestore } from '../src/restore-marker.mjs';
import { createStore } from '../src/store.mjs';
import { translator } from '../src/web/i18n.js';
import { cli, setup, sha256, snapshot } from './ops-helper.mjs';

const schema = (file) => {
  const db = new DatabaseSync(file, { readOnly: true });
  const rows = db.prepare('SELECT sql FROM sqlite_master ORDER BY name').all().map((r) => r.sql);
  db.close();
  return rows;
};

test('稼働中の控えから、カード・添付・設定が戻る。古いログインと未送信の通知は無効になる', async (t) => {
  const { app, dir, dataDir, stop, seed } = await setup(t);
  const id = await seed();
  const { db } = app.store;
  app.store.updateSettings({ project_order: 'name' });
  db.prepare("INSERT INTO auth_credentials VALUES('cred', x'00', 0, '[]', 'iPhone', 0, '2026-01-01', '2026-01-01')").run();
  db.prepare("INSERT INTO auth_sessions VALUES('h', 'cred', 1, 1)").run();
  db.prepare("INSERT INTO auth_codes(hash, expires_at) VALUES('h', 1)").run();
  app.store.enqueue(id, 1, 0);
  app.store.addNotice('auth.reset', {});
  const before = schema(path.join(dataDir, 'system.sqlite'));

  const out = path.join(dir, 'backup');
  const made = await cli(['backup', '--data-dir', dataDir, '--out', out]);
  assert.equal(made.status, 0, made.out);
  assert.deepEqual(schema(path.join(dataDir, 'system.sqlite')), before);
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.files.map((f) => f.path.split('/')[0]), ['system.sqlite', 'projects', 'files']);
  assert.equal(fs.statSync(out).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(out, 'system.sqlite')).mode & 0o777, 0o600);
  assert.equal((await cli(['backup', '--data-dir', dataDir, '--out', out])).status, 1, '中身がある場所には作らない');
  assert.equal((await cli(['backup', '--data-dir', dataDir, '--out', path.join(dataDir, 'b')])).status, 1, 'データの中には作らない');

  // 稼働中は復元しない
  app.store.updateSettings({ project_order: 'manual' });
  const busy = await cli(['restore', out, '--data-dir', dataDir, '--yes']);
  assert.equal(busy.status, 1);
  assert.match(busy.out, /in use/);
  assert.equal(app.store.getSettings().project_order, 'manual');
  assert.ok(!fs.readdirSync(dataDir).some((n) => n.startsWith('.before-restore')));

  await stop();
  const untouched = snapshot(dataDir);
  const preview = await cli(['restore', out, '--data-dir', dataDir]);
  assert.equal(preview.status, 2, preview.out);
  assert.match(preview.out, /1 cards, devices: iPhone/);
  assert.deepEqual(snapshot(dataDir), untouched);

  fs.rmSync(path.join(dataDir, 'files'), { recursive: true });
  const restored = await cli(['restore', out, '--data-dir', dataDir, '--yes']);
  assert.equal(restored.status, 0, restored.out);
  const saved = fs.readdirSync(dataDir).find((n) => n.startsWith('.before-restore'));
  assert.ok(fs.existsSync(path.join(dataDir, saved, 'system.sqlite')), '今のデータは退避して残す');
  assert.ok(!fs.existsSync(path.join(dataDir, '.restore-tmp')));

  const store = createStore({ dataDir, lang: 'en' });
  t.after(() => store.close());
  assert.equal(store.getSettings().project_order, 'name');
  const card = store.getCard(id);
  assert.equal(card.title, 'T');
  assert.equal(fs.readFileSync(store.attachmentFile('game', card.attachments[0].id).filePath, 'utf8'), 'attachment body');
  const count = (sql) => store.db.prepare(sql).get().n;
  assert.equal(count('SELECT COUNT(*) AS n FROM auth_sessions'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM auth_codes'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM auth_credentials'), 1);
  assert.equal(store.pendingNotifications().length, 0);
  assert.equal(store.dueNotices().length, 0);
});

test('新しい場所への復元と --keep-sessions', async (t) => {
  const { app, dir, dataDir, seed } = await setup(t);
  await seed();
  app.store.db.prepare("INSERT INTO auth_sessions VALUES('h', 'cred', 1, 1)").run();
  const out = path.join(dir, 'backup');
  assert.equal((await cli(['backup', '--data-dir', dataDir, '--out', out])).status, 0);
  const fresh = path.join(dir, 'fresh');
  const result = await cli(['restore', out, '--data-dir', fresh, '--yes', '--keep-sessions']);
  assert.equal(result.status, 0, result.out);
  const db = new DatabaseSync(path.join(fresh, 'system.sqlite'), { readOnly: true });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 1);
  db.close();
});

test('改ざん・リンク・パスの抜け出し・trigger・新しい版の控えは、何も変えずに拒否する', async (t) => {
  const { dir, dataDir, stop, seed } = await setup(t);
  await seed();
  const good = path.join(dir, 'backup');
  assert.equal((await cli(['backup', '--data-dir', dataDir, '--out', good])).status, 0);
  await stop();
  const untouched = snapshot(dataDir);

  const rejects = async (change, pattern) => {
    const bad = path.join(dir, 'bad');
    fs.rmSync(bad, { recursive: true, force: true });
    fs.cpSync(good, bad, { recursive: true });
    const file = path.join(bad, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    change(bad, manifest);
    fs.writeFileSync(file, JSON.stringify(manifest));
    const result = await cli(['restore', bad, '--data-dir', dataDir, '--yes']);
    assert.equal(result.status, 1, result.out);
    assert.match(result.out, pattern);
    assert.deepEqual(snapshot(dataDir), untouched);
  };
  const attachment = (m) => m.files.find((f) => f.path.startsWith('files/'));

  await rejects((bad, m) => fs.appendFileSync(path.join(bad, attachment(m).path), 'x'), /verification/);
  await rejects((bad, m) => {
    const target = path.join(bad, attachment(m).path);
    fs.renameSync(target, `${target}.real`);
    fs.symlinkSync(`${target}.real`, target);
  }, /verification/);
  await rejects((bad, m) => { attachment(m).path = 'files/../../keys'; }, /verification/);
  await rejects((bad, m) => {
    const file = path.join(bad, 'system.sqlite');
    const db = new DatabaseSync(file);
    db.exec('CREATE TRIGGER evil AFTER INSERT ON settings BEGIN DELETE FROM projects; END');
    db.close();
    Object.assign(m.files[0], { size: fs.statSync(file).size, sha256: sha256(file) });
  }, /verification/);
  await rejects((bad, m) => { m.version = '99.0.0'; }, /newer than this command/);
  const empty = path.join(dir, 'empty');
  fs.mkdirSync(empty);
  const result = await cli(['restore', empty, '--data-dir', dataDir, '--yes']);
  assert.equal(result.status, 1);
  assert.match(result.out, /No manifest\.json/);
});

// 控えを1つ作り、サーバーを止めた状態にする
async function stopped(t) {
  const s = await setup(t);
  const id = await s.seed();
  const out = path.join(s.dir, 'backup');
  const made = await cli(['backup', '--data-dir', s.dataDir, '--out', out]);
  assert.equal(made.status, 0, made.out);
  await s.stop();
  return { ...s, id, out };
}

// 控えの DB を書き換えて、manifest も合わせる
function editDb(backup, rel, sql) {
  const file = path.join(backup, rel);
  const db = new DatabaseSync(file);
  db.exec(sql);
  db.close();
  const manifestFile = path.join(backup, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  Object.assign(manifest.files.find((f) => f.path === rel), { size: fs.statSync(file).size, sha256: sha256(file) });
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
}

test('復元先は、空か新しいフォルダ、またはデータの場所だけ', async (t) => {
  const { dir, dataDir, out } = await stopped(t);
  const rejects = async (args, pattern) => {
    const result = await cli(['restore', out, ...args, '--yes']);
    assert.equal(result.status, 1, result.out);
    assert.match(result.out, pattern);
  };
  await rejects(['--data-dir', ''], /is empty/);
  const other = path.join(dir, 'other');
  fs.mkdirSync(path.join(other, 'files'), { recursive: true });
  fs.writeFileSync(path.join(other, 'files', 'mine.txt'), 'x');
  await rejects(['--data-dir', other], /neither a new or empty folder/);
  assert.deepEqual(fs.readdirSync(other), ['files']);
  await rejects(['--data-dir', out], /is a backup folder/);
  await rejects(['--data-dir', path.join(out, 'sub')], /overlaps/);
  await rejects(['--data-dir', dir], /overlaps/);
  const preview = await cli(['restore', out, '--data-dir', dataDir]);
  assert.ok(preview.out.includes(`Restore into: ${dataDir}`), preview.out);
  const empty = path.join(dir, 'empty');
  fs.mkdirSync(empty);
  assert.equal((await cli(['restore', out, '--data-dir', empty, '--yes'])).status, 0);
  const noDir = await cli(['restore']);
  assert.match(noDir.out, /restore needs <backup-dir>/);
});

test('索引にないカードを補い、Slack の未送信分は送らない', async (t) => {
  const { dir, id, out } = await stopped(t);
  editDb(out, 'system.sqlite', `DELETE FROM card_index;
    INSERT INTO slack_posts(card_id, ts, dirty, due_at) VALUES('c_posted', '1.2', 2, 5);
    INSERT INTO slack_posts(card_id, dirty) VALUES('c_never', 1)`);
  const fresh = path.join(dir, 'fresh');
  const result = await cli(['restore', out, '--data-dir', fresh, '--yes']);
  assert.equal(result.status, 0, result.out);
  const store = createStore({ dataDir: fresh, lang: 'en' });
  t.after(() => store.close());
  assert.equal(store.getCard(id).title, 'T');
  assert.equal(store.slackDue().length, 0);
  // 起動時の「出せなかったカードのやり直し」でも消えない
  store.slackForgetFailed();
  assert.equal(store.slackPost('c_never').dirty, 0);
  assert.equal(store.slackPost('c_posted').ts, '1.2');
});

test('manifest の版と日時は、決まった形だけを受ける', async (t) => {
  const { dir, out } = await stopped(t);
  const file = path.join(out, 'manifest.json');
  const original = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const change of [{ version: '0.1.0\u001b[2J' }, { version: '1' }, { created_at: 'March 1, 2026 \u001b' }, { created_at: '2026-01-01' }]) {
    fs.writeFileSync(file, JSON.stringify({ ...original, ...change }));
    const result = await cli(['restore', out, '--data-dir', path.join(dir, 'fresh'), '--yes']);
    assert.equal(result.status, 1, result.out);
    assert.match(result.out, /verification failed|failed verification/);
  }
});

test('壊れた現在の DB への復元は、--force-damaged がなければ進まない', async (t) => {
  const { dataDir, out } = await stopped(t);
  for (const name of ['system.sqlite-wal', 'system.sqlite-shm']) fs.rmSync(path.join(dataDir, name), { force: true });
  fs.writeFileSync(path.join(dataDir, 'system.sqlite'), 'broken '.repeat(200));
  const refused = await cli(['restore', out, '--data-dir', dataDir, '--yes']);
  assert.equal(refused.status, 1, refused.out);
  assert.match(refused.out, /--force-damaged/);
  const forced = await cli(['restore', out, '--data-dir', dataDir, '--yes', '--force-damaged']);
  assert.equal(forced.status, 0, forced.out);
});

test('下の階層のリンクは控えを中止し、失敗した控えは残さない。添付の欠けは知らせる', async (t) => {
  const { dir, dataDir, seed } = await setup(t);
  await seed();
  const out = path.join(dir, 'parent', 'backup');
  const backup = () => cli(['backup', '--data-dir', dataDir, '--out', out]);
  const link = path.join(dataDir, 'files', 'game', 'linked');
  fs.symlinkSync(dir, link);
  const linked = await backup();
  assert.equal(linked.status, 1);
  assert.match(linked.out, /symbolic link/);
  fs.rmSync(link);

  const broken = path.join(dataDir, 'projects', 'zz.sqlite');
  fs.writeFileSync(broken, 'broken '.repeat(200));
  assert.equal((await backup()).status, 1);
  assert.ok(!fs.existsSync(path.join(dir, 'parent')), '作ったフォルダは消す');
  fs.mkdirSync(out, { recursive: true });
  assert.equal((await backup()).status, 1);
  assert.deepEqual(fs.readdirSync(out), [], '元からあったフォルダは、中身だけを消す');
  fs.rmSync(broken);

  const [card] = fs.readdirSync(path.join(dataDir, 'files', 'game'));
  fs.rmSync(path.join(dataDir, 'files', 'game', card), { recursive: true });
  const missing = await backup();
  assert.equal(missing.status, 0, missing.out);
  assert.match(missing.out, /1 attachment file\(s\) are missing/);
});

test('入れ替えの途中で失敗したら戻す。戻せなければ目印が残り、起動・restore・doctor が止まる', async (t) => {
  const { dataDir, apiKeyFile, out } = await stopped(t);
  const tr = translator('en');
  const rename = fs.renameSync;
  const run = (failing) => {
    let calls = 0;
    const mock = t.mock.method(fs, 'renameSync', (from, to) => {
      calls += 1;
      if (failing(calls)) throw new Error('disk error');
      rename(from, to);
    });
    try {
      assert.throws(() => restoreBackup({ t: tr, dataDir, from: out, yes: true, log: () => {} }), (error) => Boolean(error.key));
    } finally {
      mock.mock.restore();
    }
  };
  const before = snapshot(dataDir);
  run((n) => n === 3);
  assert.deepEqual(snapshot(dataDir), before);
  assert.equal(interruptedRestore(dataDir), null);

  run((n) => n >= 3);
  const found = interruptedRestore(dataDir);
  assert.match(found.before, /\.before-restore-/);
  await assert.rejects(startApp({ dataDir, apiKeyFile, mcpPort: 0, webPort: 0 }), /restore was interrupted/);
  for (const [args, status] of [[['restore', out, '--yes'], 1], [['backup'], 1], [['doctor', '--api-key-file', apiKeyFile], 2]]) {
    const result = await cli([...args, '--data-dir', dataDir]);
    assert.equal(result.status, status, result.out);
    assert.match(result.out, /restore was interrupted/);
  }
});

test('restore は同時に1つだけ。稼働中でも内容の表示はできる', async (t) => {
  const { dir, dataDir, stop, seed } = await setup(t);
  await seed();
  const out = path.join(dir, 'backup');
  assert.equal((await cli(['backup', '--data-dir', dataDir, '--out', out])).status, 0);
  const running = await cli(['restore', out, '--data-dir', dataDir]);
  assert.equal(running.status, 2, running.out);
  assert.match(running.out, /server is running/);
  await stop();
  const fresh = path.join(dir, 'fresh');
  fs.mkdirSync(path.join(fresh, '.restore-tmp'), { recursive: true });
  const other = new DatabaseSync(path.join(fresh, '.restore-lock'));
  other.exec('BEGIN EXCLUSIVE');
  const busy = await cli(['restore', out, '--data-dir', fresh, '--yes']);
  assert.equal(busy.status, 1, busy.out);
  assert.match(busy.out, /Another restore/);
  assert.ok(fs.existsSync(path.join(fresh, '.restore-tmp')), '実行中の restore の作業場所は消さない');
  other.close();
  const done = await cli(['restore', out, '--data-dir', fresh, '--yes']);
  assert.equal(done.status, 0, done.out);
});
