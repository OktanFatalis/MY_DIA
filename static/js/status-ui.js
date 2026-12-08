// Плашки настроек: состояние синхронизации и модель распознавания речи.
const ago = (seconds) => (seconds < 60 ? 'только что' : seconds < 3600 ? Math.floor(seconds / 60) + ' мин назад'
  : seconds < 86400 ? Math.floor(seconds / 3600) + ' ч назад' : Math.floor(seconds / 86400) + ' дн назад');

/** Крупная строка состояния: значок, заголовок и пояснение. */
const statusLine = (kind, name, title, note) => el('div', { class: 'status-line ' + kind },
  el('span', { class: 'status-badge' }, icon(name)), el('span', { class: 'status-text' }, el('strong', {}, title), note ? el('small', {}, note) : null));

const bar = (value) => el('progress', value === null ? { class: 'flow' } : { max: 1, value });

/** Перерисовывает плашку, пока она на экране. step возвращает паузу до следующего раза. */
function live(body, step) {
  const loop = async () => {
    if (state.view !== 'settings' || !body.isConnected) return;
    let wait = 5000;
    try { wait = await step(); } catch (e) { console.warn(e); }
    setTimeout(loop, wait);
  };
  setTimeout(loop, 600);
}

function syncStateBody(s, known, recheck) {
  const p = s.progress, parts = [];
  const incoming = p.incoming && s.now - p.incoming < 6;
  const last = s.last_at ? 'Последняя синхронизация: ' + ago(s.now - s.last_at) : '';
  if (p.running) {
    parts.push(statusLine('busy', 'sync', 'Идёт синхронизация', p.total ? p.done + ' из ' + p.total + ' файлов' : 'Сравниваю ноды…'),
      bar(p.total ? p.done / p.total : null), p.current ? el('div', { class: 'hint status-file' }, p.current) : null);
  } else if (!s.peer) {
    if (incoming) parts.push(statusLine('busy', 'sync', 'Идёт обмен с другой нодой'), bar(null));
    else if (p.incoming) parts.push(statusLine('ok', 'check', 'Другая нода подключена', 'Обращалась ' + ago(s.now - p.incoming)));
    else parts.push(statusLine('idle', 'link', s.sharing ? 'Жду подключения другой ноды' : 'Другая нода не подключена'));
  } else if (known.online === false) {
    parts.push(statusLine('warn', 'warning', 'Нет связи с другой нодой', known.problem || last));
  } else if (known.pending === undefined) {
    parts.push(statusLine('busy', 'sync', 'Проверяю состояние…', last), bar(null));
  } else if (known.pending) {
    parts.push(statusLine('warn', 'sync', 'Ждут синхронизации: ' + known.pending, last), bar(0),
      textButton('sync', 'Синхронизировать сейчас', async () => { await runSync(); await recheck(); }, { class: 'btn-primary', id: 'sync-state-run' }));
  } else {
    parts.push(statusLine('ok', 'check', 'Всё синхронизировано', last), bar(1));
  }
  if (!p.running && p.error) parts.push(el('div', { class: 'warn' }, p.error));
  return parts.filter(Boolean);
}

const SYNC_EVERY = [[0, 'В реальном времени'], [1, 'Каждую минуту'], [5, 'Каждые 5 минут'], [15, 'Каждые 15 минут'], [30, 'Каждые 30 минут'], [60, 'Каждый час'], [360, 'Каждые 6 часов'], [1440, 'Раз в сутки']];
const NETWORKS = { wifi: 'Wi-Fi', mobile: 'мобильная сеть', none: 'нет связи', unknown: 'не определяется (считается Wi-Fi)' };

/** Режим синхронизации и по какой сети её можно вести. */
function syncPlanBody(info, redraw) {
  const { plan, network, allowed, mobile_max_mb: limit } = info;
  const save = async (patch) => redraw(await api('/api/sync/auto', { json: { ...plan, ...patch } }));
  const choice = (id, options, value, key) => el('div', { class: 'segmented choice', id }, options.map(([v, label, name]) =>
    el('button', { type: 'button', class: v === value ? 'active' : '', id: id + '-' + v, 'aria-pressed': String(v === value), onclick: safe(() => save({ [key]: v })) }, icon(name), el('span', {}, label))));
  const every = el('select', { class: 'input grow', id: 'sync-every' }, (SYNC_EVERY.some(([v]) => v === plan.every_mins) ? SYNC_EVERY : [...SYNC_EVERY, [plan.every_mins, 'Каждые ' + plan.every_mins + ' мин']]).map(([v, label]) => el('option', { value: v }, label)));
  every.value = plan.every_mins;
  every.addEventListener('change', safe(() => save({ every_mins: Number(every.value) })));
  return [
    choice('sync-mode', [[false, 'Вручную', 'pointer'], [true, 'Автоматически', 'sync']], plan.auto, 'auto'),
    plan.auto ? el('div', { class: 'row' }, el('span', { class: 'field-label' }, 'Как часто'), every) : null,
    choice('sync-net', [[true, 'Только Wi-Fi', 'wifi'], [false, 'Wi-Fi и мобильная', 'globe']], plan.wifi_only, 'wifi_only'),
    el('div', { class: 'net-line ' + (allowed ? 'ok' : 'warn'), id: 'sync-network' }, icon(network === 'mobile' ? 'globe' : 'wifi'),
      el('span', {}, 'Сейчас: ' + NETWORKS[network] + (allowed ? '' : ' — синхронизация на паузе'))),
    plan.wifi_only ? null : el('p', { class: 'hint', id: 'sync-mobile-hint' }, 'По мобильной сети файлы больше ' + limit + ' МБ (аудио, видео, фото) ждут Wi-Fi. Остальное синхронизируется с любой доступной нодой: напрямую, через VPN, интернет или через другие ноды.'),
  ].filter(Boolean);
}

