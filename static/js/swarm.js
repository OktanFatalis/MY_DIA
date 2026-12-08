// Хранилище и рой нод: создать хранилище, подключиться к ноде, карта нод и путей до них.
const swarmAct = (body) => api('/api/swarm', { json: body });
const KIND_NAMES = { lan: 'локальная сеть', vpn: 'VPN', internet: 'интернет', manual: 'интернет', tunnel: 'обратный канал' };

/** Как нода достаёт другую: напрямую, через другие ноды или по обратному каналу. */
function routeText(n) {
  const r = n.route;
  if (!r) return n.error ? 'нет связи: ' + n.error : 'нет связи';
  if (r.hop === 'direct') return 'напрямую · ' + (KIND_NAMES[r.kind] || r.kind) + ' · ' + r.cost + ' мс';
  if (r.hop === 'tunnel' && !r.via.length) return 'по обратному каналу (нода за NAT)';
  return 'через ' + r.via.join(' → ') + ' · ~' + r.cost + ' мс';
}

/** Подключение по ссылке или QR (ссылка несёт ключ хранилища). Вызывается и из Android-приложения. */
async function connectPeer(link) {
  const out = $('sync-report');
  if (out) out.textContent = 'Подключаюсь…';
  try {
    const res = await swarmAct({ action: 'join', link: link.trim() });
    toast('Подключено: ' + res.joined);
    localStorage.setItem('mydia-swarm', 'set');
    if (state.view === 'settings') await showSettings();
  } catch (e) {
    if (out) out.textContent = e.message;
    throw e;
  }
}

/** Новое хранилище: пароль (предложенный или свой) — это и ключ для подключения других устройств. */
async function createStorage() {
  const info = await api('/api/swarm');
  const password = el('input', { class: 'input grow', id: 'swarm-new-password', value: info.suggest || '', autocomplete: 'off', spellcheck: false });
  const name = textInput('swarm-new-name', info.name || '', 'Название устройства');
  const done = await formDialog({ id: 'swarm-create', icon: 'plus', title: 'Новое хранилище', ok: 'Создать', focus: password,
    body: [field('Пароль хранилища', el('div', { class: 'row' }, password, iconButton('copy', 'Копировать', async () => { await navigator.clipboard.writeText(password.value); toast('Скопировано'); }))),
      field('Это устройство', name),
      el('p', { class: 'hint' }, 'Запишите пароль: им подключаются другие устройства (телефон, ноутбук, сервер). Восстановить его нельзя. Можно оставить предложенный или ввести свой — не короче 10 знаков.')],
    submit: () => swarmAct({ action: 'create', password: password.value, name: name.value }) });
  if (!done) return false;
  localStorage.setItem('mydia-swarm', 'set');
  toast('Хранилище создано');
  return true;
}

/** Подключение к чужой ноде: пароль хранилища и, если нода не в этой сети, её адрес. */
async function joinStorage() {
  const info = await api('/api/swarm');
  const password = passwordInput('swarm-join-password', 'Пароль хранилища');
  const address = textInput('swarm-join-address', '', 'Пусто — искать в локальной сети');
  const name = textInput('swarm-join-name', info.name || '', 'Название устройства');
  const scan = textButton('scan', 'Сканировать QR', async () => { $('swarm-join')?.close(); await scanQr(); }, { id: 'swarm-join-scan' });
  const done = await formDialog({ id: 'swarm-join', icon: 'link', title: 'Подключиться к ноде', ok: 'Подключиться', focus: password,
    body: [field('Пароль', password), field('Адрес ноды', address), field('Это устройство', name),
      el('p', { class: 'hint' }, 'Адрес — IP или имя другой ноды: в локальной сети, в VPN (WireGuard, Tailscale) или в интернете, например 10.99.99.1 или my.server.org:8095. Дальше ноды сами найдут кратчайшие пути друг к другу.'),
      el('div', { class: 'row' }, scan)],
    submit: async () => {
      if (!address.value.trim()) toast('Ищу ноды в локальной сети…');
      return swarmAct({ action: 'join', password: password.value, address: address.value, name: name.value });
    } });
  if (!done) return false;
  localStorage.setItem('mydia-swarm', 'set');
  toast('Подключено: ' + done.joined + '. Идёт синхронизация');
  return true;
}

/** Две плитки выбора. */
function storageTiles(after) {
  const tile = (id, mark, title, text, fn) => el('button', { type: 'button', id, class: 'mode-tile', onclick: safe(async () => { if (await fn()) await after(); }) },
    el('span', { class: 'mode-mark' }, icon(mark)), el('strong', {}, title), el('span', { class: 'mode-text' }, text));
  return el('div', { class: 'mode-tiles', id: 'storage-tiles' },
    tile('storage-new', 'plus', 'Новое хранилище', 'Первое устройство. Придумайте пароль — им будут подключаться остальные устройства.', createStorage),
    tile('storage-join', 'link', 'Подключиться к ноде', 'Хранилище уже есть на другом устройстве или сервере. Нужен его пароль.', joinStorage));
}

