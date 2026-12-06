// Расшифровка записи: текст под плеером, исправление с сохранённым оригиналом и повторное распознавание.

/**
 * Блок под волной. Исправленный текст показывается первым, оригинал — по переключателю.
 * onWords получает метки слов и их элементы, чтобы плеер подсвечивал сказанное.
 */
function transcriptBlock(path, seek, onWords) {
  const words = el('div', { class: 'player-words', hidden: true });
  const tabs = el('div', { class: 'segmented transcript-tabs', hidden: true });
  const node = el('div', { class: 'player-transcript' }, tabs, words);
  let data = { text: '', original: '', words: [], edited: false }, original = false;
  const draw = () => {
    const showOriginal = original || !data.edited;
    tabs.hidden = !data.edited;
    tabs.replaceChildren(...[['Исправленный', false], ['Оригинал', true]].map(([label, value]) => el('button', { type: 'button', class: value === original ? 'active' : '', 'aria-pressed': String(value === original),
      onclick: () => { original = value; draw(); } }, label)));
    const spans = showOriginal && data.words.length ? data.words.map((w) => el('span', { title: clock(w.s), onclick: () => seek(w.s) }, w.w)) : [];
    words.replaceChildren(...(spans.length ? spans.flatMap((s) => [s, ' ']) : [showOriginal ? data.original : data.text]));
    words.hidden = !(spans.length || (showOriginal ? data.original : data.text));
    onWords(spans.length ? data.words : [], spans);
  };
  const load = async () => {
    // Записи с другой ноды и прочие чужие файлы расшифровки не имеют.
    try { data = await api('/api/transcript?' + query({ audio: path })); } catch { return; }
    draw();
  };
  load();
  return { node, load, open: () => editTranscript(path) };
}

/** Распознаёт сохранённую запись ещё раз текущей моделью. */
async function recognizeFile(path) {
  const res = await fetch(rawUrl(path));
  if (!res.ok) throw new Error('файл записи не найден');
  const context = new AudioContext();
  let samples;
  try {
    const decoded = await context.decodeAudioData(await res.arrayBuffer());
    samples = await convertRate(decoded.getChannelData(0), decoded.sampleRate, 16000);
  } finally { context.close(); }
  // Длинная запись уходит частями: каждая помещается в один запрос.
  const part = 16000 * 120, texts = [], words = [];
  for (let at = 0; at < samples.length; at += part) {
    const heard = await recognize(samples.subarray(at, at + part));
    if (heard.text) texts.push(heard.text);
    words.push(...heard.words.map((w) => ({ w: w.w, s: w.s + at / 16000, e: w.e + at / 16000 })));
  }
  return { text: texts.join(' '), words };
}

/** После изменения расшифровки обновляем плееры и открытую заметку, если её текст переписан. */
async function transcriptChanged(path, updated = []) {
  await loadTree();
  if (files.path && updated.includes(files.path)) await openFile(files.path, files.editing);
  document.querySelectorAll('.player').forEach((p) => { if (p.dataset.audio === path) p.reloadText?.(); });
}

async function editTranscript(path) {
  // Несохранённые правки не должны столкнуться с переписанной заметкой.
  await flushSave();
  const data = await api('/api/transcript?' + query({ audio: path }));
  const area = el('textarea', { class: 'input', id: 'transcript-text', value: data.text, readOnly: data.readonly, rows: 10, placeholder: 'Расшифровки пока нет — распознайте запись или напишите текст сами' });
  const source = el('div', { id: 'transcript-original', hidden: true }, data.original || 'Оригинала нет: запись ещё не распознавалась.');
  const tabs = el('div', { class: 'segmented choice', id: 'transcript-tabs' });
  let view = 'text', current = data;
  const show = (name) => {
    view = name;
    area.hidden = view !== 'text';
    source.hidden = view !== 'original';
    tabs.replaceChildren(...[['text', 'Исправленный', 'edit'], ['original', 'Оригинал', 'eye']].map(([id, label, mark]) =>
      el('button', { type: 'button', id: 'transcript-tab-' + id, class: id === view ? 'active' : '', 'aria-pressed': String(id === view), onclick: () => show(id) }, icon(mark), el('span', {}, label))));
  };
  show('text');
  const revert = textButton('rotate', 'Вернуть оригинал', () => { area.value = current.original; show('text'); }, { id: 'transcript-revert' });
  const again = textButton('sync', 'Распознать заново', async () => {
    if (current.original && !(await askConfirm({ title: 'Распознать заново?', text: 'Оригинал и ваши исправления этой расшифровки заменятся новым результатом.', ok: 'Распознать', icon: 'sync' }))) return;
    again.disabled = true;
    toast('Распознаю…');
    try {
      const heard = await recognizeFile(path);
      if (!heard.text) return toast('Речь не распознана', true);
      await api('/api/transcript', { json: { audio: path, text: heard.text, words: heard.words } });
      current = await api('/api/transcript?' + query({ audio: path }));
      area.value = current.text;
      source.textContent = current.original;
      await transcriptChanged(path);
      toast('Готово');
    } finally { again.disabled = false; }
  }, { id: 'transcript-again' });
  if (data.readonly) revert.hidden = again.hidden = true;
  await formDialog({ id: 'transcript-modal', icon: 'text', title: 'Расшифровка записи', ok: data.readonly ? 'Закрыть' : 'Сохранить', focus: area,
    body: [tabs, area, source, el('div', { class: 'row' }, revert, again), el('p', { class: 'hint' }, 'Оригинал сохраняется всегда. Исправленный текст попадает в поиск и заменяет прежний в заметке.')],
    submit: async () => {
      if (data.readonly) return true;
      if (area.value.trim() !== current.text.trim()) {
        const { updated } = await api('/api/transcript/edit', { json: { audio: path, text: area.value } });
        await transcriptChanged(path, updated);
        toast('Расшифровка сохранена');
      }
      return true;
    } });
}
