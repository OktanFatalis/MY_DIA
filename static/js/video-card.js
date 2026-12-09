// Видео в ленте: кадр со значком «смотреть», нажатие — играет прямо в чате. Сжатие при отправке — через MediaRecorder.
const VIDEO_EXT = /(\.vid\.webm|\.(mp4|mov|m4v|mkv|3gp))$/i;

function videoCard(path, url) {
  const video = el('video', { src: (url || rawUrl(path)) + '#t=0.1', preload: 'metadata', playsInline: true, class: 'video-el' });
  const play = el('button', { type: 'button', class: 'video-play', title: 'Смотреть', 'aria-label': 'Смотреть видео' }, icon('play'));
  const badge = el('span', { class: 'video-time' });
  video.addEventListener('loadedmetadata', () => { if (isFinite(video.duration)) badge.textContent = clock(video.duration); });
  const idle = () => { play.hidden = badge.hidden = false; video.controls = false; };
  play.addEventListener('click', () => { video.controls = true; play.hidden = badge.hidden = true; video.play().catch(idle); });
  video.addEventListener('ended', idle);
  return el('div', { class: 'video-card', 'data-path': path || '' }, video, play, badge);
}

/** Сжатие видео на устройстве: уменьшенный кадр и пониженный битрейт, идёт со скоростью самого видео. */
async function squeezeVideo(file, onProgress) {
  if (!window.MediaRecorder) throw new Error('Сжатие видео здесь не поддерживается — отправьте оригиналом');
  const types = [['video/mp4;codecs=avc1,mp4a.40.2', '.mp4'], ['video/webm;codecs=vp9,opus', '.vid.webm'], ['video/webm;codecs=vp8,opus', '.vid.webm'], ['video/webm', '.vid.webm']];
  const [mime, ext] = types.find(([t]) => MediaRecorder.isTypeSupported(t)) || [];
  if (!mime) throw new Error('Сжатие видео здесь не поддерживается — отправьте оригиналом');
  const side = state.status?.video_side || 720, bps = (state.status?.video_kbps || 1200) * 1000;
  const url = URL.createObjectURL(file);
  const video = el('video', { src: url, playsInline: true, preload: 'auto' });
  const context = new AudioContext();
  try {
    await new Promise((ok, no) => { video.onloadedmetadata = ok; video.onerror = () => no(new Error('Не удалось прочитать видео')); });
    const scale = Math.min(1, side / Math.max(video.videoWidth, video.videoHeight));
    const canvas = el('canvas', { width: Math.max(2, Math.round(video.videoWidth * scale / 2) * 2), height: Math.max(2, Math.round(video.videoHeight * scale / 2) * 2) });
    const c = canvas.getContext('2d');
    const out = canvas.captureStream(30);
    // Звук берём из самого видео, не включая его в динамик.
    const sound = context.createMediaStreamDestination();
    context.createMediaElementSource(video).connect(sound);
    sound.stream.getAudioTracks().forEach((t) => out.addTrack(t));
    const recorder = new MediaRecorder(out, { mimeType: mime, videoBitsPerSecond: bps, audioBitsPerSecond: 96000 });
    const parts = [];
    recorder.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    const finished = new Promise((ok) => { recorder.onstop = ok; });
    let frame = 0;
    const draw = () => {
      c.drawImage(video, 0, 0, canvas.width, canvas.height);
      onProgress?.(video.duration ? video.currentTime / video.duration : 0);
      if (!video.ended) frame = requestAnimationFrame(draw);
    };
    await context.resume();
    recorder.start(1000);
    await video.play();
    draw();
    await new Promise((ok) => { video.onended = ok; });
    cancelAnimationFrame(frame);
    recorder.stop();
    await finished;
    const blob = new Blob(parts, { type: mime.split(';')[0] });
    // Если вышло не меньше оригинала, оригинал и отправим.
    return blob.size < file.size ? { blob, ext } : { blob: file, ext: '' };
  } finally { context.close(); URL.revokeObjectURL(url); }
}
