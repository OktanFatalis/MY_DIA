// Прогресс индекса, импорт базы через проводник и модели на телефоне.
const index = { info: null };
const percent = (done, total) => (total ? Math.floor(done * 100 / total) : 100);

function meter(id, label, value, done, total) {
  return el('div', { class: 'meter', id }, el('div', { class: 'meter-line' }, el('span', {}, label), el('span', {}, value)), el('progress', { max: Math.max(total, 1), value: done }));
}

function indexBody(s) {
  const left = s.chunks - s.vectors;
  const status = !s.model ? 'выключен' : s.paused ? 'пауза' : s.error ? 'ошибка' : left > 0 ? 'идёт' : 'готово';
  return [
    meter('index-meter', 'Файлы ' + s.ready + ' / ' + s.files + ' · ' + status, percent(s.vectors, s.chunks) + '%', s.vectors, s.chunks),
    el('div', { class: 'hint' }, 'Фрагменты ' + s.vectors + ' / ' + s.chunks + (s.model ? ' · ' + s.model : '')),
    left > 0 && s.current && !s.paused ? el('div', { class: 'hint' }, s.current) : null,
    s.error ? el('div', { class: 'warn' }, s.error) : null,
    el('div', { class: 'row' },
      textButton(s.paused ? 'play' : 'pause', s.paused ? 'Продолжить' : 'Пауза', () => indexAction(s.paused ? 'resume' : 'pause'), { id: 'index-pause' }),
      textButton('sync', s.error ? 'Повторить' : 'Пересобрать', () => { if (s.error) return indexAction('resume'); return askConfirm({ title: 'Пересчитать весь индекс?', ok: 'Пересчитать', icon: 'sync' }).then((yes) => yes && indexAction('rebuild')); }, { id: 'index-rebuild' })),
  ].filter(Boolean);
}

function paintIndex(s) {
  index.info = s;
  const busy = s.model && s.vectors < s.chunks;
  $('index-pill').hidden = !busy && !s.error;
  $('index-pill-text').textContent = s.error ? 'Индекс: ошибка' : (s.paused ? 'Индекс на паузе ' : 'Индексация ') + percent(s.vectors, s.chunks) + '%';
  $('index-pill-bar').value = s.chunks ? s.vectors / s.chunks : 0;
  $('index-body')?.replaceChildren(...indexBody(s));
}

const indexNote = () => el('div', { class: 'hint' }, 'Пересчитывается только изменившийся текст');
const indexAction = async (action) => paintIndex(await api('/api/index', { json: { action } }));

async function indexCard() {
  const card = section('index-card', 'database', 'Индекс поиска', el('div', { id: 'index-body' }));
  const s = await api('/api/index');
  paintIndex(s);
  card.querySelector('#index-body').replaceChildren(...indexBody(s));
  return card;
}

async function pollIndex() {
  if (!document.hidden && !$('lock-screen') && !$('login-dialog').open) {
    try { paintIndex(await api('/api/index')); } catch { /* нода перезапускается — попробуем позже */ }
  }
  const active = index.info && !index.info.paused && !index.info.error && index.info.vectors < index.info.chunks;
  setTimeout(pollIndex, active || state.view === 'settings' ? 2000 : 12000);
}

async function importFiles(list, progress) {
  const items = [...list].map((file) => {
    const parts = (file.webkitRelativePath || file.name).split('/');
    return { file, root: file.webkitRelativePath ? parts.shift() : 'Импорт', path: parts.join('/') };
  }).filter((i) => !i.path.split('/').some((p) => p.startsWith('.')));
  if (!items.length) return;
  const { folder } = await api('/api/import', { json: { name: items[0].root } });
  let done = 0, failed = 0, next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      try { await api('/api/import/file?' + query({ folder, path: item.path }), { method: 'PUT', body: item.file }); } catch (e) { failed++; console.warn(item.path, e.message); }
      done++;
      progress.replaceChildren(meter('import-meter', item.path, done + ' / ' + items.length, done, items.length));
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  progress.replaceChildren(el('p', {}, 'Импортировано ' + (done - failed) + ' → ' + folder + (failed ? ' · не удалось: ' + failed : '')));
  await loadTree();
}

async function importZip(file, progress) {
  progress.replaceChildren(el('p', { class: 'hint' }, 'Распаковываю ' + file.name + '…'));
  const r = await api('/api/import/zip?' + query({ name: file.name }), { method: 'PUT', body: file });
  progress.replaceChildren(el('p', {}, 'Импортировано ' + r.files + ' → ' + r.folder + (r.skipped ? ' · пропущено: ' + r.skipped : '')));
  await loadTree();
}

function importCard() {
  const progress = el('div', { id: 'import-progress' });
  const picker = (id, props, run) => {
    const input = el('input', { type: 'file', id, hidden: true, ...props });
    input.addEventListener('change', safe(async () => { if (input.files.length) await run(input.files); input.value = ''; }));
    return input;
  };
  const folder = picker('import-folder', { webkitdirectory: true }, (f) => importFiles(f, progress));
  const many = picker('import-files', { multiple: true }, (f) => importFiles(f, progress));
  const zip = picker('import-zip', { accept: '.zip,application/zip' }, (f) => importZip(f[0], progress));
  return section('import-card', 'upload', 'Импорт в архив',
    el('div', { class: 'row' },
      // На телефоне выбор папки недоступен — там файлы или zip.
      window.MyDiaAndroid ? null : textButton('folder', 'Папка', () => folder.click(), { id: 'import-folder-button', class: 'btn-primary' }),
      textButton('file', 'Файлы', () => many.click(), { id: 'import-files-button' }),
      textButton('download', 'ZIP', () => zip.click(), { id: 'import-zip-button' })),
    folder, many, zip, progress);
}

