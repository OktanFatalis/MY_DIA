// Компактный плеер: волна во всю ширину, перемотка, скорость и расшифровка со временем слов.
const SPEEDS = [1, 1.25, 1.5, 2, 0.75];

function drawWave(canvas, peaks, done) {
  const w = canvas.clientWidth, h = canvas.clientHeight, dpr = window.devicePixelRatio || 1;
  if (!w) return;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const c = canvas.getContext('2d');
  c.scale(dpr, dpr);
  const style = getComputedStyle(canvas);
  const bars = Math.floor(w / 3);
  for (let i = 0; i < bars; i++) {
    const p = peaks.length ? peaks[Math.floor(i * peaks.length / bars)] : 0.12;
    const bh = Math.max(2, p * (h - 2));
    c.fillStyle = i / bars < done ? style.color : style.borderTopColor;
    c.fillRect(i * 3, (h - bh) / 2, 2, bh);
  }
}

async function loadPeaks(url) {
  const res = await fetch(url);
  const buffer = await res.arrayBuffer();
  if (buffer.byteLength > 60e6) return null;
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(buffer);
    const data = decoded.getChannelData(0), count = 600, step = Math.max(1, Math.floor(data.length / count));
    const peaks = [];
    for (let i = 0; i < count; i++) {
      let max = 0;
      for (let j = i * step; j < Math.min(data.length, (i + 1) * step); j += 8) max = Math.max(max, Math.abs(data[j]));
      peaks.push(max);
    }
    const top = Math.max(0.05, ...peaks);
    return { peaks: peaks.map((p) => p / top), duration: decoded.duration };
  } finally { context.close(); }
}

