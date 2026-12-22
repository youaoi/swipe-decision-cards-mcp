// 控え → 更新 → 再起動 → 確認。導入の形ごとの再起動の方法は持たず、コマンドを受け取る。失敗しても自動では戻さない。
// 更新で自分のファイルが差し替わるので、更新コマンドより後で使うモジュールは最初に読み込んでおく
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cliTranslator, createBackup, dataDirFrom, lockState, ownedByOther, packageVersion, printBackup, readDb, report } from './backup.mjs';
import { callTool, connect } from './client.mjs';
import { portsFrom, probe, serverVersion } from './doctor.mjs';
import { fail } from './errors.mjs';
import { quote } from './wait.mjs';

// コマンド文字列は秘密を含むことがあるので、表示しない
const runShell = (command) => spawnSync(command, { shell: true, stdio: 'inherit' }).status === 0;

async function runningVersion(ports, apiKeyFile) {
  if (await probe('127.0.0.1', ports.mcp) !== 'up' || await probe('127.0.0.1', ports.web) !== 'up') return null;
  try {
    return await serverVersion({ mcpPort: ports.mcp, apiKeyFile });
  } catch {
    return null;
  }
}

// 別の場所を控えないように、指定の data-dir を稼働中のサーバーが使っているかを確かめる。
// 開いているプロセスがあり、サーバーが返すファイルの目印と一致すること。
// 目印を返さない版（0.12.0 以前）では、プロジェクトの一覧を比べる
async function usedByServer(dataDir, ports, apiKeyFile) {
  const system = path.join(dataDir, 'system.sqlite');
  if (lockState(system) !== 'busy') return false;
  const conn = connect({ url: `http://127.0.0.1:${ports.mcp}`, apiKeyFile });
  const { server, projects } = await callTool(conn, 'get_settings');
  if (server?.data_id) {
    const { dev, ino } = fs.statSync(system, { bigint: true });
    return server.data_id === `${dev}:${ino}`;
  }
  const served = projects.map((p) => p.slug).sort();
  const stored = readDb(system, (db) => db.prepare('SELECT slug FROM projects').all()).map((p) => p.slug).sort();
  return served.join() === stored.join();
}

export async function runUpgrade(values) {
  const t = cliTranslator(values);
  let backupDir;
  // 失敗の種類ごとの終了コード。1 = 何も変えていない、2 = 更新に失敗、3 = 再起動か確認に失敗
  const hint = () => console.error(t('cli.upgrade.restoreHint', { dir: quote(backupDir), data: quote(dataDirFrom(values)) }));
  const stop = (code, key, params) => {
    console.error(t(key, params));
    // 2 は再起動していないので、データは変わっていない
    if (code === 2) console.error(t('cli.upgrade.noRestoreNeeded', { dir: backupDir }));
    else hint();
    process.exitCode = code;
  };
  try {
    const restart = values['restart-cmd'] ?? process.env.CARDS_RESTART_CMD;
    const update = values['update-cmd'] ?? process.env.CARDS_UPDATE_CMD;
    const apiKeyFile = values['api-key-file'] ?? process.env.CARDS_API_KEY_FILE;
    const timeout = Number(values['health-timeout'] ?? 60);
    if (!restart) fail('cli.upgrade.needRestart');
    if (!apiKeyFile) fail('cli.upgrade.needKey');
    if (!Number.isFinite(timeout) || timeout <= 0) fail('cli.upgrade.badTimeout');
    const ports = portsFrom(values);
    const before = await runningVersion(ports, apiKeyFile);
    if (!before) fail('cli.upgrade.notRunning');

    const dataDir = dataDirFrom(values);
    if (!fs.existsSync(path.join(dataDir, 'system.sqlite'))) fail('cli.noData', { dir: dataDir });
    if (ownedByOther(dataDir)) fail('cli.otherOwner', { dir: dataDir });
    console.log(t('cli.upgrade.target', { dir: dataDir }));
    if (!await usedByServer(dataDir, ports, apiKeyFile)) fail('cli.upgrade.otherData', { dir: dataDir });

    // 控えを書いたのは稼働中の版のサーバーなので、その版を記録する
    const backup = createBackup({ dataDir, out: values.out, version: before });
    backupDir = backup.dir;
    printBackup(t, backup);

    if (update) {
      console.log(t('cli.upgrade.updating'));
      if (!runShell(update)) return stop(2, 'cli.upgrade.updateFailed');
    }
    console.log(t('cli.upgrade.restarting'));
    if (!runShell(restart)) return stop(3, 'cli.upgrade.restartFailed');

    let expected = values['expect-version'];
    try {
      expected ??= packageVersion();
    } catch {
      return stop(3, 'cli.upgrade.noPackage');
    }
    console.log(t('cli.upgrade.waiting', { version: expected }));
    const deadline = Date.now() + timeout * 1000;
    // 再起動は非同期のことがあり、古いプロセスが /healthz に答えるので、版の一致まで見る
    let actual = await runningVersion(ports, apiKeyFile);
    while (actual !== expected && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      actual = await runningVersion(ports, apiKeyFile);
    }
    if (actual !== expected) return stop(3, 'cli.upgrade.timeout', { expected, actual: actual ?? '-' });
    console.log(t('cli.upgrade.done', { from: before, to: actual }));
    if (actual === before) console.log(t('cli.upgrade.unchanged', { version: actual }));
  } catch (error) {
    report(t, error);
    if (backupDir) hint();
  }
}
