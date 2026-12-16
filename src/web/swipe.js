// カードのスワイプ。右＝承認、左＝否認、上＝詳細。指を戻せば中止できる。
const EDGE = 20; // 端から始まる操作は、OS の「戻る」に譲る
const MOVE = 8;
const MAX_TILT = 12;
const FLICK = 0.6; // px/ms

export function attachSwipe(card, { labels, onSwipe, onTap, onDragChange }) {
  let start = null;

  const reset = () => {
    start = null;
    card.classList.remove('dragging', 'armed-right', 'armed-left', 'armed-up');
    card.style.transform = '';
    for (const label of Object.values(labels)) label.style.opacity = '';
    onDragChange(false);
  };

  const measure = (event) => {
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    const up = dy < 0 && -dy > Math.abs(dx);
    return { dx, dy, up, limitX: card.offsetWidth * 0.3, limitY: 110 };
  };

  card.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    if (event.target.closest('button, a, video')) return;
    if (event.clientX < EDGE || event.clientX > window.innerWidth - EDGE) return;
    start = { x: event.clientX, y: event.clientY, moved: false, samples: [] };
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
    labels.right.style.opacity = !up && dx > 0 ? Math.min(dx / limitX, 1) : 0;
    labels.left.style.opacity = !up && dx < 0 ? Math.min(-dx / limitX, 1) : 0;
    labels.up.style.opacity = up ? Math.min(-dy / limitY, 1) : 0;
    card.classList.toggle('armed-right', !up && dx >= limitX);
    card.classList.toggle('armed-left', !up && dx <= -limitX);
    card.classList.toggle('armed-up', up && -dy >= limitY);
  });

  card.addEventListener('pointerup', (event) => {
    if (!start || !event.isPrimary) return;
    const { dx, dy, up, limitX, limitY } = measure(event);
    if (!start.moved) {
      const rect = card.getBoundingClientRect();
      const side = event.clientX - rect.left > rect.width / 2 ? 'right' : 'left';
      reset();
      onTap(side);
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
