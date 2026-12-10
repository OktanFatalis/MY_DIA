// Harness: терминальный вид (на самом компьютере — по WebSocket, с телефона — через ноду) и выбор доступа в чате.
const terminalUi = { stop: null, term: null, watch: null, password: '' };
const isHarness = (kind) => kind === 'claude-code' || kind === 'qwen-code';
const terminalHere = () => !onPhone() && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
/** Harness другого устройства: «peer:claude-code@нода». */
const remoteHarness = (id) => /^peer:(claude-code|qwen-code)@(.+)$/.exec(id || '');
/**
 * "computer" — файлы и программы компьютера в обычном чате. У Claude Code так по умолчанию (опасное отсекает
 * его авто-режим), у Qwen Code — только заметки, пока не включат.
 */
function accessChoice(id) {
  const saved = localStorage.getItem('mydia-access-' + id);
  return saved === null ? (/(^|:)claude-code(@|$)/.test(id) ? 'computer' : '') : saved;
}

/** Пароль того компьютера: проверяется сразу и помнится, пока открыто приложение. */
async function remotePassword(node, name) {
  if (terminalUi.password) return terminalUi.password;
  const input = el('input', { class: 'input', id: 'terminal-password', type: 'password', autocomplete: 'current-password' });
  await formDialog({ id: 'terminal-login', icon: 'laptop', title: 'Доступ к «' + name + '»', ok: 'Открыть',
    body: [field('Пароль пространства', input), el('p', { class: 'hint' }, 'Это доступ к файлам и программам компьютера, поэтому пароль спрашивается и на уже открытом телефоне.')],
    submit: async () => { await api('/api/devices/terminal', { json: { node, action: 'check', password: input.value } }); terminalUi.password = input.value; return true; } });
  return terminalUi.password;
}

/** Что добавить к сообщению: доступ и, для другого устройства, пароль. */
async function accessFields(p) {
  if (!p) return {};
  const far = remoteHarness(p.id);
  if (far) {
    if (accessChoice(p.id) !== 'computer') return {};
    const password = await remotePassword(far[2], p.name.split(' · ').pop());
    return password ? { access: 'computer', password } : {};
  }
  return isHarness(p.kind) && terminalHere() && accessChoice(p.id) === 'computer' ? { access: 'computer' } : {};
}

function closeTerminal() {
  terminalUi.watch?.disconnect();
  terminalUi.stop?.();
  terminalUi.term?.dispose();
  Object.assign(terminalUi, { stop: null, term: null, watch: null });
  $('terminal-view')?.remove();
}

/** Клавиши, которых нет на клавиатуре телефона: без них в harness не выбрать пункт и не остановить ответ. */
const PHONE_KEYS = [['Esc', '\x1b'], ['Tab', '\t'], ['⇧Tab', '\x1b[Z'], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C'], ['Enter', '\r'], ['Ctrl+C', '\x03']];

/**
 * Листание на несколько строк (вверх — отрицательные). Harness рисует на весь экран и слушает колёсико мыши:
 * отдаём его самому xterm; без мыши листаем историю терминала или шлём PgUp/PgDn.
 */
function scrollTerminal(term, lines, at, link) {
  if (!lines) return;
  if (term.modes.mouseTrackingMode !== 'none') {
    const screen = term.element.querySelector('.xterm-screen'), box = screen.getBoundingClientRect();
    const point = at || { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
    for (let i = 0; i < Math.abs(lines); i++) screen.dispatchEvent(new WheelEvent('wheel', { deltaY: Math.sign(lines), deltaMode: 1, clientX: point.clientX, clientY: point.clientY, bubbles: true, cancelable: true }));
  } else if (term.buffer.active.type === 'alternate') link?.input(lines < 0 ? '\x1b[5~' : '\x1b[6~');
  else term.scrollLines(lines);
}

/** Палец по экрану листает: у xterm своего листания касанием для полноэкранных программ нет. */
function swipeScroll(term, screen, link) {
  let last = null, rest = 0;
  screen.addEventListener('touchstart', (e) => { last = e.touches.length === 1 ? e.touches[0].clientY : null; rest = 0; }, { passive: true });
  screen.addEventListener('touchmove', (e) => {
    if (last === null || e.touches.length !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    const touch = e.touches[0], row = Math.max(8, screen.clientHeight / term.rows);
    rest += last - touch.clientY;
    last = touch.clientY;
    const lines = Math.trunc(rest / row);
    rest -= lines * row;
    scrollTerminal(term, lines, touch, link());
  }, { passive: false, capture: true });
}

/** Связь с терминалом на этом компьютере. */
function localLink(p, term, note, code) {
  const socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/terminal?' + query({ provider: p.id, model: modelChoice(p).model, cols: term.cols, rows: term.rows, code: code ? 1 : 0 }));
  socket.binaryType = 'arraybuffer';
  const send = (message) => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)); };
  let closed = false;
  socket.onopen = () => { note.textContent = ''; send({ resize: [term.cols, term.rows] }); term.focus(); };
  socket.onmessage = (e) => term.write(new Uint8Array(e.data));
  socket.onclose = () => { if (!closed) note.textContent = 'сеанс завершён'; };
  return { input: (data) => send({ i: data }), resize: (cols, rows) => send({ resize: [cols, rows] }), stop: () => { closed = true; socket.close(); } };
}

