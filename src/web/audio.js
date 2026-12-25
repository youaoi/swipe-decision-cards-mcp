// 音の聴き比べ。波形を同じ時間軸で並べ、再生位置を保ったまま候補を切り替える

// 波形の山。全チャンネルの絶対値の最大を、n 個の区間にまとめる
export function peaks(channels, n) {
  const out = new Float32Array(n);
  const length = channels[0]?.length ?? 0;
  for (let i = 0; i < n; i += 1) {
    const end = Math.floor(((i + 1) * length) / n);
    for (let at = Math.floor((i * length) / n); at < end; at += 1) {
      for (const data of channels) out[i] = Math.max(out[i], Math.abs(data[at]));
    }
  }
  return out;
}

// 聞こえている部分の音量（RMS）。0.4秒ごとに測り、無音に近い区間は数えない
export function loudness(channels, sampleRate) {
  const length = channels[0]?.length ?? 0;
  const block = Math.max(1, Math.round(sampleRate * 0.4));
  let sum = 0;
  let count = 0;
  for (let start = 0; start < length; start += block) {
    const end = Math.min(length, start + block);
    let power = 0;
    for (const data of channels) {
      for (let at = start; at < end; at += 1) power += data[at] * data[at];
    }
    power /= (end - start) * channels.length;
    if (power > 1e-6) {
      sum += power;
      count += 1;
    }
  }
  return count ? Math.sqrt(sum / count) : 0;
}

// いちばん小さい候補に合わせて下げる（上げると音が割れるため）
export function matchGains(levels) {
  const audible = levels.filter((v) => v > 0);
  const target = audible.length ? Math.min(...audible) : 0;
  return levels.map((v) => (v > 0 ? target / v : 1));
}

// 再生を始めた位置と経過時間から、今の位置を出す。区間があれば、その終わりで区間の初めに戻る
export function positionAt(from, elapsed, duration, loop) {
  const at = from + elapsed;
  if (loop && from < loop.end) {
    const end = Math.min(loop.end, duration);
    if (end > loop.start && at >= end) return loop.start + ((at - end) % (end - loop.start));
    return Math.min(at, duration);
  }
  return Math.min(at, duration);
}

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const FADE = 0.015;

