// Канбан: колонки — заголовки «## …» заметки, карточки — пункты списка под ними.
// Всё хранится в самой заметке обычным Markdown (как в плагине Kanban для Obsidian).
const KANBAN_DEFAULT = ['Сделать', 'В работе', 'Готово'];
const kanban = { board: null };
const CARD = /^[-*+]\s+(\[[ xX]\]\s+)?(.*)$/;

/** Преамбула сохраняется как есть; внутри колонки не-карточки тоже остаются на месте. */
function parseKanban(source) {
  const board = { preamble: [], columns: [] };
  let column = null, card = null, fence = false;
  for (const line of source.replace(/\r/g, '').split('\n')) {
    if (line.startsWith('```')) fence = !fence;
    const head = !fence && line.match(/^##\s+(.*)$/);
    if (head) { column = { title: head[1].trim(), items: [] }; board.columns.push(column); card = null; continue; }
    if (!column) { board.preamble.push(line); continue; }
    const found = !fence && line.match(CARD);
    if (found) {
      card = { card: true, check: found[1] ? found[1][1] !== ' ' : null, text: found[2] };
      column.items.push(card);
    } else if (card && /^\s+\S/.test(line)) card.text += '\n' + line.replace(/^\s{1,4}/, '');
    else if (line.trim()) { card = null; column.items.push({ card: false, text: line }); }
    else card = null;
  }
  return board;
}

function writeKanban(board) {
  const item = (it) => (it.card ? '- ' + (it.check === null ? '' : it.check ? '[x] ' : '[ ] ') + it.text.replaceAll('\n', '\n    ') : it.text);
  const parts = [board.preamble.join('\n').trimEnd()];
  for (const c of board.columns) {
    // Обычный текст отделяется пустой строкой, карточки идут сплошным списком.
    const body = c.items.map((it, i) => (i && (!it.card || !c.items[i - 1].card) ? '\n' : '') + item(it)).join('\n');
    parts.push('## ' + c.title + (body ? '\n\n' + body : ''));
  }
  return parts.filter(Boolean).join('\n\n') + '\n';
}

const kanbanPaths = () => new Set(JSON.parse(localStorage.getItem('mydia-kanban') || '[]'));
const kanbanSaved = (path) => kanbanPaths().has(path);
function rememberKanban(path, on) {
  const set = kanbanPaths();
  if (on) set.add(path); else set.delete(path);
  localStorage.setItem('mydia-kanban', JSON.stringify([...set]));
}

function hideKanban() {
  $('kanban').hidden = true;
  $('kanban').replaceChildren();
  kanban.board = null;
}

function showKanban() {
  const board = parseKanban($('editor').value);
  if (!board.columns.length) board.columns = KANBAN_DEFAULT.map((title) => ({ title, items: [] }));
  kanban.board = board;
  $('editor').hidden = $('format-bar').hidden = $('preview').hidden = true;
  $('kanban').hidden = false;
  paintModes('kanban');
  drawKanban();
}

async function openKanban() {
  if (!files.path) return;
  await flushSave();
  rememberKanban(files.path, true);
  showKanban();
}

function leaveKanban() {
  if (!kanban.board) return;
  rememberKanban(files.path, false);
  setMode(false);
  paintModes('page');
}

/** Заметка меняется только здесь: до первой правки пустые колонки в файл не пишутся. */
function kanbanChanged() {
  $('editor').value = writeKanban(kanban.board);
  markDirty();
  drawKanban();
}

function editInPlace(node, value, done) {
  const area = el('textarea', { class: 'kanban-edit', value, rows: Math.max(1, value.split('\n').length) });
  let finished = false;
  const finish = (keep) => {
    if (finished) return;
    finished = true;
    if (keep && area.value.trim() !== value) done(area.value.trim()); else drawKanban();
  };
  area.addEventListener('pointerdown', (e) => e.stopPropagation());
  area.addEventListener('click', (e) => e.stopPropagation());
  area.addEventListener('blur', () => finish(true));
  area.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') finish(false);
    else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); finish(true); }
  });
  node.replaceChildren(area);
  area.focus();
}

/** Куда упадёт карточка: колонка под пальцем и карточка, перед которой её поставить. */
function dropPlace(e, dragged) {
  const column = [...$('kanban').querySelectorAll('.kanban-column')].find((c) => { const r = c.getBoundingClientRect(); return e.clientX >= r.left && e.clientX < r.right; });
  if (!column) return null;
  const before = [...column.querySelectorAll('.kanban-card')].find((c) => { const r = c.getBoundingClientRect(); return c !== dragged && e.clientY < r.top + r.height / 2; });
  return { column, before };
}