/** opts.url — своё место звука (запись из памяти, ещё не загруженная на ноду). */
function createPlayer(path, opts = {}) {
  const url = opts.url || rawUrl(path);
  const audio = el('audio', { src: url, preload: 'metadata' });
  const canvas = el('canvas', { class: 'wave' });
  const tip = el('span', { class: 'wave-tip', hidden: true });
  const time = el('span', { class: 'player-time' }, '0:00');
  let words = null;
  let peaks = [], duration = 0, list = [], spans = [], current = -1, speed = 0, frame = 0, dragging = false;
  const length = () => duration || (isFinite(audio.duration) ? audio.duration : 0);
  const paint = () => {
    const total = length();
    drawWave(canvas, peaks, total ? audio.currentTime / total : 0);
    const compact = node?.classList.contains('voice');
    time.textContent = compact ? clock(audio.paused && !audio.currentTime ? total : audio.currentTime) : clock(audio.currentTime) + ' / ' + clock(total);
    let at = -1;
    for (let i = 0; i < list.length && list[i].s <= audio.currentTime + 0.05; i++) at = i;
    if (at !== current) {
      spans[current]?.classList.remove('now');
      current = at;
      const span = spans[at];
      if (span) {
        span.classList.add('now');
        // Прокручиваем только саму расшифровку, не страницу.
        if (span.offsetTop < words.scrollTop || span.offsetTop > words.scrollTop + words.clientHeight - 24) words.scrollTop = span.offsetTop - words.clientHeight / 3;
      }
    }
  };
  const loop = () => { paint(); if (!audio.paused && canvas.isConnected) frame = requestAnimationFrame(loop); };
  let converted = false;
  /** Если браузер не открыл файл, раскодируем его сами и играем как WAV. */
  const recover = async () => {
    if (converted) throw new Error('Не удалось воспроизвести запись — скачайте файл');
    converted = true;
    const context = new AudioContext();
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('файл записи не найден');
      const decoded = await context.decodeAudioData(await res.arrayBuffer()).catch(() => { throw new Error('Не удалось воспроизвести запись — скачайте файл'); });
      audio.src = URL.createObjectURL(wavBlob(decoded.getChannelData(0), decoded.sampleRate));
    } finally { context.close(); }
  };
  const start = safe(async () => {
    try { await audio.play(); } catch (e) {
      if (e.name === 'AbortError' || converted) return;
      await recover();
      await audio.play();
    }
  });
  // Старые FLAC-записи обрываются уже во время игры: раскодируем и продолжаем с того же места.
  let wanted = false, reached = 0;
  audio.addEventListener('timeupdate', () => { if (!audio.error) reached = audio.currentTime; });
  audio.addEventListener('play', () => { wanted = true; });
  audio.addEventListener('pause', () => { if (!audio.error) wanted = false; });
  audio.addEventListener('error', safe(async () => {
    if (converted || !audio.error) return;
    const at = reached, resume = wanted;
    await recover();
    audio.currentTime = at;
    if (resume) await audio.play();
  }));
  const toggle = () => (audio.paused ? start() : audio.pause());
  const play = iconButton('play', 'Играть', toggle, { class: 'primary player-play' });
  const rate = el('button', { type: 'button', class: 'player-speed', title: 'Скорость', onclick: () => { speed = (speed + 1) % SPEEDS.length; audio.playbackRate = SPEEDS[speed]; rate.textContent = SPEEDS[speed] + '×'; } }, '1×');
  audio.addEventListener('play', () => { setIcon(play, 'pause'); node.classList.add('playing'); cancelAnimationFrame(frame); loop(); });
  audio.addEventListener('pause', () => { setIcon(play, 'play'); node.classList.remove('playing'); paint(); });
  audio.addEventListener('seeked', paint);
  audio.addEventListener('loadedmetadata', paint);
  const seek = (seconds) => { audio.currentTime = Math.max(0, Math.min(seconds, length() || seconds)); paint(); };
  const point = (e) => { const box = canvas.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * length(); };
  const hint = (e) => {
    const at = point(e);
    const word = [...list].reverse().find((w) => w.s <= at);
    tip.textContent = clock(at) + (word && at - word.e < 1.5 ? ' · ' + word.w : '');
    tip.style.left = Math.max(0, Math.min(canvas.clientWidth - 90, e.offsetX - 30)) + 'px';
    tip.hidden = false;
  };
  canvas.addEventListener('pointerdown', (e) => { if (document.body.classList.contains('msg-picking')) return; dragging = true; canvas.setPointerCapture(e.pointerId); seek(point(e)); hint(e); });
  canvas.addEventListener('pointermove', (e) => { hint(e); if (dragging) seek(point(e)); });
  canvas.addEventListener('pointerup', () => { dragging = false; tip.hidden = true; });
  canvas.addEventListener('pointerleave', () => { tip.hidden = true; });
  const node = el('div', { class: 'player' }, el('div', { class: 'player-row' }, play, el('div', { class: 'wave-box' }, canvas, tip), time, rate,
    el('a', { class: 'icon-button', href: url, download: path ? nameOf(path) : 'zapis', title: 'Скачать' }, icon('download'))), audio);
  node.tabIndex = 0;
  node.addEventListener('keydown', (e) => {
    if (e.key === ' ') toggle(); else if (e.key === 'ArrowRight') seek(audio.currentTime + 5); else if (e.key === 'ArrowLeft') seek(audio.currentTime - 5); else return;
    e.preventDefault();
  });
  new ResizeObserver(paint).observe(canvas);
  loadPeaks(url).then((found) => { if (found) ({ peaks, duration } = found); paint(); }).catch((e) => console.warn(e));
  if (!path) return node;
  const heard = transcriptBlock(path, (s) => { seek(s); start(); }, (nextList, nextSpans) => {
    [list, spans, current] = [nextList, nextSpans, -1];
    paint();
  });
  words = heard.node.querySelector('.player-words');
  node.dataset.audio = path;
  node.reloadText = heard.load;
  node.querySelector('.player-row').append(iconButton('text', 'Расшифровка: править и сравнить с оригиналом', heard.open, { class: 'player-edit' }));
  node.append(heard.node);
  return node;
}
