// Список чатов: сортировка, выбор нескольких, архив, цветные группы и значок модели.
const GROUPS_FILE = 'chats/groups.json';
const CHAT_ARCHIVE = 'chats/Архив/';
const CHAT_SORTS = [['new', 'Сначала новые'], ['old', 'Сначала старые'], ['name', 'По названию'], ['model', 'По модели'], ['group', 'По группам']];
const chats = { list: [], groups: [], of: {}, mtime: null, sort: localStorage.getItem('mydia-chat-sort') || 'new', archive: false, picking: false, picked: new Set(), filter: '', query: '' };
const STORAGE_MARK = { local: ['lock', 'Только на этом устройстве'], nodes: ['phone', 'Хранится на выбранных устройствах, остальные лишь передают'] };

async function loadGroups() {
  // Пока ни одной группы не создано, файла нет — и спрашивать его незачем.
  if (!files.entries.some((e) => e.path === GROUPS_FILE)) return Object.assign(chats, { groups: [], of: {}, mtime: null });
  try {
    const found = await api('/api/file?' + query({ path: GROUPS_FILE }));
    const data = JSON.parse(found.content);
    Object.assign(chats, { groups: data.groups || [], of: data.of || {}, mtime: found.mtime });
  } catch (e) {
    if (e.status !== 404) console.warn(e);
    Object.assign(chats, { groups: [], of: {}, mtime: null });
  }
}

/** Группы лежат файлом рядом с чатами, поэтому переносятся синхронизацией. */
async function changeGroups(change) {
  await loadTree();
  await loadGroups();
  change(chats);
  const content = JSON.stringify({ groups: chats.groups, of: chats.of }, null, 1);
  await api('/api/file', { method: 'PUT', json: { path: GROUPS_FILE, content, ...(chats.mtime === null ? { create: true } : { mtime: chats.mtime }) } });
  await loadTree();
  await loadGroups();
  renderChats();
}

const groupOf = (path) => chats.groups.find((g) => g.id === chats.of[path]);
const modelIcon = (place) => (place === 'cloud' ? 'cloud' : (place === 'peer') !== onPhone() ? 'phone' : 'laptop');

function modelBadge(info) {
  if (!info?.place) return null;
  return el('span', { class: 'model-badge place-icon ' + (info.place === 'local' ? 'here' : info.place), title: 'Модель: ' + info.model }, icon(modelIcon(info.place)), el('span', {}, info.model.replace(/^↗ */, '').split(' · ').slice(0, 2).join(' · ')));
}

/** Над открытым чатом видно, на какой модели шёл разговор. */
function paintChatBadge() {
  const info = chats.list.find((c) => c.path === chat.path);
  const group = chat.path ? groupOf(chat.path) : null;
  $('chat-badge').replaceChildren(...[modelBadge(info)].filter(Boolean));
  $('chat-badge').hidden = !info?.place;
  document.querySelector('#view-chat .view-header').style.setProperty('--group', group?.color || 'transparent');
}

async function loadChats() {
  const [list] = await Promise.all([api('/api/chats'), loadTree().then(loadGroups)]);
  chats.list = list;
  chats.picked = new Set([...chats.picked].filter((p) => list.some((c) => c.path === p)));
  renderChats();
  return list.filter((c) => !c.archived);
}

function shownChats() {
  const q = chats.query.trim().toLowerCase();
  const list = chats.list.filter((c) => c.archived === chats.archive && (!chats.filter || chats.of[c.path] === chats.filter)
    && (!q || chatName(c.path).toLowerCase().includes(q) || (c.preview || '').toLowerCase().includes(q)));
  const order = (c) => { const i = chats.groups.findIndex((g) => g.id === chats.of[c.path]); return i < 0 ? chats.groups.length : i; };
  const by = { new: (a, b) => b.mtime - a.mtime, old: (a, b) => a.mtime - b.mtime, name: (a, b) => chatName(a.path).localeCompare(chatName(b.path), 'ru'),
    model: (a, b) => a.model.localeCompare(b.model, 'ru') || b.mtime - a.mtime, group: (a, b) => order(a) - order(b) || b.mtime - a.mtime };
  return list.sort(by[chats.sort] || by.new);
}

/** Аватар строки: фото, эмодзи или инициалы (см. avatarNode). */
const chatAvatar = (c) => avatarNode({ title: chatName(c.path), icon: c.icon, photo: c.photo, kind: c.kind, color: groupOf(c.path)?.color }, narrow() ? 54 : 46);

