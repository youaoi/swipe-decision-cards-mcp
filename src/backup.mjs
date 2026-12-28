// 控えの作成と復元。createStore は開くだけで表の移行が走るので使わず、DB を直接開く
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { defaults, startLanguage } from './app.mjs';
import { UserError, fail } from './errors.mjs';
import { interruptedRestore, markerFile } from './restore-marker.mjs';
import { translator } from './web/i18n.js';

const FORMAT = 1;
const SLUG = '[a-z0-9][a-z0-9-]{0,39}';
const DB_PATH = new RegExp(`^(system\\.sqlite|projects/${SLUG}\\.sqlite)$`);
const FILE_PATH = new RegExp(`^files/${SLUG}/c_[a-f0-9]+/up_[a-f0-9]+$`);
const SIDECARS = ['-wal', '-shm', '-journal'];
// manifest の値は画面に出し、比較にも使うので、この形だけを受ける
const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}(-[0-9A-Za-z.-]{1,40})?$/;
const CREATED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export const packageVersion = () => JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
export function dataDirFrom(values) {
  const dir = values['data-dir'] ?? process.env.CARDS_DATA_DIR ?? defaults.dataDir;
  // 空文字は今のフォルダになり、関係のない場所を対象にしてしまう
  if (!dir) fail('cli.emptyDataDir');
  return path.resolve(dir);
}

function assertNotInterrupted(dataDir) {
  const found = interruptedRestore(dataDir);
  if (found) fail('cli.restoreInterrupted', found);
}

// データの持ち主と違うユーザー（root など）が開くと、持ち主の違う WAL ができて、サービスが読めなくなる
export function ownedByOther(dataDir) {
  const uid = process.getuid?.();
  if (uid === undefined) return false;
  return [dataDir, path.join(dataDir, 'system.sqlite')].some((p) => fs.existsSync(p) && fs.statSync(p).uid !== uid);
}

export function readDb(file, read) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=3000');
    return read(db);
  } finally {
    db.close();
  }
}

export const hasTable = (db, name) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));

// 表示の言語は、画面で選んだもの。読めなければ起動時と同じ決め方
export function cliTranslator(values) {
  let saved;
  try {
    const dataDir = dataDirFrom(values);
    const file = path.join(dataDir, 'system.sqlite');
    if (fs.existsSync(file) && !ownedByOther(dataDir)) {
      saved = readDb(file, (db) => db.prepare("SELECT value FROM settings WHERE key = 'language'").get()?.value);
    }
  } catch {
    saved = undefined;
  }
  let fallback = 'en';
  try {
    fallback = startLanguage(values.lang ?? process.env.CARDS_LANG);
  } catch {
    // 不正な言語の指定は doctor が知らせる
  }
  return translator(saved || fallback);
}

// 失敗は文面にして終了コード 1 にする
export function report(t, error) {
  console.error(error instanceof UserError ? t(error.key, error.params) : t('cli.error', { message: error.message }));
  process.exitCode = 1;
}

export const stamp = (date = new Date()) => {
  const two = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
};

