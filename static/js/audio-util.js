// Настройки записи и преобразования звука.
// Обработка микрофона по умолчанию выключена: шумоподавление и прочее включают в настройках.
const AUDIO_DEFAULTS = { format: 'opus', bitrate: 128000, rate: 48000, noise: false, echo: false, gain: false, live: true };
function storedAudio() {
  const saved = JSON.parse(localStorage.getItem('mydia-audio') || '{}');
  // Прежние версии сохраняли «улучшалки» включёнными сами — один раз сбрасываем.
  if (!(saved.v >= 2)) { delete saved.noise; delete saved.echo; delete saved.gain; }
  // Прежнее качество по умолчанию (32 кбит/с) заменяется новым — 128.
  if (!(saved.v >= 3)) { if (saved.bitrate === 32000) delete saved.bitrate; saved.v = 3; }
  return saved;
}
const audioSettings = () => ({ ...AUDIO_DEFAULTS, ...storedAudio() });
const saveAudioSettings = (patch) => localStorage.setItem('mydia-audio', JSON.stringify({ ...storedAudio(), ...patch }));
const clock = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');

function joinBlocks(blocks) {
  const out = new Float32Array(blocks.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of blocks) { out.set(b, at); at += b.length; }
  return out;
}

/** Понижение частоты усреднением соседних отсчётов. */
function resample(data, from, to) {
  if (to >= from) return data;
  const step = from / to;
  const out = new Float32Array(Math.floor(data.length / step));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * step), b = Math.min(data.length, Math.floor((i + 1) * step) || a + 1);
    let sum = 0;
    for (let j = a; j < b; j++) sum += data[j];
    out[i] = sum / Math.max(1, b - a);
  }
  return out;
}

/** Преобразование частоты для сохраняемой записи — с фильтром браузера, без хрипа и свиста. */
async function convertRate(data, from, to) {
  if (to >= from || !data.length) return data;
  const offline = new OfflineAudioContext(1, Math.ceil(data.length * to / from), to);
  const buffer = offline.createBuffer(1, data.length, from);
  buffer.copyToChannel(data, 0);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.connect(offline.destination);
  source.start();
  return (await offline.startRendering()).getChannelData(0);
}

function wavBlob(samples, rate) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  // Пики выше предела уменьшают всю запись, а не срезаются: срез звучит как треск.
  let peak = 1;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, Math.round(samples[i] / peak * 32767), true);
  return new Blob([view], { type: 'audio/wav' });
}

/** Языки записи: подсказка модели распознавания. */
const SPEECH_LANGS = [['', 'Авто'], ['ru', 'Русский'], ['en', 'English'], ['ko', '한국어'], ['uk', 'Українська'], ['kk', 'Қазақша'], ['de', 'Deutsch'], ['fr', 'Français'], ['es', 'Español'], ['zh', '中文'], ['ja', '日本語']];
const speechLang = () => localStorage.getItem('mydia-speech-lang') || '';
const setSpeechLang = (code) => localStorage.setItem('mydia-speech-lang', code);
const recognize = (samples16k) => api('/api/transcribe?' + query({ lang: speechLang() }), { method: 'POST', body: wavBlob(samples16k, 16000) });