async function syncStateCard() {
  const body = el('div', { id: 'sync-state-body' });
  const planBox = el('div', { id: 'sync-plan' });
  let planSeen = '', allowed = true;
  const drawPlan = (info) => {
    allowed = info.allowed;
    const key = JSON.stringify(info);
    if (key !== planSeen) { planSeen = key; planBox.replaceChildren(...syncPlanBody(info, drawPlan)); }
  };
  drawPlan(await api('/api/sync/auto'));
  const known = {};
  let ticks = 0, synced = null, seen = '';
  const step = async (check) => {
    const s = await api('/api/sync/status' + (check ? '?check=true' : ''));
    if (s.online !== null) Object.assign(known, { online: s.online, pending: s.pending ?? undefined, problem: s.problem });
    // Перерисовываем только при изменениях, иначе кнопка мигает под пальцем.
    const next = JSON.stringify([s.progress, known, s.peer, s.sharing, s.last_at && ago(s.now - s.last_at), s.now - s.progress.incoming < 6]);
    if (next !== seen) { seen = next; body.replaceChildren(...syncStateBody(s, known, () => step(true))); }
    return s;
  };
  synced = (await step(false)).last_at;
  live(body, async () => {
    drawPlan(await api('/api/sync/auto'));
    const s = await step(ticks++ % 20 === 0 && allowed);
    // Прошла синхронизация (даже мгновенная) — сразу сравниваем ноды заново.
    if (s.last_at !== synced) { synced = s.last_at; ticks = 0; }
    return s.progress.running ? 500 : 1500;
  });
  return section('sync-state-card', 'sync', 'Состояние синхронизации', body, planBox);
}

const speechAction = (action) => api('/api/speech', { json: { action } });

function speechBody(s, redraw) {
  const usual = 'обычно ~' + Math.max(1, Math.round(s.expected)) + ' с';
  const button = (name, label, action, cls = 'btn') => textButton(name, label, async () => redraw(await speechAction(action)), { class: cls, id: 'speech-' + action });
  const load = s.controllable && s.mode !== 'command' ? button('play', 'Загрузить модель', 'load', 'btn-primary') : null;
  const off = s.controllable ? button('power', 'Выключить', 'unload') : null;
  if (s.state === 'loading') return [statusLine('busy', 'sync', 'Загружается… ' + Math.floor(s.seconds) + ' с', usual), bar(Math.min(0.95, s.seconds / s.expected))];
  if (s.state === 'ready') return [statusLine('ok', 'check', 'Модель загружена', [s.model, 'загрузка занимает ' + usual].filter(Boolean).join(' · ')), bar(1), el('div', { class: 'row' }, off)];
  if (s.state === 'error') return [statusLine('warn', 'warning', 'Не удалось загрузить', s.error), el('div', { class: 'row' }, load)];
  if (s.mode === 'command') return [statusLine('idle', 'mic', s.disabled ? 'Выключено' : 'Запускается на каждую запись', 'Между записями ничего не работает'),
    el('div', { class: 'row' }, s.disabled ? button('play', 'Включить', 'load', 'btn-primary') : off)];
  const idle = s.mode === 'daemon' && !s.disabled;
  return [statusLine('idle', 'power', idle ? 'Не загружена' : 'Выключена', idle ? 'Загрузится при первой записи, ' + usual : 'Не нагружает устройство · ' + usual),
    bar(0), el('div', { class: 'row' }, load, idle ? off : null)];
}

async function speechCard() {
  let s = await api('/api/speech');
  if (s.mode === 'none') return null;
  const body = el('div', { id: 'speech-body' });
  let seen = '';
  const draw = (next) => {
    s = next;
    const key = JSON.stringify([s.state, s.disabled, s.error, Math.floor(s.seconds || 0), s.expected]);
    if (key !== seen) { seen = key; body.replaceChildren(...speechBody(s, draw)); }
  };
  draw(s);
  live(body, async () => { draw(await api('/api/speech')); return s.state === 'loading' ? 500 : 3000; });
  return section('speech-card', 'mic', 'Распознавание речи', body);
}

/** Кто считает векторы базы: эта нода или другая (например, ноутбук для телефона). */
function engineSwitch(base, paired) {
  if (!paired && base.engine !== 'peer') return null;
  const names = onPhone() ? [['local', 'phone', 'Телефон'], ['peer', 'laptop', 'Ноутбук']] : [['local', 'laptop', 'Здесь'], ['peer', 'phone', 'Другая нода']];
  return el('span', { class: 'segmented engine-switch', id: 'engine-' + base.id.replace('/', '-') }, names.map(([engine, name, label]) =>
    el('button', { type: 'button', class: 'engine-' + engine + (base.engine === engine ? ' active' : ''), title: 'Эмбеддинги: ' + label, 'aria-pressed': String(base.engine === engine),
      onclick: safe(async () => {
        if (base.engine === engine) return;
        await api('/api/bases/engine', { json: { id: base.id, engine } });
        toast('Векторы базы считает: ' + label + '. Идёт пересчёт');
        await showSettings();
      }) }, icon(name), el('span', {}, label))));
}
