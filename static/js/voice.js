// Запись с микрофона с распознаванием в реальном времени.
const voice = { active: null };
const SEGMENT = { silence: 0.7, longest: 18, every: 0.8, quiet: 0.006 };

/** Копит звук, режет его на фразы по паузам и распознаёт по мере речи. */
function liveTranscriber(rate, show) {
  const state = { blocks: [], length: 0, offset: 0, spoke: false, silent: 0, text: [], words: [], waiting: [], partial: '', busy: false, queue: Promise.resolve(), asked: 0, error: '' };
  // Фраза, ушедшая на распознавание, остаётся на экране черновиком, пока не придёт окончательный текст.
  const paint = () => show(state.text.join(' '), [...state.waiting, state.partial].join(' ').trim(), state.error);
  const take = () => resample(joinBlocks(state.blocks), rate, 16000);
  const commit = () => {
    if (!state.spoke) { state.offset += state.length / rate; state.blocks = []; state.length = 0; return; }
    const samples = take(), at = state.offset;
    state.offset += state.length / rate;
    state.waiting.push(state.partial);
    Object.assign(state, { blocks: [], length: 0, spoke: false, silent: 0, partial: '' });
    // Фразы распознаются по очереди, чтобы текст не перепутался.
    state.queue = state.queue.then(async () => {
      try {
        const heard = await recognize(samples);
        if (heard.text) state.text.push(heard.text);
        state.words.push(...heard.words.map((w) => ({ w: w.w, s: w.s + at, e: w.e + at })));
        state.error = '';
      } catch (e) { state.error = e.message; }
      state.waiting.shift();
      paint();
    });
  };
  const preview = async () => {
    state.busy = true;
    const at = state.offset;
    try {
      const heard = await recognize(take());
      if (at === state.offset) { state.partial = heard.text; state.error = ''; }
    } catch (e) { state.error = e.message; }
    state.busy = false;
    paint();
  };
  return {
    push(block) {
      state.blocks.push(block);
      state.length += block.length;
      let energy = 0;
      for (const v of block) energy += v * v;
      // Без автогромкости микрофон тише, поэтому порог тишины невысокий.
      const loud = Math.sqrt(energy / block.length) > SEGMENT.quiet;
      if (loud) { state.spoke = true; state.silent = 0; } else state.silent += block.length / rate;
      const seconds = state.length / rate;
      if ((state.spoke && state.silent >= SEGMENT.silence) || seconds >= SEGMENT.longest) commit();
      else if (!state.spoke && seconds > 2) { state.offset += seconds; state.blocks = []; state.length = 0; }
      else if (state.spoke && !state.busy && Date.now() - state.asked > SEGMENT.every * 1000 && seconds > 0.6) { state.asked = Date.now(); preview(); }
    },
    async finish() {
      commit();
      await state.queue;
      return { text: state.text.join(' '), words: state.words, error: state.error };
    },
  };
}

/** Звуковой контекст с частотой микрофона: лишнее преобразование частоты даёт хрип. */
function captureContext(stream) {
  const rate = stream.getAudioTracks()[0]?.getSettings().sampleRate;
  try {
    const context = new AudioContext({ latencyHint: 'playback', ...(rate ? { sampleRate: rate } : {}) });
    context.createMediaStreamSource(stream);
    return context;
  } catch { return new AudioContext({ latencyHint: 'playback' }); }
}

/** Запись до нажатия «Готово». Возвращает null при отмене. */
const record = (options) => guarded(() => capture(options));

