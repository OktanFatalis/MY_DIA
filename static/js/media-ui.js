// Настройки записи звука и обогащение целой базы.
function audioCard() {
  const s = audioSettings();
  const select = (id, key, options, number) => {
    const node = el('select', { class: 'input', id }, options.map(([v, label]) => el('option', { value: v }, label)));
    node.value = s[key];
    node.addEventListener('change', () => { saveAudioSettings({ [key]: number ? Number(node.value) : node.value }); paint(); });
    return node;
  };
  const check = (key, label) => {
    const box = el('input', { type: 'checkbox', id: 'audio-' + key, checked: s[key] });
    box.addEventListener('change', () => saveAudioSettings({ [key]: box.checked }));
    return el('label', { class: 'base-label' }, box, el('span', {}, label));
  };
  const row = (label, node) => el('div', { class: 'row' }, el('span', { class: 'field-label' }, label), node);
  const bitrate = row('Битрейт', select('audio-bitrate', 'bitrate', [16, 24, 32, 48, 64, 96, 128].map((k) => [k * 1000, k + ' кбит/с']), true));
  const rate = row('Частота', select('audio-rate', 'rate', [[16000, '16 кГц · речь'], [24000, '24 кГц'], [48000, '48 кГц · полная']], true));
  const size = el('div', { class: 'hint', id: 'audio-size' });
  const paint = () => {
    const now = audioSettings();
    bitrate.hidden = now.format !== 'opus';
    rate.hidden = now.format === 'opus';
    const bytes = now.format === 'opus' ? now.bitrate / 8 * 60 : now.rate * 2 * 60 * (now.format === 'flac' ? 0.55 : 1);
    size.textContent = '≈ ' + (bytes / 1e6).toFixed(bytes < 1e6 ? 2 : 1) + ' МБ за минуту' + (now.format === 'flac' ? ' (зависит от звука)' : '');
  };
  const card = section('audio-card', 'mic', 'Запись звука',
    row('Формат', select('audio-format', 'format', [['opus', 'Opus · сжатый'], ['flac', 'FLAC · без потерь'], ['wav', 'WAV · без сжатия']])),
    bitrate, rate, size,
    el('div', { class: 'row' }, check('live', 'Текст в реальном времени'), check('noise', 'Шумоподавление'), check('echo', 'Эхоподавление'), check('gain', 'Автогромкость')));
  paint();
  return card;
}

async function enrichCard() {
  const list = await api('/api/bases');
  const scope = el('select', { class: 'input grow', id: 'enrich-scope' }, list.map((b) => el('option', { value: b.id }, baseName(b.id) + ' · ' + b.files)));
  const provider = assistModel();
  const body = el('div', { id: 'enrich-progress' });
  const redo = el('input', { type: 'checkbox', id: 'enrich-redo' });
  const paint = (p) => {
    body.replaceChildren(p.total ? meter('enrich-meter', p.running ? p.current : 'Готово' + (p.failed ? ' · ошибок: ' + p.failed : ''), p.done + ' / ' + p.total, p.done, p.total) : '',
      p.error ? el('div', { class: 'warn' }, p.error) : '',
      p.running ? textButton('stop', 'Остановить', async () => { await api('/api/enrich', { method: 'DELETE' }); }, { id: 'enrich-stop' }) : '');
  };
  const watch = async () => {
    const p = await api('/api/enrich');
    paint(p);
    if (p.running && body.isConnected) setTimeout(safe(watch), 1500);
  };
  const card = section('enrich-card', 'enrich', 'Обогащение для поиска',
    el('div', { class: 'row' }, scope, provider),
    el('div', { class: 'row' }, textButton('spark', 'Обогатить базу', async () => {
      if (state.status.providers.find((p) => p.id === provider.value)?.cloud && !(await askConfirm({ title: 'Облачная модель', text: 'Все заметки этой базы уйдут в облачную модель. Продолжить?', ok: 'Продолжить', icon: 'cloud' }))) return;
      const p = await api('/api/enrich', { json: { provider: provider.value, scope: scope.value, redo: redo.checked } });
      if (!p.total) toast('Обогащать нечего');
      await watch();
    }, { class: 'btn-primary', id: 'enrich-start' }), el('label', { class: 'base-label' }, redo, el('span', {}, 'Заново'))),
    body);
  setTimeout(safe(watch), 0);
  return card;
}

async function basesCard() {
  const [list, pair] = await Promise.all([api('/api/bases'), api('/api/pair')]);
  const paired = !!pair.peer;
  return section('bases-card', 'database', 'Базы знаний',
    list.map((b) => el('div', { class: 'row' }, el('span', { class: 'grow' }, baseName(b.id)),
      el('span', { class: 'hint' }, b.files + ' файлов' + (b.pending ? ' · в очереди ' + b.pending : '')),
      engineSwitch(b, paired),
      b.own ? iconButton('upload', 'Добавить файлы или zip', () => addToBase(b.id)) : null,
      b.own ? iconButton('trash', 'В корзину', async () => { if (!(await askConfirm({ title: 'Убрать базу в корзину?', text: baseName(b.id), ok: 'В корзину', danger: true }))) return; await api('/api/file?' + query({ path: b.id }), { method: 'DELETE' }); await showSettings(); }) : null)),
    el('p', { class: 'hint', id: 'engine-hint' }, paired ? 'Значок выбирает, чьи эмбеддинги использовать для поиска по базе. Если другая нода не в сети, поиск идёт по словам и прежним векторам.'
      : 'Чтобы считать эмбеддинги базы на ноутбуке, подключите его в «Синхронизации» на этом устройстве.'),
    el('div', { class: 'row' }, textButton('plus', 'Новая база', async () => { await createBase(); await showSettings(); }, { id: 'bases-new' })));
}
