// Figma・Canva のリンクの検査と、埋め込み用の URL。サーバーと画面の両方で使う

const FIGMA_HOSTS = ['figma.com', 'www.figma.com', 'embed.figma.com'];
const CANVA_HOSTS = ['canva.com', 'www.canva.com'];
// Canva の短縮リンク。転送先はブラウザから読めないので、「アプリで開く」だけにする
const CANVA_SHORT_PATH = /^\/([\w-]{4,64})\/?$/;
const FIGMA_PATH = /^\/(design|file|proto|board|slides|deck)\/([0-9A-Za-z]{22,128})(?:\/branch\/([0-9A-Za-z]{22,128}))?(?:\/[^/]*)?\/?$/;
const CANVA_PATH = /^\/design\/([\w-]{8,64})\/(?:([\w-]{8,64})\/)?(view|watch)\/?$/;
const FIGMA_PARAMS = ['node-id', 'starting-point-node-id'];
const MAX_URL = 2048;

// 画面の CSP で、埋め込みを許す先。www.figma.com は、ログインの画面に移るため
export const FRAME_SOURCES = ['https://embed.figma.com', 'https://www.figma.com', 'https://www.canva.com'];

// 受け付けるリンクなら { service, url（アプリで開く）, src（埋め込み。表示できなければ null） }。それ以外は null。
// 返す URL は、確かめた部分だけから組み立て直す（カードに書かれた文字をそのまま使わない）
export function parseEmbed(value) {
  if (typeof value !== 'string' || value.length > MAX_URL) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
  if (FIGMA_HOSTS.includes(url.hostname)) {
    const found = FIGMA_PATH.exec(url.pathname);
    if (!found) return null;
    const [, type, key, branch] = found;
    const path = `${type === 'file' ? 'design' : type}/${branch ?? key}`;
    const params = new URLSearchParams();
    for (const name of FIGMA_PARAMS) {
      const param = url.searchParams.get(name);
      if (param && /^[\w:;-]{1,100}$/.test(param)) params.set(name, param);
    }
    const query = params.toString();
    const open = `https://www.figma.com/${path}${query ? `?${query}` : ''}`;
    params.set('embed-host', 'swipe-decision-cards');
    return { service: 'Figma', url: open, src: `https://embed.figma.com/${path}?${params}` };
  }
  if (url.hostname === 'canva.link') {
    const found = CANVA_SHORT_PATH.exec(url.pathname);
    return found ? { service: 'Canva', url: `https://canva.link/${found[1]}`, src: null } : null;
  }
  if (CANVA_HOSTS.includes(url.hostname)) {
    const found = CANVA_PATH.exec(url.pathname);
    if (!found) return null;
    const [, id, token, mode] = found;
    const base = `https://www.canva.com/design/${id}/${token ? `${token}/` : ''}${mode}`;
    return { service: 'Canva', url: base, src: `${base}?embed` };
  }
  return null;
}
