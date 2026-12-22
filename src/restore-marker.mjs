// restore が入れ替えている間だけ置く目印。残っていれば途中で止まっているので、サーバー・backup・restore・doctor は進まない
import fs from 'node:fs';
import path from 'node:path';

export const markerFile = (dataDir) => path.join(dataDir, '.restore-in-progress');

export function interruptedRestore(dataDir) {
  const marker = markerFile(dataDir);
  if (!fs.existsSync(marker)) return null;
  let before = path.join(dataDir, '.before-restore-*');
  try {
    before = JSON.parse(fs.readFileSync(marker, 'utf8')).before || before;
  } catch {
    // 目印の書き込み中に止まった場合は、退避先の名前の形だけを示す
  }
  return { marker, before };
}
