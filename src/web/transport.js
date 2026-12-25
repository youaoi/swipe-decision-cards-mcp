// 並べた動画の再生をそろえる。いちばん長い動画を基準にして、ほかを合わせる
const FRAME = 1 / 30;
const DRIFT = 0.08;
const SPEEDS = [1, 0.5, 0.25, 2];

const clock = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

// 基準の位置に対して、その動画が向かう位置。短い動画は最後の場面で止める
export const followAt = (position, duration) => Math.min(position, Math.max(0, duration - 0.001));

export function createTransport({ h, icon, t }) {
  let videos = []; // { el, label }
  let playing = false;
  let position = 0;
  let speed = 0;
  let sound = -1;
  let frame = 0;
  let startedAt = 0;
  let soughtAt = 0;

  // 長さが分からない動画（録画した webm など）は、0 として扱う
  const length = (v) => (Number.isFinite(v?.el.duration) ? v.el.duration : 0);
  const duration = () => Math.max(0, ...videos.map(length));
  const leader = () => videos.reduce((best, v) => (length(v) > length(best) ? v : best), videos[0])?.el;

  const play = h('button', { class: 'audio-play', type: 'button', onclick: () => toggle() });
  const seek = h('input', {
    type: 'range', min: '0', max: '1000', value: '0', 'aria-label': t('video.seek'),
    oninput: (event) => seekTo((Number(event.target.value) / 1000) * duration()),
  });
  const time = h('span', { class: 'audio-time' });
  const rate = h('button', {
    class: 'chip-btn', type: 'button', 'aria-label': t('video.speed'),
    onclick: () => {
      speed = (speed + 1) % SPEEDS.length;
      for (const v of videos) v.el.playbackRate = SPEEDS[speed];
      paint();
    },
  });
  const speaker = h('button', {
    class: 'chip-btn', type: 'button',
    onclick: () => {
      sound = sound + 1 >= videos.length ? -1 : sound + 1;
      mute();
      paint();
    },
  });
  const step = (direction) => h('button', {
    class: 'chip-btn', type: 'button', 'aria-label': t(direction < 0 ? 'video.prev' : 'video.next'),
    onclick: () => { pause(); seekTo(position + direction * FRAME); },
  }, direction < 0 ? '‹ 1' : '1 ›');
  const el = h('div', { class: 'transport' }, seek, step(-1), play, step(1), time, rate, speaker);

  const mute = () => videos.forEach((v, i) => { v.el.muted = i !== sound; });

  function paint() {
    const total = duration();
    seek.value = String(total ? Math.round((position / total) * 1000) : 0);
    time.textContent = `${clock(position)} / ${clock(total)}`;
    rate.textContent = `${SPEEDS[speed]}×`;
    speaker.textContent = videos[sound] ? t('video.sound', { label: videos[sound].label }) : t('video.soundOff');
    play.replaceChildren(icon(playing ? 'pause' : 'play'));
    play.setAttribute('aria-label', t(playing ? 'audio.pause' : 'audio.play'));
  }

  function seekTo(at) {
    position = Math.max(0, Math.min(duration(), at));
    for (const v of videos) if (length(v)) v.el.currentTime = followAt(position, length(v));
    if (playing) start();
    paint();
  }

  // 再生を始められない（読み込み中や、端末が拒んだ）動画があっても、ほかは動かす
  function start() {
    startedAt = performance.now();
    for (const v of videos) {
      if (length(v) && position >= length(v) - 0.01) continue;
      v.el.playbackRate = SPEEDS[speed];
      v.el.play()?.catch(() => {});
    }
  }

  // 小さいずれは速さで寄せ、大きいずれだけ、間を空けてシークする（シークを繰り返さないように）
  function align(video, now) {
    if (video.paused || video.seeking || video.readyState < 3 || !Number.isFinite(video.duration) || !video.duration) return;
    const drift = followAt(position, video.duration) - video.currentTime;
    if (Math.abs(drift) > 0.3 && now - soughtAt > 1000) {
      soughtAt = now;
      video.currentTime = followAt(position, video.duration);
    } else {
      video.playbackRate = SPEEDS[speed] * (Math.abs(drift) > DRIFT ? 1 + Math.sign(drift) * 0.05 : 1);
    }
  }

  // 録画した webm などは長さが Infinity になる。一度終端へ飛ぶと確定する
  function resolveLength(video) {
    if (video.duration !== Infinity) return;
    const settle = () => {
      // 閉じた後（src を外すと NaN になる）や、まだ確定していないときは何もしない
      if (!Number.isFinite(video.duration)) return;
      video.removeEventListener('durationchange', settle);
      video.currentTime = followAt(position, video.duration);
      if (playing) start();
      paint();
    };
    video.addEventListener('durationchange', settle);
    video.currentTime = 1e9;
  }

  function tick() {
    cancelAnimationFrame(frame);
    const loop = () => {
      if (!playing) return;
      const main = leader();
      const now = performance.now();
      // 長さが分かるまでは、終端とみなさない（毎フレーム最初へ戻さないように）
      const total = duration();
      if (main?.ended || (total && position >= total - 0.01)) {
        // 最後まで来たら、初めから繰り返す
        seekTo(0);
      } else if (main && !main.paused) {
        position = main.currentTime;
        for (const v of videos) {
          if (v.el !== main) align(v.el, now);
        }
        paint();
      } else if (main && now - startedAt > 800) {
        // 端末が止めた、または再生を拒んだ。表示を合わせる
        pause();
        return;
      }
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
  }

  function pause() {
    playing = false;
    cancelAnimationFrame(frame);
    for (const v of videos) v.el.pause();
    paint();
  }

  function toggle() {
    if (playing) return pause();
    if (!videos.length) return undefined;
    playing = true;
    if (position >= duration() - 0.01) position = 0;
    seekTo(position);
    tick();
    return paint();
  }

  return {
    el,
    // 表示する動画を入れ替える。位置と再生の状態は引き継ぐ
    use(next) {
      // 表示する動画がなくなったら止める
      if (!next.length && playing) pause();
      for (const v of videos) if (!next.some((n) => n.el === v.el)) v.el.pause();
      videos = next;
      if (sound >= videos.length) sound = -1;
      mute();
      el.hidden = !videos.length;
      for (const v of videos) {
        v.el.onloadedmetadata = () => { resolveLength(v.el); if (v.el.duration === Infinity) return; v.el.currentTime = followAt(position, v.el.duration); if (playing) start(); paint(); };
      }
      if (duration() && position >= duration() - 0.01) position = 0;
      seekTo(position);
    },
    // 扱ったキーは true
    key(event) {
      if (!videos.length) return false;
      if (event.key === ' ' && event.target.closest?.('button')) return false;
      if (event.key === ' ') toggle();
      else if (event.key === ',') { pause(); seekTo(position - FRAME); }
      else if (event.key === '.') { pause(); seekTo(position + FRAME); }
      else return false;
      event.preventDefault();
      return true;
    },
    close: pause,
  };
}
