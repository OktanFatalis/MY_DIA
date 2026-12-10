// Общее: запросы к ноде, создание элементов, переключение разделов.
const $ = (id) => document.getElementById(id);
const state = { status: null, view: 'chat' };
const BASE_NAMES = { notes: 'Заметки', archive: 'Архив', chats: 'Чаты', bases: 'Базы' };

async function api(path, options = {}) {
  const opts = { ...options, headers: { 'x-mydia': '1', ...options.headers } };
  if (opts.json !== undefined) {
    opts.body = JSON.stringify(opts.json);
    opts.headers['content-type'] = 'application/json';
    opts.method = opts.method || 'POST';
  }
  const res = await fetch(path, opts);
  if (res.status === 401) {
    if (!$('login-dialog').open) { await prepareLogin(); if (!$('login-dialog').open) { $('login-name').value ||= savedLogin(); $('login-dialog').showModal(); } }
    throw new Error('нужен вход');
  }
  // Данные заперли (кнопкой или по простою) — показываем экран пароля.
  if (res.status === 423 && !$('lock-screen') && !window.recordingNow?.()) location.reload();
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const error = new Error(body.error || res.status + ' ' + res.statusText);
    error.status = res.status;
    throw error;
  }
  if (opts.binary) return new Uint8Array(await res.arrayBuffer());
  return res.json();
}

const query = (params) => new URLSearchParams(params).toString();

/** el('div', {class: 'x', onclick: fn}, 'текст', другойЭлемент) */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'class') node.className = value;
    else if (key in node && key !== 'list') node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

let toastTimer;
function toast(text, isError = false) {
  const box = $('toast');
  box.textContent = text;
  box.className = isError ? 'error' : '';
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, isError ? 8000 : 3500);
}

/** Оборачивает обработчик: ошибка показывается пользователю, а не теряется. */
const safe = (fn) => async (...args) => {
  try { return await fn(...args); } catch (e) { console.error(e); toast(e.message, true); }
};

const iconButton = (name, title, fn, props = {}) =>
  el('button', { type: 'button', title, 'aria-label': title, ...props, class: 'icon-button ' + (props.class || ''), onclick: safe(fn) }, icon(name));
const textButton = (name, label, fn, props = {}) =>
  el('button', { type: 'button', ...props, class: props.class || 'btn', onclick: safe(fn) }, icon(name), el('span', {}, label));

const views = {};
function showView(name) {
  if (state.view !== name && views[state.view]?.leave) views[state.view].leave();
  if (state.view !== name) window.closePdfSheet?.();
  state.view = name;
  document.body.dataset.view = name;
  document.body.classList.remove('drawer');
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
  // Холст — режим заметки, а сейф открывается из заметок: в меню подсвечиваются «Заметки».
  const nav = name === 'boards' || name === 'vault' ? 'files' : name;
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === nav));
  // Список слева: чаты — в чате, файлы — во всех остальных разделах.
  $('side-chat').hidden = name !== 'chat';
  $('side-files').hidden = name === 'chat';
  // В приложении на телефоне на экране сейфа запрещаются скриншоты.
  window.MyDiaAndroid?.secure(name === 'vault');
  window.syncHome?.();
  if (views[name]?.show) safe(views[name].show)();
}

async function loadStatus() {
  state.status = await api('/api/status');
  document.title = state.status.title;
  $('workspace-name').textContent = state.status.title + (state.status.space === 'Основное' ? '' : ' · ' + state.status.space);
}

function initTheme() {
  const apply = (theme) => { document.documentElement.dataset.theme = theme; };
  apply(localStorage.getItem('mydia-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  $('theme-button').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('mydia-theme', next);
    apply(next);
  });
}
