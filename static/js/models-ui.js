// «Настройки → Модели»: модели всех устройств — скачать, включить, перезагрузить, выключить, удалить, журнал.
const modelSize = (bytes) => (bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + ' ГБ' : Math.max(1, Math.round(bytes / 1e6)) + ' МБ');
const modelsUi = { logs: new Map(), timer: null };

function localModelState(m) {
  if (m.job.running) return m.job.step || 'Скачивается…';
  if (!m.installed) return m.download ? 'не скачана · ' + modelSize(m.download) : 'не установлена';
  const size = m.size ? modelSize(m.size) : 'встроена';
  return m.service ? size + (m.up ? ' · включена' : ' · выключена') : size;
}

function localModelRow(d, m, redraw) {
  const act = async (action) => {
    const result = d.self && action === 'use' ? await api('/api/local-models', { json: { id: m.id, action } })
      : await api('/api/devices/manage', { json: { node: d.node, id: m.id, action } });
    await redraw();
    return result;
  };
  const id = (name) => name + '-' + (d.node || 'self') + '-' + m.id;
  const button = (name, label, key, run, cls = 'btn') => textButton(name, label, run, { id: id(key), class: cls });
  const remove = async () => {
    const warning = m.can_download ? 'Её можно будет скачать снова.' : 'Скачать её из приложения нельзя: вернуть получится только вручную.';
    if (!(await askConfirm({ title: 'Удалить модель с устройства «' + d.name + '»?', text: m.name + ' · ' + modelSize(m.size) + '. ' + warning, ok: 'Удалить', danger: true }))) return;
    toast('Удалено, освобождено ' + modelSize((await act('delete')).freed));
  };
  const speech = m.kind === 'speech', ready = m.installed && !m.job.running;
  const buttons = [
    ready && m.service ? button('power', m.up ? 'Выключить' : 'Включить', 'model-power', () => act(m.up ? 'stop' : 'start'), m.up ? 'btn' : 'btn-primary') : null,
    ready && m.service && m.up ? button('sync', 'Перезагрузить', 'model-restart', () => act('restart')) : null,
    d.self && speech && ready && !m.selected ? button('check', 'Использовать', 'model-use', async () => { await act('use'); toast('Распознаёт: ' + m.name); }) : null,
    !m.installed && m.can_download && !m.job.running ? button('download', 'Скачать', 'model-get', async () => { if (await allowDownload()) await act('download'); }, 'btn-primary') : null,
    m.job.running ? button('pause', 'Остановить', 'model-stop', () => act('cancel')) : null,
    m.can_delete && !m.job.running ? button('trash', 'Удалить', 'model-delete', remove, 'btn danger') : null,
  ].filter(Boolean);
  return el('div', { class: 'local-model' + (d.self && m.selected ? ' selected' : ''), id: id('local-model') },
    el('div', { class: 'local-model-head' }, icon(speech ? 'mic' : 'cpu'), el('strong', {}, m.name), d.self && m.selected ? el('span', { class: 'local-model-badge' }, 'выбрана') : null),
    el('div', { class: 'hint' }, [localModelState(m), m.note].filter(Boolean).join(' — ')),
    m.job.running && m.job.total ? el('progress', { max: m.job.total, value: m.job.done }) : null,
    m.job.error ? el('div', { class: 'warn' }, m.job.error) : null,
    buttons.length ? el('div', { class: 'row' }, buttons) : null);
}

/** Облачные модели и harness: скачивать нечего, видно только состояние. */
const cloudRow = (m) => el('div', { class: 'local-model' },
  el('div', { class: 'local-model-head' }, icon(isHarness(m.kind) ? 'terminal' : m.cloud ? 'cloud' : 'cpu'), el('strong', {}, m.name), isHarness(m.kind) ? el('span', { class: 'harness-badge' }, 'harness') : null),
  el('div', { class: 'hint' }, MODEL_STATES[m.state] || m.state));

