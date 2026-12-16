// 端末を登録するための URL と QR コード。
// 1台目は、登録前の回答画面が誰でも開けるので、サーバーを動かしているコンピューターのコマンドだけが出す。
// 2台目以降は、ログイン中の画面にも返す
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renderSVG } from 'uqr';

// 別の端末（iPhone）から開ける https の URL があるときだけ作る。コードはサーバーに送られない # の後ろに置く
export function registerUrl(webUrl, code) {
  const url = URL.parse(webUrl ?? '');
  return url?.protocol === 'https:' ? `${url.href.replace(/\/+$/, '')}/#register=${code}` : null;
}

const escape = (text) => text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

export const qrPage = (url, note) => `<!doctype html><meta charset="utf-8"><title>Decision Cards</title>
<body style="margin:0;min-height:100vh;display:grid;place-content:center;justify-items:center;background:#fff;color:#21262e;font:16px/1.6 system-ui">
${renderSVG(url, { border: 4 }).replace('<svg ', '<svg style="width:min(80vw,70vh)" ')}
<p style="max-width:80vw">${escape(note)}</p>`;

// 一時ファイル（本人だけが読める）をブラウザで開き、読み込まれた後に消す
export async function openQr(url, note, { wait = 10_000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cards-setup-'));
  const remove = () => fs.rmSync(dir, { recursive: true, force: true });
  const interrupted = () => {
    remove();
    process.exit(130);
  };
  process.once('SIGINT', interrupted);
  try {
    const file = path.join(dir, 'register.html');
    fs.writeFileSync(file, qrPage(url, note), { mode: 0o600 });
    const [command, args] = process.platform === 'darwin' ? ['open', [file]]
      : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', file]]
        : ['xdg-open', [file]];
    const opened = await new Promise((resolve) => {
      const child = spawn(command, args, { stdio: 'ignore' });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    });
    if (opened) await new Promise((resolve) => setTimeout(resolve, wait));
    return opened;
  } finally {
    process.off('SIGINT', interrupted);
    remove();
  }
}