function sha256(file) {
  const hash = crypto.createHash('sha256');
  const buffer = Buffer.alloc(1 << 20);
  const fd = fs.openSync(file, 'r');
  try {
    for (let n; (n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

// まだ無いパスも、実在する親のリンクをたどって比べられる形にする
function realTarget(target) {
  if (fs.existsSync(target)) return fs.realpathSync.native(target);
  return path.join(realTarget(path.dirname(target)), path.basename(target));
}

function inside(parent, child) {
  const relative = path.relative(realTarget(parent), realTarget(child));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

const entries = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []);

// 中身が黙って抜けないように、どの階層でもリンクがあれば止める
function assertNoLinks(target) {
  const info = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!info) return;
  if (info.isSymbolicLink()) fail('cli.backupLink', { path: target });
  if (info.isDirectory()) {
    for (const name of fs.readdirSync(target)) assertNoLinks(path.join(target, name));
  }
}

// 控えに入れる相対パス。順番は system → projects → files（索引だけあって本体がない状態と、添付の不足を避ける）
function sources(dataDir) {
  const list = () => entries(path.join(dataDir, 'projects'))
    .filter((e) => e.isFile() && DB_PATH.test(`projects/${e.name}`)).map((e) => `projects/${e.name}`);
  const files = () => {
    const out = [];
    const dirs = (rel) => entries(path.join(dataDir, rel)).filter((e) => e.isDirectory()).map((e) => `${rel}/${e.name}`);
    for (const card of dirs('files').flatMap(dirs)) {
      for (const e of entries(path.join(dataDir, card))) {
        if (e.isFile() && FILE_PATH.test(`${card}/${e.name}`)) out.push(`${card}/${e.name}`);
      }
    }
    return out;
  };
  return { list, files };
}

// DB には添付の行があるのに、ファイルがないもの
function missingAttachments(dir, files) {
  const copied = new Set(files.map((f) => f.path));
  return files.filter((f) => f.path.startsWith('projects/')).flatMap((f) => {
    const slug = path.basename(f.path, '.sqlite');
    return readDb(path.join(dir, f.path), (db) => [
      ...(hasTable(db, 'attachments') ? db.prepare('SELECT card_id, id FROM attachments').all() : []),
      // 回答に添えた画像
      ...(hasTable(db, 'responses') && db.prepare("SELECT 1 FROM pragma_table_info('responses') WHERE name = 'attachments'").get()
        ? db.prepare('SELECT card_id, attachments FROM responses WHERE attachments IS NOT NULL').all()
          .flatMap((r) => JSON.parse(r.attachments).map((a) => ({ card_id: r.card_id, id: a.id })))
        : []),
    ])
      .map((row) => `files/${slug}/${row.card_id}/${row.id}`)
      .filter((rel) => !copied.has(rel));
  });
}

// 失敗した控えは、自分が作った分だけを消す（秘密が入るので残さない）
function discard(dir, firstCreated) {
  if (!firstCreated) {
    for (const name of ['system.sqlite', 'projects', 'files', 'manifest.json.tmp', 'manifest.json']) {
      fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    }
    return;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  for (let parent = path.dirname(dir); parent.startsWith(firstCreated) && !fs.readdirSync(parent).length; parent = path.dirname(parent)) {
    fs.rmdirSync(parent);
  }
}

export function createBackup({ dataDir, out, version = packageVersion() }) {
  assertNotInterrupted(dataDir);
  const system = path.join(dataDir, 'system.sqlite');
  if (!fs.existsSync(system)) fail('cli.noData', { dir: dataDir });
  if (ownedByOther(dataDir)) fail('cli.otherOwner', { dir: dataDir });
  const created = new Date();
  const dir = path.resolve(out ?? path.join(`${dataDir}-backups`, `cards-backup-${stamp(created)}`));
  if (inside(dataDir, dir)) fail('cli.backupInside', { dir });
  if (fs.existsSync(dir) && (!fs.statSync(dir).isDirectory() || fs.readdirSync(dir).length)) fail('cli.backupNotEmpty', { dir });
  for (const name of ['projects', 'files']) assertNoLinks(path.join(dataDir, name));

  const umask = process.umask(0o077);
  try {
    const firstCreated = fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(dir, 0o700);
      const from = sources(dataDir);
      const files = [];
      const add = (rel, write) => {
        const target = path.join(dir, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
        write(path.join(dataDir, rel), target);
        fs.chmodSync(target, 0o600);
        files.push({ path: rel, size: fs.statSync(target).size, sha256: sha256(target) });
      };
      // サーバーが動いたままでも、ひとまとまりの内容を写せる
      const vacuum = (source, target) => readDb(source, (db) => db.prepare('VACUUM INTO ?').run(target));
      add('system.sqlite', vacuum);
      for (const rel of from.list()) add(rel, vacuum);
      for (const rel of from.files()) add(rel, (source, target) => fs.copyFileSync(source, target));
      const missing = missingAttachments(dir, files);
      // manifest がない控えは未完成とみなすので、最後に書く
      const manifest = { format: FORMAT, version, created_at: created.toISOString(), files };
      const tmp = path.join(dir, 'manifest.json.tmp');
      fs.writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(tmp, path.join(dir, 'manifest.json'));
      return { dir, manifest, missing };
    } catch (error) {
      discard(dir, firstCreated);
      throw error;
    }
  } finally {
    process.umask(umask);
  }
}

export function printBackup(t, { dir, manifest, missing }) {
  console.log(t('cli.backupDone', { dir, files: manifest.files.length }));
  if (missing.length) console.error(t('cli.backupMissing', { count: missing.length, paths: missing.join('\n') }));
}

export function runBackup(values) {
  const t = cliTranslator(values);
  try {
    printBackup(t, createBackup({ dataDir: dataDirFrom(values), out: values.out }));
    console.log(t('cli.backupSecrets'));
  } catch (error) {
    report(t, error);
  }
}

export function compareVersions(a, b) {
  const parts = (v) => String(v).split(/[-+]/)[0].split('.').map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i += 1) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  }
  return 0;
}

function readManifest(dir) {
  const file = path.join(dir, 'manifest.json');
  if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) fail('cli.restoreNoManifest', { dir });
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    fail('cli.restoreInvalid', { path: 'manifest.json' });
  }
  const { version, created_at: createdAt } = manifest ?? {};
  if (manifest?.format !== FORMAT || !Array.isArray(manifest.files)
    || typeof version !== 'string' || !VERSION.test(version)
    || typeof createdAt !== 'string' || !CREATED_AT.test(createdAt) || Number.isNaN(Date.parse(createdAt))) {
    fail('cli.restoreInvalid', { path: 'manifest.json' });
  }
  if (compareVersions(version, packageVersion()) > 0) fail('cli.restoreNewer', { version, current: packageVersion() });
  const seen = new Set();
  for (const item of manifest.files) {
    const rel = item?.path;
    if (typeof rel !== 'string' || !(DB_PATH.test(rel) || FILE_PATH.test(rel)) || seen.has(rel)) {
      fail('cli.restoreInvalid', { path: JSON.stringify(rel ?? null) });
    }
    seen.add(rel);
  }
  if (!seen.has('system.sqlite')) fail('cli.restoreInvalid', { path: 'system.sqlite' });
  return manifest;
}