// tracks: [{ label, url, value?, badge? }]。onPick があれば、候補ごとに「選ぶ」ボタンを出す
export function openCompareAudio({ h, icon, t, tracks, active = 0, matched: startMatched = true, onPick, onClose }) {
  const Context = window.AudioContext ?? window.webkitAudioContext;
  const context = new Context();
  // iPhone の消音スイッチでも鳴るようにする（対応する版のみ）。閉じたら元に戻す
  const sessionType = navigator.audioSession?.type;
  if (navigator.audioSession) navigator.audioSession.type = 'playback';

  const list = tracks.map((track) => ({ ...track, buffer: null, level: 0, gain: 1 }));
  let current = Math.max(0, active);
  let playing = null; // { source, gain, from, startedAt }
  let position = 0;
  let loop = null;
  let draft = null; // なぞっている途中の区間。指を離すまで、再生には使わない
  let matched = startMatched;
  let frame = 0;
  let closed = false;
  const abort = new AbortController();

  const duration = () => Math.max(0, ...list.map((track) => track.buffer?.duration ?? 0));
  const now = () => (playing
    ? positionAt(playing.from, context.currentTime - playing.startedAt, list[current].buffer.duration, loop)
    : position);
  const volume = (track) => (matched ? track.gain : 1);

  const silence = () => {
    if (!playing) return;
    const { source, gain } = playing;
    position = now();
    playing = null;
    source.onended = null;
    gain.gain.setTargetAtTime(0, context.currentTime, FADE / 3);
    source.stop(context.currentTime + FADE);
  };

  const play = (from = now()) => {
    const track = list[current];
    silence();
    position = from;
    if (!track.buffer) return paint();
    context.resume();
    // この候補の終わりより後なら、初めから
    const length = track.buffer.duration;
    const start = from < length ? from : (loop && loop.start < length ? loop.start : 0);
    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = track.buffer;
    if (loop && start < loop.end && loop.start < track.buffer.duration) {
      source.loop = true;
      source.loopStart = loop.start;
      source.loopEnd = Math.min(loop.end, track.buffer.duration);
    }
    gain.gain.setValueAtTime(0, context.currentTime);
    gain.gain.linearRampToValueAtTime(volume(track), context.currentTime + FADE);
    source.connect(gain).connect(context.destination);
    source.onended = () => {
      playing = null;
      position = 0;
      paint();
    };
    source.start(0, start);
    playing = { source, gain, from: start, startedAt: context.currentTime };
    tick();
    return undefined;
  };

  const toggle = () => {
    if (!playing) return play(position);
    silence();
    return paint();
  };

  // 再生位置を保ったまま、候補を切り替える
  const switchTo = (index) => {
    const at = now();
    const was = Boolean(playing);
    silence();
    current = index;
    position = at;
    if (was) play(at);
    else paint();
  };

  const playButton = h('button', { class: 'audio-play', type: 'button', onclick: toggle });
  const time = h('span', { class: 'audio-time' });
  const loopButton = h('button', { class: 'chip-btn', type: 'button', onclick: () => {
    const at = now();
    loop = null;
    if (playing) play(at);
    else { position = at; paint(); }
  } }, t('audio.clearLoop'));
  const matchButton = h('button', {
    class: 'chip-btn', type: 'button',
    onclick: () => {
      matched = !matched;
      if (playing) playing.gain.gain.setTargetAtTime(volume(list[current]), context.currentTime, FADE);
      paint();
    },
  }, t('audio.match'));

  const rows = list.map((track, index) => {
    const canvas = h('canvas', { 'aria-hidden': 'true' });
    const region = h('div', { class: 'audio-region' });
    const head = h('div', { class: 'audio-head' });
    const status = h('small', { class: 'audio-status' }, t('audio.loading'));
    const wave = h('div', { class: 'audio-wave' }, canvas, region, head, status);
    let press = null;
    const timeAt = (x) => {
      const rect = wave.getBoundingClientRect();
      return Math.max(0, Math.min(1, (x - rect.left) / rect.width)) * duration();
    };
    wave.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      press = { x: event.clientX, moved: false };
      wave.setPointerCapture(event.pointerId);
    });
    wave.addEventListener('pointermove', (event) => {
      if (!press || (!press.moved && Math.abs(event.clientX - press.x) < 8)) return;
      press.moved = true;
      const [a, b] = [timeAt(press.x), timeAt(event.clientX)].sort((x, y) => x - y);
      draft = { start: a, end: b };
      paint();
    });
    wave.addEventListener('pointercancel', () => {
      press = null;
      draft = null;
      paint();
    });
    wave.addEventListener('pointerup', (event) => {
      if (!press) return;
      const { moved } = press;
      press = null;
      silence();
      current = index;
      if (moved) loop = draft && draft.end - draft.start >= 0.1 ? draft : null;
      draft = null;
      const at = moved && loop ? loop.start : timeAt(event.clientX);
      // 区間の外を押したら、区間をやめる
      if (!moved && loop && (at < loop.start || at >= loop.end)) loop = null;
      play(at);
    });

    const name = h('button', { class: 'audio-name', type: 'button', onclick: () => switchTo(index) },
      track.badge && h('span', { class: 'compare-badge inline' }, track.badge), h('strong', {}, track.label));
    const pick = onPick && track.value !== undefined && h('button', {
      class: 'button', type: 'button',
      onclick: () => {
        onPick(track.value);
        close();
      },
    }, t('compare.pickOption', { label: track.badge || track.label }));
    const el = h('div', { class: 'audio-track' }, h('div', { class: 'audio-row' }, name, pick), wave);
    return { el, canvas, region, head, status, wave, name };
  });

  function draw() {
    const total = duration();
    list.forEach((track, i) => {
      const { canvas, wave } = rows[i];
      const ratio = window.devicePixelRatio || 1;
      const width = Math.round(wave.clientWidth * ratio);
      const height = Math.round(wave.clientHeight * ratio);
      if (!width || !track.buffer) return;
      canvas.width = width;
      canvas.height = height;
      const context2d = canvas.getContext('2d');
      context2d.fillStyle = getComputedStyle(canvas).color;
      // 同じ時間軸にそろえる（短い候補は、右が空く）
      const bars = Math.max(1, Math.floor((width * (track.buffer.duration / total)) / (3 * ratio)));
      if (track.peaks?.length !== bars) track.peaks = peaks(track.channels, bars);
      track.peaks.forEach((peak, n) => {
        const size = Math.max(ratio, peak * (matched ? track.gain : 1) * height);
        context2d.fillRect(n * 3 * ratio, (height - size) / 2, 2 * ratio, size);
      });
    });
  }

  let drawnMatched = matched;
  function paint() {
    const total = duration() || 1;
    const at = now();
    const shown = draft ?? loop;
    rows.forEach((row, i) => {
      row.el.classList.toggle('active', i === current);
      row.name.setAttribute('aria-pressed', String(i === current));
      row.head.style.left = `${(at / total) * 100}%`;
      row.region.hidden = !shown;
      if (shown) {
        row.region.style.left = `${(shown.start / total) * 100}%`;
        row.region.style.width = `${((shown.end - shown.start) / total) * 100}%`;
      }
    });
    if (drawnMatched !== matched) {
      drawnMatched = matched;
      draw();
    }
    playButton.replaceChildren(icon(playing ? 'pause' : 'play'));
    playButton.setAttribute('aria-label', t(playing ? 'audio.pause' : 'audio.play'));
    time.textContent = `${clock(at)} / ${clock(duration())}`;
    loopButton.hidden = !loop;
    matchButton.setAttribute('aria-pressed', String(matched));
  }

  function tick() {
    cancelAnimationFrame(frame);
    const step = () => {
      paint();
      if (playing) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }

  const view = h('div', { class: 'viewer audio', role: 'dialog', 'aria-modal': 'true', tabindex: '-1', 'aria-label': t('audio.title') },
    h('div', { class: 'viewer-bar' },
      h('button', { class: 'close', type: 'button', 'aria-label': t('close'), onclick: () => close() }, icon('cross')),
      h('strong', {}, t('audio.title'))),
    h('div', { class: 'audio-list' }, rows.map((row) => row.el), h('p', { class: 'audio-hint' }, t('audio.hint'))),
    h('div', { class: 'viewer-bar audio-foot' }, playButton, time, loopButton, matchButton));

  view.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    // ボタンの上の Space は、そのボタンを押す
    if (event.key === ' ' && event.target.closest('button')) return;
    if (event.key === ' ') toggle();
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const at = Math.max(0, Math.min(duration(), now() + (event.key === 'ArrowLeft' ? -5 : 5)));
      if (playing) play(at);
      else { position = at; paint(); }
    } else if (/^[1-9]$/.test(event.key) && list[Number(event.key) - 1]) switchTo(Number(event.key) - 1);
    else return;
    event.preventDefault();
  });

  const behind = [...document.body.children].map((el) => [el, el.inert]);
  const focused = document.activeElement;
  const resize = () => draw();
  function close() {
    if (closed) return;
    closed = true;
    abort.abort();
    silence();
    cancelAnimationFrame(frame);
    context.close();
    if (navigator.audioSession) navigator.audioSession.type = sessionType;
    window.removeEventListener('resize', resize);
    view.remove();
    for (const [el, inert] of behind) el.inert = inert;
    focused?.focus?.({ preventScroll: true });
    onClose?.();
  }

  for (const [el] of behind) el.inert = true;
  document.body.append(view);
  window.addEventListener('resize', resize);
  view.focus();
  paint();

  const load = async (track, i) => {
    try {
      const response = await fetch(track.url, { signal: abort.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = await context.decodeAudioData(await response.arrayBuffer());
      if (closed) return;
      track.buffer = buffer;
      track.channels = Array.from({ length: buffer.numberOfChannels }, (_, n) => buffer.getChannelData(n));
      track.level = loudness(track.channels, buffer.sampleRate);
      matchGains(list.map((item) => item.level)).forEach((gain, n) => { list[n].gain = gain; });
      if (playing) playing.gain.gain.setTargetAtTime(volume(list[current]), context.currentTime, FADE);
      rows[i].status.hidden = true;
      draw();
      paint();
    } catch {
      rows[i].status.textContent = t('audio.failed');
    }
  };
  // 1つずつ読み込む（展開した音声は大きいので、端末の負担を抑える）
  (async () => {
    for (let i = 0; i < list.length && !closed; i += 1) await load(list[i], i);
  })();

  return close;
}
