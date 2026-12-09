// Вставка в заметку и на холст: диктовка, аудиозапись, картинки, фото и файлы.
const noteWritable = () => !!files.path && !$('editor').readOnly;

function pickFiles(accept) {
  return new Promise((resolve) => {
    const input = el('input', { type: 'file', multiple: true, accept, hidden: true, class: 'insert-input' });
    input.addEventListener('change', () => { resolve([...input.files]); input.remove(); });
    document.querySelectorAll('.insert-input').forEach((n) => n.remove());
    document.body.append(input);
    input.click();
  });
}

const upload = (file) => uploadFile(file, file.name, file.type.startsWith('image/') ? 'Изображения' : 'Вложения');
const photoBlob = (canvas) => new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
const savePhoto = async (canvas) => uploadFile(await photoBlob(canvas), 'Фото ' + timeName() + '.jpg', 'Изображения');

/** Записывает аудио и сохраняет только файл (с метками слов), без отдельной заметки. */
async function recordClip() {
  const result = await record({ keep: true, title: 'Аудиозапись' });
  if (!result) return null;
  const saved = await api('/api/audio?' + query({ ...result.query, bare: true }), { method: 'PUT', body: result.blob });
  await api('/api/transcript', { json: { audio: saved.audio, text: result.text, words: result.words } });
  if (result.error) toast(result.error, true);
  return { path: saved.audio, text: result.text };
}

/** Вставляет текст в место курсора открытой заметки (в режиме просмотра — в конец). */
async function insertIntoNote(spot, text, block = true) {
  if (files.path !== spot.path) await openFile(spot.path);
  if (kanban.board) leaveKanban();
  const area = $('editor');
  const wasEditing = files.editing;
  if (!wasEditing) setMode(true);
  const from = Math.min(spot.from ?? area.value.length, area.value.length), to = Math.min(spot.to ?? from, area.value.length);
  const before = area.value.slice(0, from);
  const gap = !before || before.endsWith('\n\n') ? '' : block ? (before.endsWith('\n') ? '\n' : '\n\n') : /\s$/.test(before) ? '' : ' ';
  area.setRangeText(gap + text + (block ? '\n' : ''), from, to, 'end');
  markDirty();
  if (!wasEditing) { await flushSave(); setMode(false); }
}

/** Где была вставка: пока идёт запись или выбор файла, курсор не должен потеряться. */
const noteSpot = () => ({ path: files.path, ...(files.editing && !kanban.board ? { from: $('editor').selectionStart, to: $('editor').selectionEnd } : {}) });

async function noteFiles(spot, accept) {
  const list = await pickFiles(accept);
  if (!list.length) return;
  const links = [];
  for (const file of list) links.push('![[' + (await upload(file)) + ']]');
  await loadTree();
  await insertIntoNote(spot, links.join('\n\n'));
}

function noteActions() {
  const spot = noteSpot();
  return [
    ['mic', 'Записать голосом (текст)', 'insert-dictate', async () => {
      const result = await record({ keep: false, title: 'Диктовка в заметку' });
      if (result?.text) await insertIntoNote(spot, result.text, false);
      else if (result) toast(result.error || 'Речь не распознана', !!result.error);
    }],
    ['wave', 'Добавить аудиозапись', 'insert-audio', async () => {
      const clip = await recordClip();
      if (!clip) return;
      await loadTree();
      await insertIntoNote(spot, '![[' + clip.path + ']]' + (clip.text ? '\n\n' + clip.text : ''));
    }],
    ['image', 'Картинка из галереи', 'insert-image', () => noteFiles(spot, 'image/*')],
    ['camera', 'Сфотографировать', 'insert-photo', () => openCamera(async (canvas) => {
      const path = await savePhoto(canvas);
      await loadTree();
      await insertIntoNote(spot, '![[' + path + ']]');
    })],
    ['paperclip', 'Файл или PDF', 'insert-file', () => noteFiles(spot, '')],
    ...mapActions('insert', (text) => insertIntoNote(spot, text)),
  ];
}

/** Карта, координаты и маршрут: одни и те же пункты для заметки и холста, put получает готовый текст вставки. */
function mapActions(prefix, put) {
  return [
    ['pin', 'Место на карте', prefix + '-place', async () => {
      const place = await pickPlace();
      if (place) await put(geoEmbed(place));
    }],
    ['locate', 'Где я сейчас', prefix + '-here', async () => put(geoEmbed(await currentPosition()))],
    ['route', 'Вставить маршрут', prefix + '-route', async () => {
      const path = await pickTrack();
      if (path) await put('![[' + path + ']]');
    }],
    [tracker.active ? 'stop' : 'route', tracker.active ? 'Остановить запись маршрута' : 'Записывать маршрут', prefix + '-track', toggleTrack],
  ];
}

/** Меню у точки нажатия (или у кнопки): сверху буфер обмена, ниже действия. */
function actionMenu(anchor, actions, field) {
  $('insert-menu')?.close();
  const close = () => $('insert-menu')?.close();
  const picked = !!(field ? field.selectionEnd > field.selectionStart : getSelection().toString());
  hideSelectionBar();
  const menu = popover('insert-menu', anchor, clipRow(field === undefined ? [] : clipActions(field), close),
    actions.map(([name, label, id, run]) => textButton(name, label, () => { close(); return run(); }, { id, class: 'btn menu-item' })));
  if (!menu) return;
  // Меню над выделенным текстом уже содержит всё — вторую панель не показываем.
  menu.picked = picked;
  // Нажатие по меню не должно снимать выделение и прятать клавиатуру.
  menu.addEventListener('pointerdown', (e) => e.preventDefault());
  (anchor.host || document.body).append(menu);
  menu.place();
}

