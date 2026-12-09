// Профиль чата (как в Telegram): аватар, название, действия и общие медиа; выбор значка; меню «+».
const ICON_CHOICES = ['💬', '📝', '💡', '📌', '📚', '🏠', '🛠', '🌿', '✈️', '🎵', '📷', '💼', '💰', '❤️', '⭐', '🔥', '🎯', '🧠', '🧪', '🍳', '🚗', '🐾', '🎮', '🔒'];

/** Уменьшает снимок до квадрата 512×512 — для значка чата. */
async function squarePhoto(file) {
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const side = Math.min(image.width, image.height);
  const canvas = el('canvas', { width: 512, height: 512 });
  canvas.getContext('2d').drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 512, 512);
  return new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
}

/** Выбор значка: эмодзи, фото из галереи или пусто (инициалы). */
function pickIcon(current) {
  const picker = el('input', { type: 'file', accept: 'image/*', hidden: true, id: 'room-icon-file' });
  let resolve;
  const done = new Promise((r) => { resolve = r; });
  const finish = (value) => { resolve(value); $('room-icon')?.close(); };
  picker.addEventListener('change', safe(async () => { if (picker.files[0]) finish({ blob: await squarePhoto(picker.files[0]), icon: '', photo: '' }); }));
  const grid = el('div', { class: 'tg-emoji-grid', id: 'room-icon-grid' }, ICON_CHOICES.map((e) =>
    el('button', { type: 'button', class: 'tg-emoji' + (e === current.icon ? ' on' : ''), onclick: () => finish({ icon: e, photo: '', blob: null }) }, e)));
  tgAlert({ id: 'room-icon', title: 'Значок чата', ok: 'Готово', cancel: '',
    body: [grid, picker, tgRow({ icon: 'image', title: 'Фото из галереи', id: 'room-icon-photo', onclick: () => picker.click() }),
      tgRow({ icon: 'close', title: 'Без значка', sub: 'инициалы на цветном круге', id: 'room-icon-none', onclick: () => finish({ icon: '', photo: '', blob: null }) })] }).then(() => resolve(null));
  return done;
}

/** Маленький аватар в шапке открытого чата. */
function paintHeaderAvatar() {
  const info = chat.path ? chatInfo(chat.path) : null;
  $('chat-head-avatar')?.remove();
  if (!info) return;
  $('chat-title').before(el('span', { id: 'chat-head-avatar', onclick: safe(openChatInfo) }, avatarNode({ title: chatName(chat.path), icon: info.icon, photo: info.photo, kind: info.kind }, 36)));
}

const STORAGE_TEXT = { all: 'на всех устройствах', local: 'только на этом устройстве', nodes: 'на выбранных устройствах' };

/** Профиль чата: аватар, сведения, действия и общие медиа. */
async function openChatInfo() {
  if (!chat.path) return;
  const info = chatInfo(chat.path) || { kind: 'ai', storage: 'all', count: 0 };
  const media = el('div', { class: 'tg-media', id: 'chat-info-media' });
  const action = (name, label, id, run) => el('button', { type: 'button', class: 'tg-action', id, onclick: safe(async () => { $('chat-info')?.close(); await run(); }) }, icon(name), el('span', {}, label));
  const head = el('div', { class: 'tg-profile' }, avatarNode({ title: chatName(chat.path), icon: info.icon, photo: info.photo, kind: info.kind }, 110),
    el('h2', {}, chatName(chat.path)), el('p', {}, (info.kind === 'notes' ? 'Заметки' : 'Чат с ИИ') + ' · ' + (info.count || 0) + ' сообщ.'));
  const actions = el('div', { class: 'tg-actions' }, action('search', 'Поиск', 'chat-info-search', startChatFind), action('spark', 'Обработать', 'chat-info-process', processRoom),
    isRoom(chat.path) ? action('edit', 'Изменить', 'chat-info-edit', roomSettings) : null);
  const details = tgSection('', [tgRow({ icon: info.storage === 'local' ? 'lock' : info.storage === 'nodes' ? 'phone' : 'sync', title: 'Хранится ' + STORAGE_TEXT[info.storage || 'all'], sub: 'Хранение' }),
    tgRow({ icon: 'folder', title: isRoom(chat.path) ? roomDir(chat.path) : chat.path, sub: 'Папка в заметках' })]);
  tgPage({ id: 'chat-info', title: 'Информация', body: [head, actions, details, media],
    actions: isRoom(chat.path) ? [iconButton('edit', 'Изменить', () => { $('chat-info').close(); return roomSettings(); }, { id: 'chat-info-edit-top' })] : [] });
  await sharedMedia(media);
}

/** «+» в списке чатов: чат-заметки, чат с ИИ или быстрый вопрос. */
function newChatMenu(anchor) {
  const item = (name, label, hint, id, run) => el('button', { type: 'button', class: 'menu-row new-chat-row', id, onclick: safe(() => { $('new-chat-menu').close(); return run(); }) },
    icon(name), el('span', { class: 'model-text' }, el('strong', {}, label), el('small', {}, hint)));
  const menu = popover('new-chat-menu', anchor,
    item('text', 'Чат-заметки', 'Текст, фото, файлы — без ответа ИИ', 'new-room-notes', () => createRoom('notes')),
    item('spark', 'Чат с ИИ', 'Свой значок, хранение и вложения', 'new-room-ai', () => createRoom('ai')),
    item('chat', 'Быстрый вопрос', 'Обычный чат с моделью', 'new-quick-chat', newChat));
  menu?.place();
}
