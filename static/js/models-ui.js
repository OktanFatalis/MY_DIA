// «Настройки → Модели на устройстве»: выбор распознавания речи, скачивание и удаление моделей.
const modelSize = (bytes) => (bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + ' ГБ' : Math.max(1, Math.round(bytes / 1e6)) + ' МБ');

function localModelState(m) {
  if (m.job.running) return m.job.step || 'Скачивается…';
  if (!m.installed) return m.download ? 'не скачана · ' + modelSize(m.download) : 'не установлена';
  return (m.size ? 'на устройстве · ' + modelSize(m.size) : 'встроена') + (m.up ? ' · работает' : '');
}

function localModelRow(m, act) {
  const button = (name, label, id, run, cls = 'btn') => textButton(name, label, run, { id: id + '-' + m.id, class: cls });
  const remove = async () => {
    const warning = m.can_download ? 'Её можно будет скачать снова.' : 'Скачать её из приложения нельзя: вернуть получится только вручную.';
    if (!(await askConfirm({ title: 'Удалить модель с устройства?', text: m.name + ' · ' + modelSize(m.size) + '. ' + warning + '\n\n' + m.paths.join('\n'), ok: 'Удалить', danger: true }))) return;
    const { freed } = await act(m.id, 'delete');
    toast('Удалено, освобождено ' + modelSize(freed));
  };
  const speech = m.kind === 'speech';
  const buttons = [
    speech && m.installed && !m.selected ? button('check', 'Использовать', 'model-use', async () => { await act(m.id, 'use'); toast('Распознаёт: ' + m.name); await showSettings(); }, 'btn-primary') : null,
    !m.installed && m.can_download && !m.job.running ? button('download', 'Скачать', 'model-get', async () => { if (await allowDownload()) await act(m.id, 'download'); }, 'btn-primary') : null,
    m.job.running ? button('pause', 'Остановить', 'model-stop', () => act(m.id, 'cancel')) : null,
    m.can_delete && !m.job.running ? button('trash', 'Удалить', 'model-delete', remove, 'btn danger') : null,
  ].filter(Boolean);
  return el('div', { class: 'local-model' + (m.selected ? ' selected' : ''), id: 'local-model-' + m.id },
    el('div', { class: 'local-model-head' }, icon(speech ? 'mic' : 'cpu'), el('strong', {}, m.name), m.selected ? el('span', { class: 'local-model-badge' }, 'выбрана') : null),
    el('div', { class: 'hint' }, [localModelState(m), m.note].filter(Boolean).join(' — ')),
    m.job.running && m.job.total ? el('progress', { max: m.job.total, value: m.job.done }) : null,
    m.job.error ? el('div', { class: 'warn' }, m.job.error) : null,
    buttons.length ? el('div', { class: 'row' }, buttons) : null);
}

async function localModelsCard() {
  const body = el('div', { id: 'local-models' });
  let seen = '', list = [];
  const draw = (next) => {
    list = next;
    const key = JSON.stringify(next);
    if (key === seen) return;
    seen = key;
    const group = (kind, title) => {
      const own = next.filter((m) => m.kind === kind);
      return own.length ? [el('h3', {}, title), own.map((m) => localModelRow(m, act))] : [];
    };
    body.replaceChildren(...[group('speech', 'Распознавание речи'), group('llm', 'Языковые модели')].flat(2));
  };
  const refresh = async () => draw(await api('/api/local-models'));
  const act = async (id, action) => {
    const result = await api('/api/local-models', { json: { id, action } });
    await refresh();
    return result;
  };
  await refresh();
  if (!list.length) return null;
  live(body, async () => { await refresh(); return list.some((m) => m.job.running) ? 700 : 4000; });
  return section('local-models-card', 'download', 'Модели на устройстве', body);
}
