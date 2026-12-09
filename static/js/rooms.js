// Чаты-папки, как в мессенджере: с ИИ или «заметочные», у каждого свой значок и своё хранение.
const ROOM_KINDS = [['notes', 'Заметки', 'text', 'Без ответа ИИ: кидайте текст, фото, файлы, ссылки — обработаете потом'], ['ai', 'С ИИ', 'spark', 'На каждое сообщение отвечает выбранная модель']];
const ROOM_STORAGE = [['all', 'Везде', 'sync', 'На всех устройствах роя'], ['local', 'Только здесь', 'lock', 'Не покидает это устройство'], ['nodes', 'Выбранные устройства', 'phone', 'Хранят только отмеченные, остальные лишь передают']];
const ROOM_TASKS = [['Конспект', 'Составь краткий конспект этих записей: главное, решения, вопросы.'], ['Задачи', 'Выпиши из записей задачи списком «- [ ]», со сроками, если они упомянуты.'],
  ['В заметку', 'Собери из записей аккуратную заметку с заголовками; сохрани её в заметки и назови путь.'], ['Что на фото', 'Опиши, что на фотографиях и в файлах, и что из этого следует.']];
const AVATAR_COLORS = ['#e17076', '#7bc862', '#e5ca77', '#65aadd', '#a695e7', '#ee7aae', '#6ec9cb', '#faa774'];

const isRoom = (path) => !!path && path.endsWith('/chat.md') && path.startsWith('chats/');
const roomDir = (path) => path.slice(0, -'/chat.md'.length);
const chatInfo = (path) => chats.list.find((c) => c.path === path);
const roomKind = (path) => (isRoom(path) ? chatInfo(path)?.kind || 'ai' : 'ai');

/** Аватар: фото, эмодзи или инициалы на цветном круге — как пустой значок в Telegram. */
function avatarNode({ title = '', icon: emoji = '', photo = '', kind = 'ai', color }, size = 46) {
  const hash = [...title].reduce((h, ch) => (h * 31 + ch.codePointAt(0)) >>> 0, 7);
  const letters = title.replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const node = el('span', { class: 'chat-avatar' + (photo ? ' photo' : '') + (emoji && !photo ? ' emoji' : '') },
    photo ? el('img', { src: rawUrl(photo), alt: '' }) : emoji || letters || icon('chat'), kind === 'ai' ? el('span', { class: 'avatar-mark' }, icon('spark')) : null);
  node.style.setProperty('--avatar', color || AVATAR_COLORS[hash % AVATAR_COLORS.length]);
  node.style.setProperty('--size', size + 'px');
  return node;
}

/** Где хранится чат: строки с кружком и, для «Выбранные», список устройств роя с флажками. */
async function storageControl(room) {
  const info = await api('/api/swarm').catch(() => ({ nodes: [] }));
  const picked = new Set(room.nodes || []);
  const devices = el('div', { class: 'tg-devices', id: 'room-nodes' });
  const paintDevices = (mode) => {
    devices.hidden = mode !== 'nodes';
    devices.replaceChildren(tgRow({ icon: onPhone() ? 'phone' : 'laptop', title: info.name || 'Это устройство', sub: 'это устройство — хранит всегда', right: tgCheck('room-node-self', true, true) }),
      ...(info.nodes || []).map((n) => {
        const box = tgCheck('room-node-' + n.id, picked.has(n.id));
        box.addEventListener('change', () => { if (box.checked) picked.add(n.id); else picked.delete(n.id); });
        return el('label', { class: 'tg-row-label' }, tgRow({ icon: 'globe', title: n.name, sub: n.route ? routeText(n) : 'сейчас нет связи', right: box }));
      }),
      info.nodes?.length ? '' : el('p', { class: 'tg-hint' }, 'Других устройств в рое пока нет'));
  };
  const mode = tgChoice('room-storage', ROOM_STORAGE, room.storage || 'all', paintDevices);
  paintDevices(mode.get());
  return { node: el('div', {}, mode.node, devices), get: () => ({ storage: mode.get(), nodes: [...picked] }) };
}

/** Шапка страницы чата: большой аватар (нажать — сменить значок) и название с подчёркиванием. */
function avatarEditor(room, title) {
  const state = { icon: room.icon || '', photo: room.photo || '', blob: null };
  const holder = el('button', { type: 'button', class: 'tg-avatar-edit', id: 'room-avatar', title: 'Значок чата' });
  const paint = () => holder.replaceChildren(state.blob ? el('span', { class: 'chat-avatar photo', style: '--size:84px' }, el('img', { src: URL.createObjectURL(state.blob), alt: '' }))
    : avatarNode({ title: title.value || room.title || '?', icon: state.icon, photo: state.photo, kind: '' }, 84), el('span', { class: 'tg-avatar-camera' }, icon('camera')));
  holder.addEventListener('click', safe(async () => { const got = await pickIcon(state); if (got) { Object.assign(state, got); paint(); } }));
  title.addEventListener('input', paint);
  paint();
  return { node: el('div', { class: 'tg-hero' }, holder, title), state };
}

/** Загружает фото-значок в папку чата. */
async function saveRoomPhoto(dir, state) {
  if (!state.blob) return state.photo;
  return (await api('/api/upload?' + query({ path: dir + '/files/значок.jpg' }), { method: 'PUT', body: state.blob })).path;
}