/** Сегодня — время, на этой неделе — день, раньше — дата. */
function shortWhen(ms) {
  const d = new Date(ms), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
  if (now - d < 6 * 864e5) return d.toLocaleDateString('ru', { weekday: 'short' });
  return d.toLocaleDateString('ru', { day: '2-digit', month: '2-digit', ...(d.getFullYear() === now.getFullYear() ? {} : { year: '2-digit' }) });
}

function chatRow(c) {
  const group = groupOf(c.path), picked = chats.picked.has(c.path);
  const mark = STORAGE_MARK[c.storage];
  const row = el('button', { type: 'button', class: 'item chat-item' + (c.path === chat.path ? ' active' : '') + (group ? ' grouped' : '') + (picked ? ' picked' : ''), title: c.path },
    chats.picking ? el('span', { class: 'pick-box' }, picked ? icon('check') : null) : chatAvatar(c),
    el('span', { class: 'chat-text' },
      el('span', { class: 'chat-line' }, el('span', { class: 'chat-name' }, chatName(c.path)), mark ? el('span', { class: 'chat-storage', title: mark[1] }, icon(mark[0])) : null, el('small', { class: 'chat-when' }, shortWhen(c.mtime))),
      el('span', { class: 'chat-line' }, el('small', { class: 'chat-preview' }, c.preview || (c.kind === 'notes' ? 'Пусто — кидайте сюда всё подряд' : 'Нет сообщений')), modelBadge(c))));
  if (group) row.style.setProperty('--group', group.color);
  row.addEventListener('click', safe(() => {
    if (chats.picking) return togglePick(c.path);
    if (state.view !== 'chat') showView('chat');
    return openChat(c.path);
  }));
  // Правая кнопка — меню чата, долгое нажатие пальцем — выбор нескольких.
  onHold(row, () => true, (x, y, e) => {
    if (e.type === 'contextmenu') return chatMenu(pointAnchor(x, y), chats.picking && picked ? [...chats.picked] : [c.path]);
    chats.picking = true;
    chats.picked.add(c.path);
    renderChats();
  });
  return el('li', {}, row);
}

function renderChats() {
  const list = shownChats();
  const rows = [];
  let head = null;
  for (const c of list) {
    const title = chats.sort === 'model' ? c.model || 'Без ответа' : chats.sort === 'group' ? groupOf(c.path)?.name || 'Без группы' : null;
    if (title !== head) { head = title; rows.push(el('li', { class: 'chat-head' }, title)); }
    rows.push(chatRow(c));
  }
  if (!list.length) rows.push(el('li', { class: 'hint chat-empty' }, chats.archive ? 'Архив пуст' : chats.filter ? 'В группе пока нет чатов' : 'Чатов пока нет'));
  $('chat-list').replaceChildren(...rows);
  renderGroupChips();
  renderBulk(list);
  $('chat-archive-button').classList.toggle('active', chats.archive);
  $('chat-select-button').classList.toggle('active', chats.picking);
  $('side-chat').querySelector('.panel-title').textContent = chats.archive ? 'Архив чатов' : 'Чаты';
  paintChatBadge();
}

function togglePick(path) {
  if (!chats.picked.delete(path)) chats.picked.add(path);
  renderChats();
}

function stopPicking() {
  if (!chats.picking) return false;
  chats.picking = false;
  chats.picked.clear();
  renderChats();
  return true;
}

function renderBulk(list) {
  const bar = $('chat-bulk');
  bar.hidden = !chats.picking;
  if (!chats.picking) return;
  const all = list.length > 0 && list.every((c) => chats.picked.has(c.path));
  const box = el('input', { type: 'checkbox', checked: all, id: 'chat-pick-all' });
  box.addEventListener('change', () => { chats.picked = new Set(box.checked ? list.map((c) => c.path) : []); renderChats(); });
  const need = (run) => (e) => { if (!chats.picked.size) throw new Error('Сначала отметьте чаты'); return run(e); };
  const group = iconButton('palette', 'В группу', need(() => groupMenu(group, [...chats.picked])), { id: 'bulk-group' });
  bar.replaceChildren(el('label', { class: 'base-label grow' }, box, el('span', {}, 'Все · ' + chats.picked.size)), group,
    iconButton('box', chats.archive ? 'Вернуть из архива' : 'В архив', need(() => archiveChats([...chats.picked], !chats.archive)), { id: 'bulk-archive' }),
    iconButton('trash', 'Удалить', need(() => deleteChats([...chats.picked])), { id: 'bulk-delete', class: 'danger' }),
    iconButton('close', 'Отменить выбор', stopPicking, { id: 'bulk-close' }));
}

/** Переносит ключи групп вслед за файлами. */
async function moveGroups(pairs) {
  if (!pairs.some(([from]) => chats.of[from])) return;
  await changeGroups((data) => { for (const [from, to] of pairs) { if (data.of[from] && to) data.of[to] = data.of[from]; delete data.of[from]; } });
}