const pointAnchor = (x, y, host) => ({ getBoundingClientRect: () => new DOMRect(x, y, 0, 0), contains: () => false, host });

/** После долгого нажатия под пальцем может оказаться новая кнопка — отпускание не должно её нажать. */
function swallowClick() {
  const stop = (e) => { e.stopPropagation(); e.preventDefault(); };
  const done = () => setTimeout(() => document.removeEventListener('click', stop, true), 80);
  document.addEventListener('click', stop, true);
  ['pointerup', 'pointercancel'].forEach((t) => document.addEventListener(t, done, { once: true, capture: true }));
}

/** Правая кнопка мыши или долгое нажатие пальцем. С Shift остаётся обычное меню браузера. */
function onHold(node, accept, open, delay = 650) {
  let timer = null, start = null, touched = 0;
  const stop = () => clearTimeout(timer);
  node.addEventListener('pointerdown', (e) => {
    stop();
    if (e.pointerType !== 'touch' || !e.isPrimary || !accept(e)) return;
    touched = Date.now();
    start = { x: e.clientX, y: e.clientY };
    // Если долгое нажатие выделило слово, вместо меню появится панель выделения — окно всегда одно.
    timer = setTimeout(() => {
      if (hasSelection(e.target)) return;
      navigator.vibrate?.(12);
      swallowClick();
      open(start.x, start.y, e);
    }, delay);
  });
  node.addEventListener('pointermove', (e) => { if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) stop(); });
  ['pointerup', 'pointercancel', 'scroll'].forEach((t) => node.addEventListener(t, stop));
  node.addEventListener('contextmenu', (e) => {
    // На телефоне долгое нажатие тоже шлёт contextmenu: выделение пальцем не отменяем.
    if (e.shiftKey || e.pointerType === 'touch' || Date.now() - touched < 1500 || !accept(e)) return;
    e.preventDefault();
    open(e.clientX, e.clientY, e);
  });
}

/* ---------- Холст ---------- */

const boardCenter = () => { const box = $('board').getBoundingClientRect(); return toWorld({ clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }); };

async function boardFiles(at, accept) {
  const list = await pickFiles(accept);
  const paths = [];
  for (const file of list) paths.push(await upload(file));
  if (!paths.length) return;
  await loadTree();
  paths.forEach((file, i) => addNode('file', { x: at.x + i * 40, y: at.y + i * 40 }, { file }));
}

function boardActions(at) {
  return [
    ['paste', 'Вставить из буфера', 'board-paste', async () => {
      const text = (await clip.read()).trim();
      if (!text) return toast('Буфер обмена пуст');
      addNode('note', at, { text });
      document.activeElement?.blur();
    }],
    ['mic', 'Надиктовать стикер (речь → текст)', 'board-dictate', async () => {
      const result = await record({ keep: false, title: 'Надиктуйте текст стикера' });
      if (!result?.text) return result && toast(result.error || 'Речь не распознана', !!result.error);
      addNode('note', at, { text: result.text });
      document.activeElement?.blur();
    }],
    ['wave', 'Аудиозапись', 'board-audio', async () => {
      const clip = await recordClip();
      if (!clip) return;
      await loadTree();
      addNode('file', at, { file: clip.path });
    }],
    ['image', 'Картинка', 'board-image', () => boardFiles(at, 'image/*')],
    ['camera', 'Фото', 'board-photo', () => openCamera(async (canvas) => { const file = await savePhoto(canvas); await loadTree(); addNode('file', at, { file }); })],
    ['paperclip', 'Файл', 'board-file', () => boardFiles(at, '')],
    ...mapActions('board', (text) => addNode('map', at, { text })),
  ];
}

function initInsert() {
  const openNote = (id) => (x, y, e) => {
    const field = id === 'editor' ? $('editor') : null;
    const extra = e.pointerType === 'mouse' ? selectionActions() : [];
    actionMenu(pointAnchor(x, y), [...extra, ...(noteWritable() ? noteActions() : [])], field);
  };
  const holdable = (e) => !!files.path && !e.target.closest('a, .player, button, input');
  for (const id of ['editor', 'preview']) onHold($(id), holdable, openNote(id));
  $('insert-button').addEventListener('click', () => actionMenu($('insert-button'), noteActions()));
  $('format-bar').prepend(iconButton('mic', 'Записать голосом', () => noteActions()[0][3](), { id: 'format-mic' }),
    iconButton('plus', 'Вставить запись, фото или файл', () => actionMenu($('format-mic'), noteActions()), { id: 'format-insert' }));
  const area = $('board');
  const empty = (e) => !readOnlyBoard() && board.tool === 'pointer' && !e.target.closest('.board-node, #board-tools, path[data-id]');
  onHold(area, empty, (x, y) => { gesture = null; actionMenu(pointAnchor(x, y), boardActions(toWorld({ clientX: x, clientY: y }))); });
  const add = iconButton('plus', 'Добавить запись, картинку или файл', () => {
    if (readOnlyBoard()) throw new Error('Архив только для чтения');
    actionMenu(add, boardActions(boardCenter()));
  }, { id: 'board-insert' });
  $('board-tools').prepend(add);
}