async function createRoom(kind = 'notes') {
  const title = tgInput('room-title', '', 'Название чата');
  const hero = avatarEditor({}, title);
  const type = tgChoice('room-kind', ROOM_KINDS, kind);
  const storage = await storageControl({ storage: 'all', nodes: [] });
  const made = await tgPage({ id: 'room-create', title: 'Новый чат', body: [hero.node, tgSection('Вид чата', type.node), tgSection('Где хранить', storage.node, 'Устройства, которые не хранят чат, всё равно могут передавать его по рою — содержимое у них не остаётся.')],
    done: async () => {
      if (!title.value.trim()) throw new Error('Введите название чата');
      const res = await api('/api/rooms', { json: { title: title.value, kind: type.get(), icon: hero.state.icon, ...storage.get() } });
      if (hero.state.blob) await api('/api/rooms', { method: 'PUT', json: { path: res.path, room: { ...res.room, photo: await saveRoomPhoto(roomDir(res.path), hero.state) } } });
      return res;
    } });
  if (!made) return;
  await loadChats();
  await openChat(made.path);
}

/** Изменение чата: значок, название, вид, хранение. */
async function roomSettings() {
  if (!isRoom(chat.path)) return toast('У быстрого чата нет настроек — создайте чат кнопкой «+»', true);
  const { room } = await api('/api/rooms?' + query({ path: chat.path }));
  const title = tgInput('room-title', room.title, 'Название чата');
  const hero = avatarEditor(room, title);
  const type = tgChoice('room-kind', ROOM_KINDS, room.kind);
  const storage = await storageControl(room);
  const saved = await tgPage({ id: 'room-settings', title: 'Изменить чат', body: [hero.node, tgSection('Вид чата', type.node), tgSection('Где хранить', storage.node, 'Папка: ' + roomDir(chat.path) + ' · сообщений: ' + (chatInfo(chat.path)?.count ?? 0))],
    done: async () => {
      if (!title.value.trim()) throw new Error('Введите название чата');
      const photo = await saveRoomPhoto(roomDir(chat.path), hero.state);
      return api('/api/rooms', { method: 'PUT', json: { path: chat.path, room: { ...room, title: title.value, kind: type.get(), icon: hero.state.icon, photo, ...storage.get() } } });
    } });
  if (!saved) return;
  await loadChats();
  paintRoomHeader();
  toast('Чат сохранён');
}

/** «Обработать ИИ»: записи чата после последнего ответа модели и задание к ним. */
async function processRoom() {
  if (!chat.path) return toast('Сначала напишите что-нибудь в чат', true);
  const task = el('textarea', { class: 'tg-textarea', id: 'process-task', rows: 3, placeholder: 'Что сделать с записями?' });
  const presets = el('div', { class: 'tg-chips', id: 'process-presets' }, ROOM_TASKS.map(([label, text]) =>
    el('button', { type: 'button', class: 'tg-chip', onclick: () => { task.value = text; task.focus(); } }, label)));
  const prompt = await tgAlert({ id: 'room-process', title: 'Обработать ИИ', ok: 'Обработать', focus: task,
    body: [presets, task, el('p', { class: 'tg-hint' }, 'Модель: ' + (provider()?.name || 'не выбрана') + '. Уйдут записи после последнего ответа ИИ — с фото и файлами.')],
    submit: () => { if (!task.value.trim()) throw new Error('Напишите задание или выберите готовое'); return task.value.trim(); } });
  if (!prompt) return;
  chat.process = true;
  $('chat-input').value = prompt;
  $('composer').requestSubmit();
}

/** Выбор заметки, чтобы кинуть её в чат ссылкой [[…]]. */
async function pickNote() {
  const box = el('input', { class: 'tg-search', id: 'note-pick-query', type: 'search', placeholder: 'Поиск заметки', autocomplete: 'off' });
  const list = el('div', { class: 'tg-list', id: 'note-pick-list' });
  let pick = () => {};
  const chosen = new Promise((r) => { pick = (p) => { r(p); $('note-pick')?.close(); }; });
  const notes = () => files.entries.filter((e) => !e.dir && /\.(md|canvas)$/.test(e.path) && e.path.startsWith('notes/'));
  const paint = () => {
    const q = box.value.trim().toLowerCase();
    list.replaceChildren(...notes().filter((e) => !q || e.path.toLowerCase().includes(q)).slice(0, 60).map((e) => tgRow({ icon: 'text', title: titleOf(e.path), sub: e.path.slice(6), onclick: () => pick(e.path) })));
  };
  box.addEventListener('input', paint);
  await loadTree();
  const page = tgPage({ id: 'note-pick', title: 'Заметка в чат', body: [box, list] });
  paint();
  const path = await Promise.race([chosen, page.then(() => null)]);
  if (!path) return;
  const input = $('chat-input');
  input.value = (input.value.trim() ? input.value.trimEnd() + '\n' : '') + '[[' + path.replace(/\.md$/, '') + ']]';
  grow();
}

/** Кнопки шапки зависят от чата: поиск и обработка — у сохранённого, вид — у заметочного. */
function paintRoomHeader() {
  const saved = !!chat.path;
  $('chat-search-button').hidden = !saved;
  $('chat-process-button').hidden = !saved;
  $('chat-room-button').hidden = !isRoom(chat.path);
  const notes = roomKind(chat.path) === 'notes';
  document.body.classList.toggle('notes-chat', notes);
  document.body.classList.toggle('room-chat', isRoom(chat.path));
  document.body.classList.toggle('saved-chat', saved);
  $('chat-input').placeholder = notes ? 'Запись' : 'Сообщение';
  if (chat.path) $('chat-title').textContent = chatName(chat.path);
  paintHeaderAvatar();
}

function initRooms() {
  $('chat-search-button').addEventListener('click', safe(() => startChatFind()));
  $('chat-process-button').addEventListener('click', safe(processRoom));
  $('chat-room-button').addEventListener('click', safe(roomSettings));
  $('chat-title').addEventListener('click', safe(() => (chat.path ? openChatInfo() : null)));
}