// 途中のフォルダも含めて、リンクは受け付けない
function verifyFiles(dir, manifest) {
  for (const item of manifest.files) {
    let current = dir;
    const parts = item.path.split('/');
    for (const [i, part] of parts.entries()) {
      current = path.join(current, part);
      const info = fs.lstatSync(current, { throwIfNoEntry: false });
      if (!info || !(i === parts.length - 1 ? info.isFile() : info.isDirectory())) fail('cli.restoreInvalid', { path: item.path });
    }
    if (fs.statSync(current).size !== item.size || sha256(current) !== item.sha256) fail('cli.restoreInvalid', { path: item.path });
  }
  for (const item of manifest.files.filter((f) => DB_PATH.test(f.path))) {
    let ok = false;
    try {
      ok = readDb(path.join(dir, item.path), (db) => db.prepare('PRAGMA quick_check').get().quick_check === 'ok'
        && !db.prepare("SELECT 1 FROM sqlite_master WHERE type IN ('trigger', 'view')").get());
    } catch {
      ok = false;
    }
    if (!ok) fail('cli.restoreInvalid', { path: item.path });
  }
}

// カード数と登録端末名
function summary(systemFile) {
  return readDb(systemFile, (db) => ({
    cards: hasTable(db, 'card_index') ? db.prepare('SELECT COUNT(*) AS n FROM card_index').get().n : 0,
    devices: (hasTable(db, 'auth_credentials') ? db.prepare('SELECT name FROM auth_credentials ORDER BY created_at').all() : [])
      .map((row) => String(row.name).replace(/[\p{Cc}\p{Cf}]/gu, '')).join(', ') || '-',
  }));
}

// ほかのプロセス（サーバーや wait）が開いていれば busy。開けないなら damaged
export function lockState(system) {
  let db;
  try {
    db = new DatabaseSync(system);
    db.exec('PRAGMA busy_timeout=0; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT');
    return 'free';
  } catch (error) {
    // 下位8ビットが 5 なら SQLITE_BUSY
    return (error.errcode & 0xff) === 5 ? 'busy' : 'damaged';
  } finally {
    db?.close();
  }
}

