// Файлы: дерево, редактор с автосохранением, быстрый поиск.
const files = { entries: [], path: null, mtime: null, dirty: false, editing: false, folder: 'notes', saving: Promise.resolve(), timer: null };
const isText = (p) => /\.(md|txt)$/i.test(p);
const isSidecar = (p) => /\.(words|transcript)\.json$/.test(p);
const dirOf = (p) => p.slice(0, p.lastIndexOf('/'));
const nameOf = (p) => p.slice(p.lastIndexOf('/') + 1);
const titleOf = (p) => nameOf(p).replace(/\.(md|txt|canvas)$/, '');
const writableFolder = () => (/^(notes|bases\/)/.test(files.folder) ? files.folder : 'notes');

async function loadTree() {
  files.entries = await api('/api/tree');
  renderTree();
}

function renderTree() {
  const open = new Set([...document.querySelectorAll('.tree-folder[open]')].map((d) => d.dataset.path));
  const first = !$('file-tree').childElementCount;
  const children = new Map();
  for (const e of files.entries) {
    // Служебные метки слов рядом с записями не показываем.
    if (isSidecar(e.path) || e.path === 'chats/groups.json') continue;
    const parent = dirOf(e.path);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(e);
  }
  const folder = (path, label) => {
    const summary = el('summary', { class: files.folder === path ? 'selected' : '' }, label);
    const box = el('div', { class: 'tree-children' });
    const node = el('details', { class: 'tree-folder', open: open.has(path) || (first && path === 'notes') }, summary, box);
    node.dataset.path = path;
    // Содержимое строим только у раскрытых папок: так быстро работают большие базы.
    const fill = () => {
      if (box.childElementCount) return;
      const list = (children.get(path) || []).sort((a, b) => b.dir - a.dir || a.path.localeCompare(b.path, 'ru'));
      for (const e of list) {
        box.append(e.dir ? folder(e.path, nameOf(e.path))
          : el('button', { class: 'item' + (e.path === files.path ? ' active' : ''), title: e.path, onclick: safe(() => openFile(e.path)) },
            e.path.endsWith('.canvas') ? icon('board') : null, titleOf(e.path)));
      }
    };
    if (node.open) fill();
    node.addEventListener('toggle', () => { if (node.open) fill(); });
    summary.addEventListener('click', () => {
      files.folder = path;
      document.querySelectorAll('.tree-folder > summary').forEach((s) => s.classList.toggle('selected', s === summary));
    });
    return node;
  };
  $('file-tree').replaceChildren(...Object.entries(BASE_NAMES).map(([id, name]) => folder(id, name)));
}

function flushSave() {
  clearTimeout(files.timer);
  // Сохранения идут строго по очереди, чтобы не спорить за отметку времени.
  files.saving = files.saving.catch(() => {}).then(async () => {
    if (!files.dirty) return;
    const path = files.path;
    const content = $('editor').value;
    try {
      const res = await api('/api/file', { method: 'PUT', json: { path, content, mtime: files.mtime } });
      files.mtime = res.mtime;
      files.dirty = $('editor').value !== content;
      $('save-state').textContent = '✓';
    } catch (e) {
      $('save-state').textContent = 'не сохранено';
      throw e;
    }
  });
  return files.saving;
}

function markDirty() {
  files.dirty = true;
  $('save-state').textContent = '…';
  clearTimeout(files.timer);
  files.timer = setTimeout(safe(flushSave), 1000);
}

function setMode(editing) {
  hideKanban();
  paintModes('page');
  files.editing = editing;
  $('editor').hidden = $('format-bar').hidden = !editing;
  $('preview').hidden = editing;
  setIcon($('mode-button'), editing ? 'eye' : 'edit');
  $('mode-button').title = editing ? 'Просмотр' : 'Редактировать';
  if (!editing) $('preview').replaceChildren(renderMarkdown($('editor').value, dirOf(files.path)));
}