const gb = (bytes) => (bytes / 1e9).toFixed(2) + ' ГБ';

function phoneBody() {
  const s = JSON.parse(window.MyDiaAndroid.modelsStatus());
  const complete = s.items.filter((i) => i.selected).every((i) => i.done === i.size);
  const row = (i) => {
    const text = i.done === i.size ? (i.running ? 'работает' : 'скачана') : gb(i.done) + ' / ' + gb(i.size);
    const bar = meter('model-' + i.id, i.title, i.off ? 'выключена' : text, i.done, i.size);
    // Выключатель: работающая модель греет телефон, даже когда ею не пользуются.
    const power = window.MyDiaAndroid.power && i.selected && i.done === i.size ? powerButton({ id: i.chat ? 'chat' : 'embed', name: i.title, on: !i.off && i.running,
      set: (on) => window.MyDiaAndroid.power(i.chat ? 'chat' : 'embed', on) }, async () => {}) : null;
    const trash = window.MyDiaAndroid.deleteModel && i.done > 0 && !s.downloading ? iconButton('trash', 'Удалить с устройства', async () => {
      if (!(await askConfirm({ title: 'Удалить модель с устройства?', text: i.title + ' · ' + gb(i.done) + '. Её можно будет скачать снова.', ok: 'Удалить', danger: true }))) return;
      window.MyDiaAndroid.deleteModel(i.id);
      toast('Модель удалена');
    }, { class: 'danger', id: 'model-trash-' + i.id }) : null;
    if (!i.chat) return el('div', { class: 'model-choice' }, bar, power, trash);
    const radio = el('input', { type: 'radio', name: 'phone-model', id: 'choose-' + i.id, checked: i.selected });
    radio.addEventListener('change', () => window.MyDiaAndroid.chooseModel(i.id));
    return el('div', { class: 'model-choice' }, el('label', { class: 'model-choice' }, radio, bar), power, trash);
  };
  // «Зрение» — отдельный файл к чат-модели: с ним она принимает фото из чата.
  const eye = (v) => {
    const ready = v.done === v.size, owner = s.items.find((i) => i.id === v.chat);
    return el('div', { class: 'model-choice vision-row', id: 'vision-' + v.chat },
      el('span', { class: 'model-text grow' }, el('span', {}, v.title + ' · картинки'), el('small', {}, ready ? 'скачано: ' + owner.title.split(' · ')[0] + ' понимает фото' : v.done ? gb(v.done) + ' / ' + gb(v.size) : gb(v.size))),
      !ready && !s.downloading ? textButton('download', 'Скачать', async () => { if (await allowDownload()) window.MyDiaAndroid.addVision(v.chat); }, { id: 'vision-get-' + v.chat }) : null,
      v.done > 0 && !s.downloading ? iconButton('trash', 'Удалить с устройства', () => { window.MyDiaAndroid.deleteModel(v.id); toast('Удалено'); }, { class: 'danger', id: 'vision-trash-' + v.chat }) : null);
  };
  return [
    ...s.items.map(row),
    s.vision ? el('h3', {}, 'Распознавание картинок') : null,
    ...(s.vision || []).map(eye),
    s.message ? el('div', { class: 'hint', id: 'model-message' }, s.message) : null,
    s.error ? el('div', { class: 'warn', id: 'model-error' }, s.error) : null,
    el('div', { class: 'row' },
      !complete && !s.downloading ? textButton('download', 'Скачать', async () => {
        // Модели весят гигабайты: по мобильной сети — только после подтверждения.
        if (!(await allowDownload())) return;
        window.MyDiaAndroid.downloadModels();
      }, { id: 'model-download', class: 'btn-primary' }) : null,
      s.downloading ? textButton('pause', 'Остановить', () => window.MyDiaAndroid.pauseDownload(), { id: 'model-pause' }) : null,
      !complete && !s.downloading ? textButton('folder', 'Из файла', () => window.MyDiaAndroid.importModel(), { id: 'model-import' }) : null,
      textButton('sync', 'Перезапустить', () => window.MyDiaAndroid.restartModels(), { id: 'model-restart' }),
      textButton('list', 'Журнал', () => { modelsUi.logs.has('') ? modelsUi.logs.delete('') : modelsUi.logs.set('', window.MyDiaAndroid.log()); }, { id: 'model-log' })),
  ].filter(Boolean);
}


/** Модели весят много: по мобильной сети — только после согласия. */
const allowDownload = async () => (await api('/api/sync/auto')).network !== 'mobile'
  || askConfirm({ title: 'Мобильная сеть', text: 'Модели весят сотни мегабайт и больше. Всё равно скачивать?', ok: 'Скачать', icon: 'wifi' });
