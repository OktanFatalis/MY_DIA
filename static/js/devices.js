// «Настройки чата → Языковая модель»: устройства; нажатие раскрывает модели этого устройства и их состояние.
const DEVICE_ICONS = { phone: 'phone', laptop: 'laptop', server: 'server' };
const MODEL_STATES = { off: 'Выключена', idle: 'В ожидании', busy: 'Работает', cloud: 'Облачная', auth: 'Нужен вход', key: 'Нужен API-ключ' };
const devicesUi = { list: null, open: null };

const deviceName = (d) => (d.self ? d.name + ' · это устройство' : d.name);
/** Выбрана ли именно эта строка (у телефона несколько моделей под одним провайдером). */
const isCurrent = (m) => m.pid === $('model-select').value && m.selected !== false;

async function pickModel(d, m) {
  if (d.self && m.variant && !m.selected) {
    window.MyDiaAndroid.chooseModel(m.variant);
    toast('Загружаю ' + m.name);
  }
  // Нода появилась только что: сначала нужно узнать о её моделях.
  if (![...$('model-select').options].some((o) => o.value === m.pid)) { await loadStatus(); fillModels(); }
  selectModel(m.pid);
}

const remotePower = (d, service, name, on) => ({ id: d.node + '-' + service, name: name + ' · ' + d.name, on,
  set: (start) => api('/api/devices/power', { json: { node: d.node, service, start } }) });

function modelRow(d, m, local, redraw, refresh) {
  const cloud = m.cloud || m.state === 'auth' || m.state === 'key', harness = isHarness(m.kind);
  const mine = d.self && !cloud && (!m.variant || m.selected);
  // На другом устройстве модель включается и выключается тем же выключателем — по сети.
  const power = mine ? local.find((x) => x.id === (onPhone() ? 'chat' : m.service))
    : !d.self && !cloud && m.service ? remotePower(d, m.service, m.name, m.state !== 'off') : null;
  const eyes = d.self && m.variant && !m.vision && window.MyDiaAndroid?.addVision;
  const note = [harness ? 'harness' : '', cloud ? 'облако' : 'на устройстве', m.vision ? 'понимает фото' : ''].filter(Boolean).join(' · ');
  const parts = [el('div', { class: 'model-row' + (isCurrent(m) ? ' active' : '') },
    el('button', { type: 'button', class: 'model-pick', id: 'pick-' + (m.pid + (m.variant ? '-' + m.variant : '')).replace(/[^a-zA-Z0-9-]/g, '-'),
      onclick: safe(async () => { await pickModel(d, m); await refresh(); }) },
      el('span', { class: 'place-icon ' + (cloud ? 'cloud' : 'here') }, icon(harness ? 'terminal' : cloud ? 'cloud' : 'cpu')),
      el('span', { class: 'model-text' }, el('span', {}, m.name), el('small', {}, note))),
    el('span', { class: 'model-state ' + m.state }, MODEL_STATES[m.state] || m.state),
    eyes ? iconButton('image', 'Скачать распознавание картинок', async () => {
      if (!(await allowDownload())) return;
      window.MyDiaAndroid.addVision(m.variant);
      toast('Скачиваю распознавание картинок — ход виден в «Настройках»');
    }, { id: 'vision-add-' + m.variant }) : null,
    power ? powerButton(power, refresh) : null)];
  if (isCurrent(m) && m.models?.length) parts.push(choiceRow(m, 'model', 'Модель', m.models, redraw), m.efforts.length ? choiceRow(m, 'effort', 'Рассуждения', ['', ...m.efforts], redraw) : '');
  if (isCurrent(m) && harness) parts.push(harnessControls(d, m, () => $('chat-menu')?.close(), redraw));
  return parts;
}

/** Сначала модели, затем harness — агентные оболочки, которые сами читают файлы и пользуются инструментами. */
function deviceRows(d, local, redraw, refresh) {
  const row = (m) => modelRow(d, m, local, redraw, refresh);
  const shells = d.models.filter((m) => isHarness(m.kind));
  return [...d.models.filter((m) => !isHarness(m.kind)).map(row), shells.length ? el('p', { class: 'hint menu-hint harness-title' }, 'Harness — агентные оболочки') : '', ...shells.map(row)];
}

function deviceBlock(d, local, redraw, refresh) {
  const open = devicesUi.open === d.node;
  const working = d.models.filter((m) => m.state === 'busy').length, ready = d.models.filter((m) => m.state === 'idle').length;
  const summary = !d.online ? 'не в сети' : [d.models.length + ' ' + (d.models.length === 1 ? 'модель' : d.models.length > 1 && d.models.length < 5 ? 'модели' : 'моделей'),
    working ? 'работает: ' + working : '', ready ? 'в ожидании: ' + ready : ''].filter(Boolean).join(' · ');
  return el('div', { class: 'device' + (open ? ' open' : '') + (d.online ? '' : ' offline') },
    el('button', { type: 'button', class: 'device-head', id: 'device-' + (d.node || 'self'), 'aria-expanded': String(open),
      onclick: () => { devicesUi.open = open ? null : d.node; redraw(); } },
      el('span', { class: 'place-icon ' + (d.self ? 'here' : 'peer') }, icon(DEVICE_ICONS[d.kind] || 'laptop')),
      el('span', { class: 'model-text' }, el('span', {}, deviceName(d)), el('small', {}, summary)), icon(open ? 'up' : 'down')),
    open ? el('div', { class: 'device-models' }, d.models.length ? deviceRows(d, local, redraw, refresh)
      : el('p', { class: 'hint menu-hint' }, d.online ? 'Здесь нет установленных моделей' : 'Устройство не отвечает')) : null);
}

/** Список устройств внутри меню настроек чата; пока меню открыто, состояния обновляются. */
function modelPanel(rows, menu) {
  let local = [], seen = '';
  const draw = () => {
    const devices = devicesUi.list;
    if (!devices) return rows.replaceChildren(el('p', { class: 'hint menu-hint' }, 'Опрашиваю устройства…'));
    if (devicesUi.open === null && !devicesUi.touched) devicesUi.open = devices.find((d) => d.models.some(isCurrent))?.node ?? '';
    devicesUi.touched = true;
    rows.replaceChildren(...devices.map((d) => deviceBlock(d, local, draw, refresh)),
      el('p', { class: 'hint menu-hint state-legend' }, 'Выключена — не в памяти · В ожидании — в памяти · Работает — отвечает сейчас'),
      ...(local.some((m) => m.on) ? [textButton('power', 'Выключить все локальные модели', async () => { await powerOff(local); await refresh(); }, { id: 'models-off', class: 'btn menu-item' })] : []));
    menu.place();
  };
  const refresh = async () => {
    [devicesUi.list, local] = await Promise.all([api('/api/devices'), localModels()]);
    seen = JSON.stringify([devicesUi.list, local.map((m) => m.on)]);
    if (rows.isConnected) draw();
  };
  const tick = async () => {
    if (!rows.isConnected) return;
    const [list, now] = await Promise.all([api('/api/devices'), localModels()]);
    const next = JSON.stringify([list, now.map((m) => m.on)]);
    if (next !== seen && rows.isConnected) { devicesUi.list = list; local = now; seen = next; draw(); }
    setTimeout(safe(tick), 3000);
  };
  devicesUi.touched = false;
  devicesUi.open = null;
  draw();
  safe(async () => { await refresh(); setTimeout(safe(tick), 3000); })();
}