// 壊れていると停止を確かめられないので、明示の指定がなければ復元しない
function assertStopped(t, system, { yes, forceDamaged }) {
  if (!fs.existsSync(system)) return;
  const state = lockState(system);
  if (state === 'busy') {
    // 控えの中身を見るだけなら、サーバーを止めなくてよい
    if (yes) fail('cli.restoreRunning');
    console.error(t('cli.restoreRunningPreview'));
    return;
  }
  if (state !== 'damaged') return;
  if (yes && !forceDamaged) fail('cli.restoreDamaged');
  console.error(t('cli.restoreCurrentBroken'));
}

// 無関係なフォルダのファイルを退避したり、控えを自分で壊したりしないようにする
function assertTarget(dataDir, backupDir) {
  if (fs.existsSync(path.join(dataDir, 'manifest.json'))) fail('cli.restoreTargetBackup', { dir: dataDir });
  if (inside(dataDir, backupDir) || inside(backupDir, dataDir)) fail('cli.restoreOverlap', { dir: dataDir });
  const info = fs.statSync(dataDir, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isDirectory() || (!fs.existsSync(path.join(dataDir, 'system.sqlite'))
    && fs.readdirSync(dataDir).some((name) => name !== '.restore-tmp' && !name.startsWith(RESTORE_LOCK)))) fail('cli.restoreTarget', { dir: dataDir });
}

const RESTORE_LOCK = '.restore-lock';

// 同じ data-dir への restore は1つだけ。SQLite のロックは、途中で止まってもプロセスと一緒に外れる
function lockRestore(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, RESTORE_LOCK));
  try {
    db.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    // 下位8ビットが 5 なら SQLITE_BUSY
    if ((error.errcode & 0xff) === 5) fail('cli.restoreOther');
    throw error;
  }
  return () => db.close();
}

// 控えの後の状態に合わせて直し、古いログインと未送信の通知を無効にする
function cleanUp(staging, { keepSessions }) {
  const db = new DatabaseSync(path.join(staging, 'system.sqlite'));
  try {
    // 稼働中の控えでは、system を写した後に作られたカードが索引にないことがある
    if (hasTable(db, 'card_index') && hasTable(db, 'projects')) {
      const index = db.prepare('INSERT OR IGNORE INTO card_index(card_id, project) VALUES(?,?)');
      for (const { slug } of db.prepare('SELECT slug FROM projects').all()) {
        const file = path.join(staging, 'projects', `${slug}.sqlite`);
        if (!DB_PATH.test(`projects/${slug}.sqlite`) || !fs.existsSync(file)) continue;
        const cards = readDb(file, (p) => (hasTable(p, 'cards') ? p.prepare('SELECT id FROM cards').all() : []));
        for (const { id } of cards) index.run(id, slug);
      }
    }
    if (!keepSessions) {
      for (const table of ['auth_sessions', 'auth_codes', 'slack_sessions']) {
        if (hasTable(db, table)) db.exec(`DELETE FROM ${table}`);
      }
    }
    for (const table of ['outbox', 'notices', 'answer_events']) {
      if (hasTable(db, table)) db.prepare(`UPDATE ${table} SET sent_at = ? WHERE sent_at IS NULL`).run(Date.now());
    }
    if (hasTable(db, 'slack_posts')) {
      // 一度も出していない行は、起動時に消されて出し直される（ts が NULL）ので、空文字にする
      db.exec("UPDATE slack_posts SET ts = '' WHERE ts IS NULL; UPDATE slack_posts SET dirty = 0, attempts = 0, due_at = 0");
    }
    if (hasTable(db, 'minatto_posts')) {
      db.exec('UPDATE minatto_posts SET message_id = COALESCE(message_id, 0), result = NULL, dirty = 0, attempts = 0, due_at = 0');
    }
  } finally {
    db.close();
  }
}