function closeFile() {
  files.path = null;
  files.dirty = false;
  clearTimeout(files.timer);
  $('editor').hidden = $('format-bar').hidden = $('preview').hidden = $('file-actions').hidden = true;
  $('file-empty').hidden = false;
  $('file-title').textContent = 'Заметки';
  $('save-state').textContent = '';
  $('enrichment').hidden = true;
  hideKanban();
  window.syncHome?.();
}

async function openFile(path, editing = false) {
  // Чат-папка из дерева заметок открывается как чат.
  if (isRoom(path)) { showView('chat'); return openChat(path); }
  if (path.endsWith('.canvas')) return openBoard(path);
  if (/\.pdf$/i.test(path)) return openPdfSheet(path);
  if (!isText(path)) { window.open(rawUrl(path), '_blank', 'noopener'); return; }
  if (files.path) await flushSave();
  showView('files');
  const data = await api('/api/file?' + query({ path }));
  hideGraph();
  Object.assign(files, { path, mtime: data.mtime, dirty: false, folder: dirOf(path) });
  window.syncHome?.();
  $('insert-button').hidden = path.startsWith('archive/');
  $('editor').value = data.content;
  const readOnly = path.startsWith('archive/');
  $('editor').readOnly = readOnly;
  $('file-empty').hidden = true;
  $('file-actions').hidden = false;
  $('copy-button').hidden = !readOnly;
  $('move-button').hidden = $('delete-button').hidden = $('mode-button').hidden = readOnly;
  $('file-title').textContent = titleOf(path);
  $('file-title').title = path;
  $('save-state').textContent = readOnly ? 'архив' : '';
  setMode(editing && !readOnly);
  paintModes('page');
  if (kanbanSaved(path)) showKanban();
  safe(showEnrichment)(path);
  renderTree();
}

/** Переход по [[ссылке]]: по пути или по названию; если нет — предлагаем создать. */
async function openLink(target) {
  const t = target.trim().toLowerCase().replace(/\.md$/, '');
  const notes = files.entries.filter((e) => !e.dir);
  const found = notes.find((e) => e.path.toLowerCase().replace(/\.md$/, '') === t) || notes.find((e) => titleOf(e.path).toLowerCase() === t);
  if (found) return openFile(found.path);
  if (await askConfirm({ title: 'Такой заметки ещё нет', text: 'Создать «' + target + '»?', ok: 'Создать', icon: 'file' })) await createNote('notes', target);
}

async function createNote(folder, name, content) {
  const path = folder + '/' + name.replace(/\.md$/, '') + '.md';
  await api('/api/file', { method: 'PUT', json: { path, content: content ?? '# ' + titleOf(path) + '\n\n', create: true } });
  await loadTree();
  await openFile(path, true);
}

/** Дневник: одна заметка на день. */
async function openJournal(date = isoDate(new Date())) {
  const path = 'notes/Дневник/' + date + '.md';
  await loadTree();
  if (files.entries.some((e) => e.path === path)) return openFile(path, true);
  await createNote('notes/Дневник', date, '# ' + date + '\n\n');
}

async function runSearch() {
  const q = $('search-input').value.trim();
  const box = $('search-results');
  if (!q) return box.replaceChildren();
  const hits = await api('/api/search?' + query({ q }));
  if (q !== $('search-input').value.trim()) return;
  box.replaceChildren(...(hits.length ? hits.map((h) => el('button', { class: 'item', title: h.path, onclick: safe(() => { $('search-dialog').close(); return openFile(h.path); }) },
    h.title, el('small', {}, baseName(h.base) + ' · ' + h.text.slice(0, 110)))) : [el('p', { class: 'hint' }, 'Ничего не найдено')]));
}

function openSearch() {
  $('search-dialog').showModal();
  $('search-input').select();
}

/** mode: 'page', 'canvas' или 'kanban'. */
const paintModes = (mode) => document.querySelectorAll('#file-modes, #board-modes').forEach((s) => {
  for (const name of ['page', 'canvas', 'kanban']) s.querySelector('.seg-' + name).classList.toggle('active', name === mode);
});