function deviceModels(d, list, redraw) {
  const phoneHere = d.self && onPhone() && window.MyDiaAndroid.modelsStatus;
  // Языковые модели телефона держит само приложение: с другого устройства они только видны.
  const others = d.models.filter((m) => m.cloud || isHarness(m.kind) || (!d.self && d.kind === 'phone'));
  const log = modelsUi.logs.get(d.node);
  const journal = async () => {
    if (log) modelsUi.logs.delete(d.node);
    else modelsUi.logs.set(d.node, (await api('/api/devices/manage', { json: { node: d.node, action: 'log' } })).lines.join('\n') || 'Журнал пуст');
    await redraw();
  };
  return el('div', { class: 'settings-device', id: 'models-device-' + (d.node || 'self') },
    el('h3', {}, icon(DEVICE_ICONS[d.kind] || 'laptop'), deviceName(d)),
    !d.online ? el('p', { class: 'hint' }, 'Не в сети') : null,
    phoneHere ? el('div', { id: 'phone-models' }, phoneBody()) : null,
    ...(list || []).filter((m) => !phoneHere || m.kind === 'speech').map((m) => localModelRow(d, m, redraw)),
    ...others.map(cloudRow),
    !d.self && d.kind === 'phone' && d.online ? el('p', { class: 'hint' }, 'Языковые модели телефона скачиваются и включаются на самом телефоне.') : null,
    d.online && !phoneHere ? el('div', { class: 'row' }, textButton('list', log ? 'Скрыть журнал' : 'Журнал', journal, { id: 'models-log-' + (d.node || 'self') })) : null,
    log ? el('pre', { class: 'log' }, log) : null);
}

/** Какие модели есть и как подключаться к облачным. */
function connectionsBlock() {
  const s = state.status;
  const select = el('select', { class: 'input grow', id: 'default-model' }, s.providers.map((p) => el('option', { value: p.id }, p.name)));
  select.value = s.default_provider;
  select.addEventListener('change', safe(async () => {
    await api('/api/settings', { json: { default_provider: select.value } });
    localStorage.removeItem('mydia-model');
    $('model-select').replaceChildren();
    toast('Сохранено');
  }));
  return el('div', { class: 'sub-block', id: 'model-connections' },
    el('div', { class: 'row' }, el('span', { class: 'field-label' }, 'По умолчанию'), select),
    el('details', { id: 'model-keys' }, el('summary', {}, 'Подключения и API-ключи'), s.providers.map(providerRow)));
}

async function modelsCard() {
  clearTimeout(modelsUi.timer);
  const body = el('div', { id: 'all-models' });
  let seen = '';
  const redraw = async () => {
    const devices = await api('/api/devices');
    const lists = await Promise.all(devices.map((d) => (d.online ? api('/api/devices/manage', { json: { node: d.node, action: 'list' } }).catch(() => []) : [])));
    const phone = window.MyDiaAndroid?.modelsStatus ? window.MyDiaAndroid.modelsStatus() : '';
    const key = JSON.stringify([devices, lists, phone, [...modelsUi.logs]]);
    if (key === seen) return lists;
    seen = key;
    body.replaceChildren(...devices.map((d, i) => deviceModels(d, lists[i], redraw)));
    return lists;
  };
  body.append(el('p', { class: 'hint' }, 'Опрашиваю устройства…'));
  const tick = async () => {
    if (!body.isConnected && seen) return;
    let busy = false;
    if (state.view === 'settings' && $('models-card')?.classList.contains('open')) busy = (await redraw()).flat().some((m) => m.job?.running) || !!window.MyDiaAndroid;
    modelsUi.timer = setTimeout(safe(tick), busy ? 1500 : 3000);
  };
  modelsUi.timer = setTimeout(safe(tick), 200);
  return section('models-card', 'cpu', 'Модели', body, connectionsBlock());
}