function kanbanCard(column, item, locked) {
  const text = el('div', { class: 'kanban-text markdown' }, renderMarkdown(item.text, dirOf(files.path)));
  const check = el('input', { type: 'checkbox', checked: !!item.check, disabled: locked, title: 'Готово' });
  check.addEventListener('change', () => { item.check = check.checked; kanbanChanged(); });
  const node = el('div', { class: 'kanban-card' + (item.check ? ' done' : '') }, check, text,
    locked ? null : iconButton('close', 'Удалить карточку', async () => {
      if (!(await askConfirm({ title: 'Удалить карточку?', ok: 'Удалить', danger: true }))) return;
      column.items.splice(column.items.indexOf(item), 1);
      kanbanChanged();
    }, { class: 'kanban-remove' }));
  node.item = item;
  if (locked) return node;
  let place = null, ghost = null;
  const mark = (next) => {
    $('kanban').querySelectorAll('.drop, .drop-before').forEach((n) => n.classList.remove('drop', 'drop-before'));
    place = next;
    next?.column.classList.add('drop');
    next?.before?.classList.add('drop-before');
  };
  const reset = () => { mark(null); ghost?.remove(); ghost = null; };
  calPressDrag(node, {
    accept: (e) => !e.target.closest('input, button, textarea, a, .player'),
    // Под пальцем летит копия: саму карточку обрезала бы прокрутка колонки.
    start: () => {
      const r = node.getBoundingClientRect();
      ghost = node.cloneNode(true);
      ghost.className = 'kanban-card kanban-ghost';
      Object.assign(ghost.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px' });
    },
    move: (e, dx, dy) => { if (!ghost.isConnected) document.body.append(ghost); ghost.style.transform = 'translate(' + dx + 'px,' + dy + 'px) rotate(2deg)'; mark(dropPlace(e, node)); },
    end: () => {
      const target = place;
      reset();
      if (!target) return;
      column.items.splice(column.items.indexOf(item), 1);
      const to = target.column.column.items;
      to.splice(target.before ? to.indexOf(target.before.item) : to.length, 0, item);
      kanbanChanged();
    },
    cancel: reset,
  });
  node.addEventListener('click', (e) => { if (!node.dataset.moved && !e.target.closest('input, button, textarea, a, .player')) editInPlace(text, item.text, (value) => {
    if (value) item.text = value; else column.items.splice(column.items.indexOf(item), 1);
    kanbanChanged();
  }); });
  return node;
}

function kanbanColumn(column, locked) {
  const cards = column.items.filter((i) => i.card);
  const title = el('h3', { title: locked ? column.title : 'Переименовать' }, column.title);
  if (!locked) title.addEventListener('click', () => editInPlace(title, column.title, (value) => { column.title = value.replaceAll('\n', ' ') || column.title; kanbanChanged(); }));
  const add = el('input', { class: 'input kanban-add', placeholder: '+ Карточка', enterKeyHint: 'done' });
  add.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || !add.value.trim()) return;
    column.items.push({ card: true, check: false, text: add.value.trim() });
    kanbanChanged();
    $('kanban').querySelectorAll('.kanban-add')[kanban.board.columns.indexOf(column)]?.focus();
  });
  const node = el('section', { class: 'kanban-column' },
    el('header', {}, title, el('span', { class: 'kanban-count' }, String(cards.length)),
      locked || column.items.length ? null : iconButton('trash', 'Удалить пустую колонку', () => { kanban.board.columns.splice(kanban.board.columns.indexOf(column), 1); kanbanChanged(); })),
    el('div', { class: 'kanban-cards' }, cards.map((item) => kanbanCard(column, item, locked))),
    locked ? null : add);
  node.column = column;
  return node;
}

function drawKanban() {
  if (!kanban.board) return;
  const box = $('kanban'), left = box.scrollLeft, locked = files.path.startsWith('archive/');
  box.replaceChildren(...kanban.board.columns.map((c) => kanbanColumn(c, locked)),
    locked ? '' : textButton('plus', 'Колонка', async () => {
      const name = await askText({ title: 'Новая колонка', ok: 'Добавить', icon: 'kanban' });
      if (!name) return;
      kanban.board.columns.push({ title: name, items: [] });
      kanbanChanged();
    }, { id: 'kanban-new-column' }));
  box.scrollLeft = left;
}
