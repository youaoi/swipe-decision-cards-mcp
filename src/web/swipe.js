// カードのスワイプ。右＝承認、左＝否認、上＝詳細。指を戻せば中止できる。
const EDGE = 20; // 端から始まる操作は、OS の「戻る」に譲る
const MOVE = 8;
const MAX_TILT = 12;
const FLICK = 0.6; // px/ms
const LIMIT_X = 0.3; // カード幅に対する、左右の確定位置
const LIMIT_Y = 110; // 上の確定位置（px）

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 覆いの中身は、画面に残っているカードの中央へ寄せる（カードが動いた量の半分だけ戻す）
function shiftStamp(card, x, y) {
  card.style.setProperty('--shift-x', `${-x / 2}px`);
  card.style.setProperty('--shift-y', `${-y / 2}px`);
}

function paintStamp(stamp, ratio) {
  stamp.style.opacity = String(Math.min(ratio * 2, 1));
  stamp.style.setProperty('--p', String(Math.min(ratio, 1)));
}

// 背面に控えている次カードを、スワイプの進み具合に合わせてせり上げる
function liftUnder(card, ratio) {
  const under = card.parentElement?.querySelector('.card.under');
  if (under) under.style.setProperty('--p', String(Math.max(0, Math.min(ratio, 1))));
}

export function settle(card) {
  card.classList.remove('dragging', 'playing', 'armed-right', 'armed-left', 'armed-up');
  card.style.transform = '';
  shiftStamp(card, 0, 0);
  liftUnder(card, 0);
  for (const stamp of card.querySelectorAll('.stamp')) paintStamp(stamp, 0);
}

// スワイプを確定した後の動き。ボタンや矢印キーは、指で引く動きも短く見せる（lead）
export async function playSwipe(card, direction, { lead = false } = {}) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const side = { right: 1, left: -1, up: 0 }[direction];
  const x = side * card.offsetWidth * LIMIT_X;
  const y = direction === 'up' ? -LIMIT_Y : 0;
  card.classList.add('playing', `armed-${direction}`);
  paintStamp(card.querySelector(`.stamp.${direction}`), 1);
  shiftStamp(card, x, y);
  if (lead) {
    card.style.transform = direction === 'up' ? `translateY(${y}px)` : `translate(${x}px) rotate(${side * 7}deg)`;
    await wait(280);
  }
  if (direction !== 'up') {
    liftUnder(card, 1);
    card.style.transform = '';
    card.classList.add(`out-${direction}`);
    await wait(220);
  }
}

export function attachSwipe(card, { stamps, onSwipe, onTap, onDragChange }) {
  let start = null;

  const reset = () => {
    detach();
    start = null;
    settle(card);
    onDragChange(false);
  };

  const detach = () => {
    document.removeEventListener('pointerdown', second, true);
    document.removeEventListener('pointerup', unwatch);
    document.removeEventListener('pointercancel', unwatch);
  };
  const unwatch = (event) => { if (event.isPrimary) detach(); };

  const measure = (event) => {
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    const up = dy < 0 && -dy > Math.abs(dx);
    return { dx, dy, up, limitX: card.offsetWidth * LIMIT_X, limitY: LIMIT_Y };
  };

  // 2本目の指（ピンチ）は、カードの外に触れても、スワイプとタップをやめる
  const second = (event) => { if (!event.isPrimary && start) reset(); };

  card.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    if (event.target.closest('button, a, video, audio')) return;
    if (event.clientX < EDGE || event.clientX > window.innerWidth - EDGE) return;
    start = { x: event.clientX, y: event.clientY, target: event.target, moved: false, samples: [] };
    // カードは描き直すので、監視は操作している間だけ
    document.addEventListener('pointerdown', second, true);
    document.addEventListener('pointerup', unwatch);
    document.addEventListener('pointercancel', unwatch);
    card.setPointerCapture(event.pointerId);
  });

  card.addEventListener('pointermove', (event) => {
    if (!start || !event.isPrimary) return;
    const { dx, dy, up, limitX, limitY } = measure(event);
    if (!start.moved) {
      if (Math.hypot(dx, dy) < MOVE) return;
      start.moved = true;
      card.classList.add('dragging');
      onDragChange(true);
    }
    start.samples = [...start.samples.slice(-4), { x: event.clientX, y: event.clientY, t: event.timeStamp }];
    const tilt = Math.max(-MAX_TILT, Math.min(MAX_TILT, (dx / card.offsetWidth) * 24));
    card.style.transform = up ? `translateY(${dy}px)` : `translate(${dx}px, ${Math.min(dy, 0) * 0.3}px) rotate(${tilt}deg)`;
    paintStamp(stamps.right, !up && dx > 0 ? dx / limitX : 0);
    paintStamp(stamps.left, !up && dx < 0 ? -dx / limitX : 0);
    paintStamp(stamps.up, up ? -dy / limitY : 0);
    liftUnder(card, up ? 0 : Math.abs(dx) / limitX);
    shiftStamp(card, up ? 0 : dx, up ? dy : 0);
    card.classList.toggle('armed-right', !up && dx >= limitX);
    card.classList.toggle('armed-left', !up && dx <= -limitX);
    card.classList.toggle('armed-up', up && -dy >= limitY);
  });

  card.addEventListener('pointerup', (event) => {
    if (!start || !event.isPrimary) return;
    const { dx, dy, up, limitX, limitY } = measure(event);
    if (!start.moved) {
      const rect = card.getBoundingClientRect();
      const at = (event.clientX - rect.left) / rect.width;
      const { target } = start;
      reset();
      onTap(at > 0.5 ? 'right' : 'left', target, at);
      return;
    }
    const first = start.samples[0];
    const dt = first ? Math.max(event.timeStamp - first.t, 1) : 1;
    const vx = first ? (event.clientX - first.x) / dt : 0;
    const vy = first ? (event.clientY - first.y) / dt : 0;
    let direction = null;
    if (up) {
      if (-dy >= limitY || (-vy > FLICK && -dy > 40)) direction = 'up';
    } else {
      const returning = Math.sign(vx) !== Math.sign(dx) && Math.abs(vx) > 0.3;
      const flicked = Math.sign(vx) === Math.sign(dx) && Math.abs(vx) > FLICK && Math.abs(dx) > 40;
      if (!returning && (Math.abs(dx) >= limitX || flicked)) direction = dx > 0 ? 'right' : 'left';
    }
    reset();
    if (direction) onSwipe(direction);
  });

  card.addEventListener('pointercancel', reset);
}
