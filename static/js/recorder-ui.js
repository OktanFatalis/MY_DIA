// Панель записи: бегущая волна по громкости, таймер и живой текст, появляющийся по словам.
const recorderUi = { levels: [], level: 0, frame: 0, last: 0, busy: false, started: 0 };
const WAVE = { bar: 3, gap: 3, step: 55 };

/** Громкость блока микрофона 0…1; корень растягивает тихую речь, чтобы волна была живой. */
function loudness(block) {
  let energy = 0;
  for (const v of block) energy += v * v;
  return Math.min(1, Math.sqrt(Math.sqrt(energy / block.length)) * 1.7 - 0.12);
}

function paintWave(now) {
  const canvas = $('record-wave');
  if (!canvas?.isConnected || $('record-bar').hidden) return;
  const w = canvas.clientWidth, h = canvas.clientHeight, dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const c = canvas.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  const pitch = WAVE.bar + WAVE.gap, count = Math.ceil(w / pitch) + 2;
  while (now - recorderUi.last >= WAVE.step) {
    recorderUi.levels.push(recorderUi.busy ? 0 : recorderUi.level);
    if (recorderUi.levels.length > count) recorderUi.levels.shift();
    recorderUi.last = now - recorderUi.last > 500 ? now : recorderUi.last + WAVE.step;
  }
  // Плавный сдвиг между отсчётами: волна течёт, а не прыгает.
  const shift = (now - recorderUi.last) / WAVE.step * pitch;
  c.fillStyle = getComputedStyle(canvas).color;
  const n = recorderUi.levels.length;
  for (let i = 0; i < count; i++) {
    const x = w - i * pitch - shift;
    let value = recorderUi.levels[n - 1 - i] || 0;
    // Пока идёт распознавание, по полосе бежит волна.
    if (recorderUi.busy) value = 0.1 + 0.45 * Math.max(0, Math.sin(x / 38 - now / 170)) ** 2;
    const bh = Math.max(WAVE.bar, value * (h - 4));
    c.globalAlpha = Math.max(0.12, Math.min(1, x / (w * 0.28))) * (value > 0.02 ? 1 : 0.35);
    c.beginPath();
    c.roundRect(x, (h - bh) / 2, WAVE.bar, bh, WAVE.bar / 2);
    c.fill();
  }
  c.globalAlpha = 1;
  $('record-halo').style.transform = 'scale(' + (1 + (recorderUi.busy ? 0 : recorderUi.level) * 0.75).toFixed(3) + ')';
  recorderUi.level *= 0.93;
  recorderUi.frame = requestAnimationFrame(paintWave);
}

/** Слова остаются на своих местах; анимируются только новые. */
function showLive(done, partial, error) {
  const box = $('live-words');
  const final = done.split(/\s+/).filter(Boolean);
  const words = [...final, ...partial.split(/\s+/).filter(Boolean)];
  words.forEach((word, i) => {
    let span = box.children[i];
    if (!span) box.append(span = el('span', { class: 'live-word' }), ' ');
    span = box.children[i];
    if (span.textContent !== word) span.textContent = word;
    span.classList.toggle('partial', i >= final.length);
  });
  while (box.children.length > words.length) { box.lastChild.remove(); box.lastElementChild.remove(); }
  $('live-hint').hidden = words.length > 0 || !!error;
  // Длинная речь разворачивает панель на весь экран.
  if (state.view === 'chat' && words.length > (state.status?.expand_words || 40)) $('composer').classList.add('expanded');
  $('live-error').textContent = error || '';
  $('live-text').scrollTop = $('live-text').scrollHeight;
}

function openRecorder(title, showText, choose = false) {
  // В чате запись можно отправить голосовым или текстом; в заметках и на холсте — только текстом.
  $('record-text').hidden = !choose;
  $('record-done').title = choose ? 'Отправить голосовым' : 'Готово';
  setIcon($('record-done'), choose ? 'send' : 'check');
  const lang = $('record-lang');
  if (!lang.options.length) lang.append(...SPEECH_LANGS.map(([value, name]) => el('option', { value }, name)));
  lang.value = speechLang();
  lang.onchange = () => setSpeechLang(lang.value);
  $('record-title').textContent = title;
  $('record-time').textContent = '0:00';
  $('live-words').replaceChildren();
  $('live-error').textContent = '';
  $('live-hint').hidden = false;
  $('live-hint').textContent = 'Говорите…';
  $('live-text').hidden = !showText;
  Object.assign(recorderUi, { levels: [], level: 0, busy: false, last: performance.now(), started: Date.now() });
  $('record-bar').classList.remove('processing');
  $('record-bar').hidden = false;
  // Вне чата (диктовка в заметку, на холст) панель всплывает листом снизу.
  if (state.view === 'chat') $('composer').classList.add('recording');
  else document.body.append(el('div', { id: 'record-sheet' }, $('record-bar')));
  $('record-done').disabled = $('record-cancel').disabled = $('record-text').disabled = false;
  cancelAnimationFrame(recorderUi.frame);
  recorderUi.frame = requestAnimationFrame(paintWave);
}

function recorderBusy() {
  recorderUi.busy = true;
  $('record-bar').classList.add('processing');
  $('record-title').textContent = 'Распознаю…';
  $('record-done').disabled = $('record-cancel').disabled = $('record-text').disabled = true;
}

/** Закрывает панель и стирает живой текст: он не должен оставаться у поля ввода. */
function closeRecorder() {
  cancelAnimationFrame(recorderUi.frame);
  $('record-bar').hidden = true;
  $('live-words').replaceChildren();
  $('live-error').textContent = '';
  $('composer').classList.remove('recording');
  const sheet = $('record-sheet');
  if (sheet) { $('composer').insertBefore($('record-bar'), $('composer').querySelector('.composer-row')); sheet.remove(); }
}

/** Если модель распознавания выключена, предлагаем включить её прямо из панели. */
async function checkSpeech() {
  const s = await api('/api/speech');
  if (s.state === 'ready' || s.state === 'loading' || (s.mode !== 'server' && !s.disabled) || $('record-bar').hidden) return;
  $('live-error').replaceChildren('Модель распознавания выключена. ', s.controllable ? el('button', { type: 'button', class: 'chip', id: 'record-enable-speech', onclick: safe(async () => {
    await api('/api/speech', { json: { action: 'load' } });
    $('live-error').textContent = 'Загружаю модель… говорите, запись идёт';
  }) }, 'Включить') : '');
}