/** «Холст» заметки — файл .canvas рядом с ней; при первом переключении на нём лежит карточка самой заметки. */
async function openAsCanvas() {
  if (!files.path) return;
  await flushSave();
  const note = files.path;
  const archived = note.startsWith('archive/');
  const path = (archived ? 'notes/Холсты/' + titleOf(note) : note.replace(/\.(md|txt)$/, '')) + '.canvas';
  await loadTree();
  if (!files.entries.some((e) => e.path === path)) {
    const card = { id: newId(), type: 'file', file: note, x: -220, y: -160, width: 440, height: 320 };
    await api('/api/file', { method: 'PUT', json: { path, content: JSON.stringify({ nodes: [card], edges: [] }), create: true } });
  }
  await openBoard(path);
}

async function openAsPage() {
  if (!board.path) return;
  const base = board.path.replace(/\.canvas$/, '');
  const found = files.entries.find((e) => e.path === base + '.md' || e.path === base + '.txt')
    || files.entries.find((e) => isText(e.path) && board.data.nodes.some((n) => n.file === e.path));
  if (found) return openFile(found.path);
  await createNote(dirOf(base), titleOf(board.path));
}

function initFiles() {
  let searchTimer;
  $('search-button').addEventListener('click', openSearch);
  $('search-input').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(safe(runSearch), 250); });
  $('search-dialog').addEventListener('click', (e) => { if (e.target === $('search-dialog')) $('search-dialog').close(); });
  document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.code === 'KeyK') { e.preventDefault(); openSearch(); } });
  $('editor').addEventListener('input', markDirty);
  $('mode-button').addEventListener('click', safe(async () => { await flushSave(); setMode(!files.editing); }));
  $('new-note-button').addEventListener('click', safe(() => newItem('note')));
  $('empty-new-note').addEventListener('click', safe(() => newItem('note')));
  $('today-button').addEventListener('click', safe(() => openJournal()));
  $('new-folder-button').addEventListener('click', safe(() => newItem('folder')));
  $('upload-button').addEventListener('click', () => $('upload-input').click());
  $('upload-input').addEventListener('change', safe(async (e) => {
    for (const file of e.target.files) await api('/api/upload?' + query({ path: writableFolder() + '/' + file.name }), { method: 'PUT', body: file });
    toast('Загружено: ' + e.target.files.length);
    e.target.value = '';
    await loadTree();
  }));
  $('move-button').addEventListener('click', safe(async () => {
    const to = await askMove(files.path);
    if (!to || to === files.path) return;
    await flushSave();
    await api('/api/move', { json: { from: files.path, to } });
    await loadTree();
    await openFile(to);
  }));
  document.querySelector('#file-modes .seg-canvas').addEventListener('click', safe(openAsCanvas));
  document.querySelector('#board-modes .seg-page').addEventListener('click', safe(openAsPage));
  document.querySelector('#file-modes .seg-page').addEventListener('click', safe(leaveKanban));
  document.querySelector('#file-modes .seg-kanban').addEventListener('click', safe(openKanban));
  document.querySelector('#board-modes .seg-kanban').addEventListener('click', safe(async () => { await openAsPage(); await openKanban(); }));
  $('delete-button').addEventListener('click', safe(async () => {
    if (!(await askConfirm({ title: 'Переместить в корзину?', text: titleOf(files.path), ok: 'В корзину', danger: true }))) return;
    clearTimeout(files.timer);
    files.dirty = false;
    await files.saving.catch(() => {});
    await api('/api/file?' + query({ path: files.path }), { method: 'DELETE' });
    closeFile();
    await loadTree();
  }));
  $('copy-button').addEventListener('click', safe(() => createNote('notes', titleOf(files.path), $('editor').value)));
  window.addEventListener('beforeunload', (e) => { if (files.dirty) e.preventDefault(); });
}

views.files = { show: loadTree, leave: () => safe(flushSave)() };