/** Связь с терминалом другого устройства: ввод по очереди, вывод — долгими запросами. */
async function remoteLink(p, device, term, note, code) {
  const call = (body) => api('/api/devices/terminal', { json: { node: device.node, ...body } });
  const open = (password) => call({ action: 'open', provider: p.id, model: modelChoice(p).model, cols: term.cols, rows: term.rows, password, code });
  const password = await remotePassword(device.node, device.name);
  if (!password) return null;
  let id;
  try { id = (await open(password)).id; } catch (e) { terminalUi.password = ''; note.textContent = e.message; return null; }
  let alive = true, queue = Promise.resolve(), typed = '';
  const send = (body) => { queue = queue.then(() => call({ id, ...body })).catch((e) => { note.textContent = e.message; }); };
  // Пока идёт запрос, нажатия и листание копятся и уходят одной посылкой — иначе экран отстаёт от пальца.
  const type = (i) => {
    const waiting = typed !== '';
    typed += i;
    if (!waiting) queue = queue.then(() => { const all = typed; typed = ''; return call({ id, action: 'input', i: all }); }).catch((e) => { note.textContent = e.message; });
  };
  (async () => {
    note.textContent = '';
    let failures = 0;
    while (alive) {
      try {
        const got = await call({ action: 'read', id });
        failures = 0;
        if (!alive) break;
        if (got.data) term.write(Uint8Array.from(atob(got.data), (c) => c.charCodeAt(0)));
        if (got.closed) { note.textContent = 'сеанс завершён'; break; }
      } catch (e) {
        // Связь моргнула (телефон спал) — сеанс на компьютере жив, пробуем снова.
        note.textContent = e.message;
        if (++failures > 20) break;
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  })();
  return { input: type, resize: (cols, rows) => send({ action: 'input', cols, rows }), stop: () => { alive = false; send({ action: 'close' }); } };
}

/** device — другое устройство; без него терминал этого компьютера. code — Claude Code в экспериментальном Code Mode. */
async function openTerminal(p, device, code = false) {
  closeTerminal();
  showView('chat');
  const screen = el('div', { id: 'terminal-screen' });
  const note = el('span', { class: 'hint', id: 'terminal-note' }, 'подключаюсь…');
  let link = null;
  const key = (label, id, run) => el('button', { type: 'button', class: 'terminal-key', id, onpointerdown: (e) => e.preventDefault(), onclick: run }, label);
  const page = (way) => () => terminalUi.term && scrollTerminal(terminalUi.term, way * Math.ceil(terminalUi.term.rows / 2), null, link);
  const keys = matchMedia('(pointer: coarse)').matches ? el('div', { id: 'terminal-keys' }, key('Стр ↑', 'terminal-page-up', page(-1)), key('Стр ↓', 'terminal-page-down', page(1)),
    PHONE_KEYS.map(([label, code]) => key(label, null, () => link?.input(code)))) : null;
  // На телефоне и в узком окне — на весь экран: там чат может быть скрыт за списком.
  const full = onPhone() || matchMedia('(max-width: 700px)').matches;
  const view = el('div', { id: 'terminal-view', class: full ? 'full' : '' },
    el('div', { class: 'terminal-head' }, icon('terminal'), el('strong', {}, p.name), el('span', { class: 'harness-badge' }, device ? device.name : 'harness'), code ? el('span', { class: 'harness-badge', id: 'terminal-code-badge' }, 'Code Mode') : null, note, el('span', { class: 'spacer' }),
      iconButton('sync', 'Заново', () => openTerminal(p, device, code), { id: 'terminal-restart' }),
      textButton('chat', 'Чат', closeTerminal, { id: 'terminal-close', class: 'btn-primary' })),
    screen, keys);
  (full ? document.body : $('view-chat')).append(view);
  const term = new Terminal({ fontSize: onPhone() ? 11 : 13, fontFamily: 'ui-monospace, "DejaVu Sans Mono", monospace', cursorBlink: true, scrollback: 5000, theme: { background: '#10131a' } });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(screen);
  fit.fit();
  terminalUi.term = term;
  swipeScroll(term, screen, () => link);
  term.onData((data) => link?.input(data));
  term.onResize(({ cols, rows }) => link?.resize(cols, rows));
  terminalUi.watch = new ResizeObserver(() => { if (screen.clientHeight) fit.fit(); });
  terminalUi.watch.observe(screen);
  link = device ? await remoteLink(p, device, term, note, code) : localLink(p, term, note, code);
  if (!link) { if (note.textContent !== 'подключаюсь…') toast(note.textContent, true); return closeTerminal(); }
  // Пока подключались, окно могли закрыть.
  if (!view.isConnected) return link.stop();
  terminalUi.stop = link.stop;
  term.focus();
}

/** Под выбранной harness-моделью: доступ в обычном чате и переход в терминал. */
function harnessControls(d, m, close, redraw) {
  const choice = (id, name, label, on, run) => el('button', { type: 'button', id, class: on ? 'active' : '', 'aria-pressed': String(on), onclick: safe(run) }, icon(name), el('span', {}, label));
  const hint = (text) => el('p', { class: 'hint menu-hint' }, text);
  if (!d.self && d.kind !== 'laptop') return hint('Доступ к файлам и терминал по сети есть только у ноутбука.');
  if (d.self && !terminalHere()) return hint('Терминал и доступ к файлам открываются на самом компьютере.');
  const key = m.pid || m.id, computer = accessChoice(key) === 'computer';
  const access = (value) => () => { localStorage.setItem('mydia-access-' + key, value); redraw(); };
  return el('div', {},
    el('div', { class: 'segmented harness-view', id: 'harness-access' },
      choice('access-notes', 'file', d.self ? 'Только заметки' : 'Только разговор', !computer, access('')),
      choice('access-computer', 'laptop', 'Компьютер', computer, access('computer'))),
    hint(!computer ? 'Программы не запускаются, файлы компьютера не видны.'
      : (m.kind === 'claude-code' ? 'Читает и меняет файлы и запускает программы в рабочей папке. Опасное отсекает авто-режим Claude Code.'
        : 'Читает и меняет файлы в рабочей папке. Программы Qwen Code запускает только в терминале.') + (d.self ? '' : ' Спросит пароль пространства.')),
    el('div', { class: 'segmented harness-view', id: 'harness-view' },
      choice('harness-terminal', 'terminal', d.self ? 'Открыть терминал' : 'Терминал на «' + d.name + '»', false, () => { close(); return openTerminal(m, d.self ? undefined : d); }),
      m.kind === 'claude-code' ? choice('harness-code-mode', 'play', 'Code Mode', false, () => { close(); return openTerminal(m, d.self ? undefined : d, true); }) : null),
    m.kind === 'claude-code' ? hint('Code Mode — экспериментальный режим Claude Code: модель пишет скрипты, которые сами вызывают инструменты. Открывается в терминале.') : null);
}