async function archiveChats(paths, on) {
  if (chat.busy) throw new Error('Сначала остановите ответ');
  const done = [];
  try {
    for (const from of paths) {
      if (from.startsWith(CHAT_ARCHIVE) === on) continue;
      const to = on ? CHAT_ARCHIVE + from.slice('chats/'.length) : 'chats/' + from.slice(CHAT_ARCHIVE.length);
      // Чат-папка переезжает целиком: сообщения, настройки, вложения.
      await api('/api/move', { json: isRoom(from) ? { from: roomDir(from), to: roomDir(to) } : { from, to } });
      done.push([from, to]);
      if (chat.path === from) chat.path = to;
    }
  } finally {
    await moveGroups(done);
    stopPicking();
    await loadChats();
  }
  toast(on ? 'Перенесено в архив: ' + done.length : 'Возвращено из архива: ' + done.length);
}

async function deleteChats(paths) {
  if (chat.busy) throw new Error('Сначала остановите ответ');
  const one = paths.length === 1;
  if (!(await askConfirm({ title: one ? 'Удалить чат?' : 'Удалить чатов: ' + paths.length + '?', text: one ? '«' + chatName(paths[0]) + '» окажется в корзине.' : 'Они окажутся в корзине.', ok: 'Удалить', danger: true }))) return;
  const done = [];
  try {
    for (const path of paths) {
      await api('/api/file?' + query({ path: isRoom(path) ? roomDir(path) : path }), { method: 'DELETE' });
      done.push([path, null]);
      if (chat.path === path) newChat();
    }
  } finally {
    await moveGroups(done);
    stopPicking();
    await loadChats();
  }
}

function chatMenu(anchor, paths) {
  const item = (name, label, id, run) => textButton(name, label, () => { $('chat-actions')?.close(); return run(); }, { id, class: 'btn menu-item' });
  $('chat-actions')?.close();
  const one = paths.length === 1;
  const menu = popover('chat-actions', anchor,
    one ? item('chat', 'Открыть', 'chat-open', () => openChat(paths[0])) : null,
    item('task', 'Выбрать несколько', 'chat-pick', () => { chats.picking = true; paths.forEach((p) => chats.picked.add(p)); renderChats(); }),
    item('palette', 'В группу…', 'chat-to-group', () => groupMenu(anchor, paths)),
    item('box', chats.archive ? 'Вернуть из архива' : 'В архив', 'chat-to-archive', () => archiveChats(paths, !chats.archive)),
    item('trash', one ? 'Удалить' : 'Удалить выбранные', 'chat-delete', () => deleteChats(paths)));
  menu?.place();
}

function initChatList() {
  const head = $('side-chat').querySelector('.panel-head');
  head.querySelector('span').className = 'panel-title';
  const sort = iconButton('sort', 'Сортировка', () => {
    const menu = popover('chat-sort-menu', sort, CHAT_SORTS.map(([id, label]) => el('button', { type: 'button', class: 'menu-row', id: 'sort-' + id, onclick: () => {
      chats.sort = id;
      localStorage.setItem('mydia-chat-sort', id);
      $('chat-sort-menu').close();
      renderChats();
    } }, el('span', { class: 'model-text' }, label), id === chats.sort ? icon('check') : null)));
    menu?.place();
  }, { id: 'chat-sort-button' });
  head.querySelector('#new-chat-button').before(sort,
    iconButton('task', 'Выбрать чаты', () => { if (!stopPicking()) { chats.picking = true; renderChats(); } }, { id: 'chat-select-button' }),
    iconButton('box', 'Архив', () => { chats.archive = !chats.archive; chats.picking = false; chats.picked.clear(); renderChats(); }, { id: 'chat-archive-button' }));
  const find = el('input', { class: 'input', id: 'chat-filter', type: 'search', placeholder: 'Поиск по чатам', autocomplete: 'off' });
  find.addEventListener('input', () => { chats.query = find.value; renderChats(); });
  head.after(el('div', { class: 'chat-filter-row' }, find), el('div', { id: 'chat-groups' }), el('div', { id: 'chat-bulk', hidden: true }));
  // Правая кнопка по пустому месту списка — новая группа.
  onHold($('chat-list'), (e) => !e.target.closest('.chat-item'), (x, y) => {
    const menu = popover('chat-actions', pointAnchor(x, y), textButton('plus', 'Новая группа', () => { $('chat-actions').close(); return editGroup(null, []); }, { id: 'chat-new-group', class: 'btn menu-item' }));
    menu?.place();
  });
}