// 今のデータは消さずに退避する。data-dir の中だけで移すので、親フォルダに書けなくてもよい
function swap(dataDir, staging) {
  let before = path.join(dataDir, `.before-restore-${stamp()}`);
  for (let i = 2; fs.existsSync(before); i += 1) before = path.join(dataDir, `.before-restore-${stamp()}-${i}`);
  const moved = [];
  const move = (from, to) => {
    fs.renameSync(from, to);
    moved.push([from, to]);
  };
  const marker = markerFile(dataDir);
  let marked = false;
  try {
    fs.mkdirSync(before, { mode: 0o700 });
    // 途中で止まっても分かるように、動かす前に目印を置く
    fs.writeFileSync(marker, `${JSON.stringify({ before })}\n`, { mode: 0o600, flag: 'wx' });
    marked = true;
    for (const name of ['system.sqlite', ...SIDECARS.map((s) => `system.sqlite${s}`), 'projects', 'files', 'incoming']) {
      if (fs.lstatSync(path.join(dataDir, name), { throwIfNoEntry: false })) move(path.join(dataDir, name), path.join(before, name));
    }
    for (const name of ['system.sqlite', 'projects', 'files']) move(path.join(staging, name), path.join(dataDir, name));
    fs.mkdirSync(path.join(dataDir, 'incoming'), { recursive: true, mode: 0o700 });
  } catch (error) {
    try {
      for (const [from, to] of moved.reverse()) fs.renameSync(to, from);
      // ほかの restore が置いた目印は消さない
      if (marked) fs.rmSync(marker, { force: true });
      if (fs.existsSync(before) && !fs.readdirSync(before).length) fs.rmdirSync(before);
    } catch {
      fail('cli.restoreBroken', { dir: before, message: error.message });
    }
    fail('cli.restoreFailed', { message: error.message });
  }
  fs.rmSync(marker, { force: true });
  return before;
}

export function restoreBackup({ t, dataDir, from, yes, keepSessions, forceDamaged, log = console.log }) {
  assertNotInterrupted(dataDir);
  const dir = path.resolve(from);
  const manifest = readManifest(dir);
  verifyFiles(dir, manifest);
  assertTarget(dataDir, dir);
  if (ownedByOther(dataDir)) fail('cli.otherOwner', { dir: dataDir });
  const system = path.join(dataDir, 'system.sqlite');
  assertStopped(t, system, { yes, forceDamaged });
  if (!yes) {
    log(t('cli.restoreTargetIs', { dir: dataDir }));
    log(t('cli.restoreInfoBackup', { at: manifest.created_at, version: manifest.version, ...summary(path.join(dir, 'system.sqlite')) }));
    let current = null;
    try {
      if (fs.existsSync(system)) current = summary(system);
    } catch {
      current = null;
    }
    log(current
      ? t('cli.restoreInfoCurrent', { at: new Date().toISOString(), version: packageVersion(), ...current })
      : t('cli.restoreNoCurrent'));
    log(t('cli.restoreLoses'));
    log(t('cli.restoreNeedYes'));
    return false;
  }
  const umask = process.umask(0o077);
  const staging = path.join(dataDir, '.restore-tmp');
  let unlock;
  try {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    unlock = lockRestore(dataDir);
    assertNotInterrupted(dataDir);
    fs.rmSync(staging, { recursive: true, force: true });
    for (const name of ['projects', 'files']) fs.mkdirSync(path.join(staging, name), { recursive: true, mode: 0o700 });
    for (const item of manifest.files) {
      const target = path.join(staging, item.path);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      fs.copyFileSync(path.join(dir, item.path), target);
      fs.chmodSync(target, 0o600);
    }
    // 確認の後で控えが書き換わっていないように、写したものをもう一度調べる
    verifyFiles(staging, manifest);
    cleanUp(staging, { keepSessions });
    // 写している間に起動されていないか、入れ替える直前にもう一度確かめる
    if (fs.existsSync(system) && lockState(system) === 'busy') fail('cli.restoreRunning');
    const before = swap(dataDir, staging);
    log(t('cli.restoreDone', { dir: dataDir }));
    log(t('cli.restoreMoved', { dir: before }));
    if (!keepSessions) log(t('cli.restoreLoggedOut'));
    return true;
  } finally {
    // ロックを取れなかったときの staging は、実行中の restore のもの
    if (unlock) {
      fs.rmSync(staging, { recursive: true, force: true });
      unlock();
    }
    process.umask(umask);
  }
}

export function runRestore(values, from) {
  const t = cliTranslator(values);
  try {
    const done = restoreBackup({
      t, dataDir: dataDirFrom(values), from, yes: values.yes, keepSessions: values['keep-sessions'], forceDamaged: values['force-damaged'],
    });
    if (!done) process.exitCode = 2;
  } catch (error) {
    report(t, error);
  }
}