async function capture({ keep, title, choose = false }) {
  if (voice.active) return null;
  if (!navigator.mediaDevices) throw new Error('Микрофон доступен только по https или на localhost');
  voice.active = true;
  const settings = audioSettings();
  let stream, context, live, tap, recorder, timer;
  const everything = [], parts = [];
  const release = () => {
    keepScreen(false);
    clearInterval(timer);
    if (tap) tap.port.onmessage = null;
    stream?.getTracks().forEach((t) => t.stop());
    if (context && context.state !== 'closed') context.close();
    closeRecorder();
    $('mic-button').disabled = $('voice-note-button').disabled = false;
    voice.active = null;
  };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: settings.echo, noiseSuppression: settings.noise, autoGainControl: settings.gain, channelCount: 1 } });
    context = captureContext(stream);
    await context.audioWorklet.addModule('/js/pcm-worklet.js');
    await context.resume();
    openRecorder(title, settings.live, choose);
    keepScreen(true);
    live = liveTranscriber(context.sampleRate, settings.live ? showLive : () => {});
    tap = new AudioWorkletNode(context, 'pcm-tap', { numberOfOutputs: 0 });
    // Отсчёты копим, только если из них будет файл: 10 минут — это сотня мегабайт памяти.
    tap.port.onmessage = (e) => { if (keep && settings.format !== 'opus') everything.push(e.data); recorderUi.level = Math.max(recorderUi.level, loudness(e.data)); live.push(e.data); };
    context.createMediaStreamSource(stream).connect(tap);
    if (keep && settings.format === 'opus') {
      recorder = new MediaRecorder(stream, { audioBitsPerSecond: settings.bitrate });
      recorder.ondataavailable = (e) => parts.push(e.data);
      recorder.start();
    }
    $('mic-button').disabled = $('voice-note-button').disabled = true;
    timer = setInterval(() => { $('record-time').textContent = clock((Date.now() - recorderUi.started) / 1000); }, 250);
    safe(checkSpeech)();
    const accepted = await new Promise((resolve) => {
      $('record-done').onclick = () => resolve('voice');
      $('record-text').onclick = () => resolve('text');
      $('record-cancel').onclick = () => resolve(false);
    });
    clearInterval(timer);
    tap.port.onmessage = null;
    if (recorder) await new Promise((r) => { recorder.onstop = r; recorder.stop(); });
    stream.getTracks().forEach((t) => t.stop());
    if (!accepted) return null;
    recorderBusy();
    const rate = context.sampleRate;
    const result = { ...(await live.finish()), settings, mode: accepted };
    if (keep && accepted !== 'text') {
      if (recorder) {
        const type = recorder.mimeType;
        result.blob = new Blob(parts, { type });
        result.query = { ext: type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm' };
      } else {
        const target = Math.min(settings.rate, rate);
        result.blob = wavBlob(await convertRate(joinBlocks(everything), rate, target), target);
        result.query = { ext: 'wav', flac: settings.format === 'flac' };
      }
    }
    return result;
  } finally { release(); }
}

/** Диктовка: распознанный текст попадает в поле сообщения. */
async function dictate() {
  const result = await record({ keep: false, title: 'Голосовой ввод' });
  if (result) putDictated(result);
}

/** Распознанный текст — в поле сообщения; длинный разворачивает поле на весь экран. */
function putDictated(result) {
  $('composer').classList.toggle('expanded', false);
  if (!result.text) return toast(result.error || 'Речь не распознана', !!result.error);
  const area = $('chat-input');
  area.value = (area.value.trim() + ' ' + result.text).trim();
  area.dispatchEvent(new Event('input'));
  area.focus();
  if (area.value.length > (state.status?.expand_chars || 280)) setExpanded(true);
}

/** Аудиозаметка: сохраняется оригинал, расшифровка и время каждого слова. */
const voiceNote = () => guarded(noteRecording, true);

async function noteRecording() {
  const result = await record({ keep: true, title: 'Аудиозаметка' });
  if (!result) return;
  const room = state.view === 'chat' && isRoom(chat.path) ? roomDir(chat.path) + '/files' : '';
  let saved;
  try {
    saved = await api('/api/audio?' + query({ ...result.query, ...(room ? { dir: room } : {}) }), { method: 'PUT', body: result.blob });
  } catch (e) {
    // Если нода недоступна, не теряем запись.
    el('a', { href: URL.createObjectURL(result.blob), download: 'zapis.' + result.query.ext }).click();
    throw e;
  }
  await api('/api/transcript', { json: { note: saved.path, audio: saved.audio, text: result.text, words: result.words } });
  if (result.error) toast(result.error, true);
  // В чате-папке запись становится сообщением: файл и расшифровка.
  if (room) return postVoice(saved.audio, result.text);
  await loadTree();
  await openFile(saved.path);
}

function initVoice() {
  $('mic-button').addEventListener('click', safe(voiceMessage));
  $('voice-note-button').addEventListener('click', safe(voiceNote));
}
