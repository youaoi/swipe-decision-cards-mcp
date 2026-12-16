// 認証が有効なとき、AI が出した安全に関わる設定の変更は、人が承認するまで反映しない。
// 内容（変更前 → 変更後）はサーバーが実際の値から作り、AI は文面を書けず、書き換えもできない。
import crypto from 'node:crypto';
import { fail } from './errors.mjs';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS change_requests(
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, field TEXT NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL,
  status TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT);
`;

export const PROJECT_SAFETY = ['paused', 'notify_normal', 'notify_urgent', 'card_guidelines', 'allow_swipe_high_risk'];

// 通知しない時間帯は、開始と終了をまとめて1項目にする（片方だけでは変えられないため）
const quietRange = ({ quiet_start: start, quiet_end: end }) => (start ? `${start}-${end}` : '');

export function createChanges({ store }) {
  const { db } = store;
  db.exec(SCHEMA);

  // scope はプロジェクト。全体の設定は空
  const current = (scope, field) => (scope ? store.getProject(scope)[field] : quietRange(store.getSettings()));

  const setStatus = (id, status) =>
    db.prepare('UPDATE change_requests SET status = ?, decided_at = ? WHERE id = ?').run(status, new Date().toISOString(), id);

  const toRequest = (row) => ({
    id: row.id,
    project: row.scope || null,
    field: row.field,
    before: JSON.parse(row.before),
    after: JSON.parse(row.after),
    status: row.status,
    created_at: row.created_at,
  });

  // 承認待ちのうち、その後に値が変わったものは無効にする
  function fresh(row) {
    if (row.status !== 'pending' || current(row.scope, row.field) === JSON.parse(row.before)) return row;
    setStatus(row.id, 'stale');
    return { ...row, status: 'stale' };
  }

  function row(id) {
    const found = db.prepare('SELECT * FROM change_requests WHERE id = ?').get(String(id ?? ''));
    if (!found) fail('error.noRequest', { id: String(id) }, 404);
    return fresh(found);
  }

  const get = (id) => toRequest(row(id));

  const pending = () =>
    db.prepare("SELECT * FROM change_requests WHERE status = 'pending' ORDER BY created_at, rowid").all()
      .map(fresh).filter((r) => r.status === 'pending').map(toRequest);

  // 同じ項目の古いリクエストは置き換える
  function add(scope, field, before, after) {
    db.prepare("UPDATE change_requests SET status = 'replaced', decided_at = ? WHERE scope = ? AND field = ? AND status = 'pending'")
      .run(new Date().toISOString(), scope, field);
    const id = `r_${crypto.randomBytes(6).toString('hex')}`;
    db.prepare("INSERT INTO change_requests VALUES(?,?,?,?,?,'pending',?,NULL)")
      .run(id, scope, field, JSON.stringify(before), JSON.stringify(after), new Date().toISOString());
    store.addNotice('change', { project: scope, field });
    return get(id);
  }

  function updateProject(input) {
    const { existing, next } = store.updateProject(input, { dryRun: true });
    // 新しいプロジェクトの初期値はそのまま指定できる。重要カードのスワイプ承認だけは承認を待つ
    const held = PROJECT_SAFETY.filter((field) => {
      if (input[field] === undefined) return false;
      if (field === 'allow_swipe_high_risk') return next[field] && !existing?.[field];
      return Boolean(existing) && next[field] !== existing[field];
    });
    const rest = Object.fromEntries(Object.entries(input).filter(([key]) => !held.includes(key)));
    const project = !existing || Object.keys(rest).length > 1 ? store.updateProject(rest) : existing;
    return { project, requests: held.map((field) => add(project.slug, field, project[field], next[field])) };
  }

  function updateSettings(input) {
    const { current: before, next } = store.updateSettings(input, { dryRun: true });
    if (quietRange(before) === quietRange(next)) return { settings: store.updateSettings(input), requests: [] };
    const { quiet_start: _start, quiet_end: _end, ...rest } = input;
    const settings = store.updateSettings(rest);
    return { settings, requests: [add('', 'quiet', quietRange(before), quietRange(next))] };
  }

  function decide(id, decision) {
    const request = row(id);
    if (request.status === 'stale') fail('error.requestStale', {}, 409);
    if (request.status !== 'pending') fail('error.requestDone', {}, 409);
    if (decision !== 'approve') {
      setStatus(request.id, 'rejected');
      return get(request.id);
    }
    const after = JSON.parse(request.after);
    if (request.scope) {
      store.updateProject({ project: request.scope, [request.field]: after });
    } else {
      const [start = '', end = ''] = after ? after.split('-') : [];
      store.updateSettings({ quiet_start: start, quiet_end: end });
    }
    setStatus(request.id, 'approved');
    return get(request.id);
  }

  return { pending, get, decide, updateProject, updateSettings };
}