/** При первом запуске: создать хранилище или подключиться к существующему. Закрытие окна — «позже». */
async function firstSwarm() {
  if (localStorage.getItem('mydia-swarm')) return;
  if ((await api('/api/swarm')).active) return localStorage.setItem('mydia-swarm', 'set');
  await new Promise((resolve) => {
    const view = sheet('first-swarm', 'sync', 'Хранилище', el('div', { class: 'modal-form' },
      el('p', { class: 'hint' }, 'Все ваши устройства с одним паролем хранилища образуют рой: синхронизируются между собой и связываются через друг друга, если напрямую не видят друг друга.'),
      storageTiles(async () => view.close())), resolve);
  });
  localStorage.setItem('mydia-swarm', localStorage.getItem('mydia-swarm') || 'later');
}

function nodeRow(n) {
  const online = !!n.route;
  return el('div', { class: 'node-row' + (online ? ' online' : ''), id: 'node-' + n.id },
    el('span', { class: 'node-dot' }),
    el('span', { class: 'grow node-text' }, el('strong', {}, n.name || n.id), el('small', { class: 'hint' }, routeText(n))),
    iconButton('pin', n.primary ? 'Основная нода для моделей и баз' : 'Сделать основной', async () => {
      await swarmAct({ action: 'primary', node: n.primary ? '' : n.id });
      await showSettings();
    }, { class: 'node-primary' + (n.primary ? ' active' : ''), 'aria-pressed': String(n.primary) }));
}

function qrBlock(s) {
  const box = el('div', { id: 'pair-share', hidden: true },
    el('img', { class: 'qr', id: 'pair-qr', alt: 'QR для подключения' }),
    el('div', { class: 'link-text', id: 'pair-text' }, s.link || ''),
    el('div', { class: 'row' }, textButton('copy', 'Копировать ссылку', async () => { await navigator.clipboard.writeText(s.link); toast('Скопировано'); }, { id: 'pair-copy' })),
    el('p', { class: 'warn' }, 'QR и ссылка заменяют пароль хранилища: показывайте их только своим устройствам.'));
  const toggle = textButton('qr', 'QR для подключения', () => {
    box.hidden = !box.hidden;
    if (!box.hidden) $('pair-qr').src = '/api/pair/qr?t=' + Date.now();
  }, { id: 'pair-show' });
  return [toggle, box];
}

async function swarmCard() {
  const s = await api('/api/swarm');
  if (!s.active) {
    return section('sync-card', 'sync', 'Хранилище и рой',
      el('p', { class: 'hint' }, 'Это устройство пока ни с чем не связано. Создайте хранилище или подключитесь к ноде, где оно уже есть.'),
      storageTiles(showSettings), el('p', { class: 'hint', id: 'sync-report' }));
  }
  const [qrButton, qrBox] = qrBlock(s);
  const own = s.addrs.map((a) => (KIND_NAMES[a.kind] || a.kind) + ': ' + a.url.replace('https://', '')).join(' · ');
  return section('sync-card', 'sync', 'Хранилище и рой',
    el('div', { class: 'row' }, el('span', { class: 'grow' }, 'Это устройство: ', el('strong', { id: 'swarm-name' }, s.name)),
      iconButton('edit', 'Переименовать', async () => {
        const name = await askText({ title: 'Название устройства', value: s.name });
        if (name) { await swarmAct({ action: 'rename', name }); await showSettings(); }
      }, { id: 'swarm-rename' })),
    el('div', { id: 'swarm-nodes' }, s.nodes.length ? s.nodes.map(nodeRow)
      : el('p', { class: 'hint' }, 'Других нод пока нет. На другом устройстве выберите «Подключиться к ноде» и введите пароль хранилища — или отсканируйте QR.')),
    s.tunnels.length ? el('p', { class: 'hint' }, 'Через эту ноду достижимы: ' + s.tunnels.join(', ')) : null,
    el('div', { class: 'row' },
      textButton('sync', 'Синхронизировать', () => runSync(), { id: 'sync-button', class: 'btn-primary' }),
      textButton('rotate', 'Перемерить пути', async () => { toast('Проверяю пути до нод…'); await swarmAct({ action: 'refresh' }); await showSettings(); }, { id: 'swarm-refresh' }),
      qrButton),
    qrBox,
    el('p', { class: 'hint', id: 'swarm-addrs' }, own ? 'Адреса этой ноды — ' + own : 'Нет сети'),
    el('p', { class: 'hint', id: 'sync-report' }),
    el('div', { class: 'row' }, textButton('trash', 'Выйти из роя', async () => {
      if (!(await askConfirm({ title: 'Выйти из роя?', text: 'Заметки на этом устройстве останутся, но синхронизация с другими нодами прекратится. Вернуться можно по паролю хранилища.', ok: 'Выйти', danger: true }))) return;
      await swarmAct({ action: 'leave' });
      localStorage.removeItem('mydia-swarm');
      await showSettings();
    }, { id: 'swarm-leave', class: 'btn danger' })));
}
