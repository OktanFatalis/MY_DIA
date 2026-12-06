// Холст: инструменты, мышь и касания.
const TOOLS = [['pointer', 'Выбор'], ['note', 'Стикер'], ['text', 'Текст'], ['square', 'Рамка'], ['file', 'Карточка заметки'], ['link', 'Связь'], ['pen', 'Перо']];
const pointers = new Map();
let gesture = null;

function setTool(tool) {
  board.tool = tool;
  board.linkFrom = null;
  $('board').className = tool === 'pointer' ? 'pan' : 'draw';
  $('board-tools').querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
}

const toWorld = (e) => {
  const box = $('board').getBoundingClientRect();
  return { x: (e.clientX - box.left - board.x) / board.zoom, y: (e.clientY - box.top - board.y) / board.zoom };
};

function zoomAt(cx, cy, factor) {
  const box = $('board').getBoundingClientRect();
  const zoom = Math.max(0.15, Math.min(3, board.zoom * factor));
  const x = cx - box.left, y = cy - box.top;
  board.x = x - (x - board.x) * zoom / board.zoom;
  board.y = y - (y - board.y) * zoom / board.zoom;
  board.zoom = zoom;
  placeWorld();
}

function addNode(kind, at, extra = {}) {
  const size = { note: [220, 160], text: [220, 60], square: [420, 300], file: [320, 220], map: [380, 300] }[kind];
  const defaults = { note: { text: '', color: '3' }, text: { text: '', 'mydia:plain': true }, square: { label: 'Рамка' } }[kind];
  // Переданное (например, надиктованный текст) важнее значений по умолчанию.
  const node = { id: newId(), type: kind === 'square' ? 'group' : kind === 'file' ? 'file' : 'text', x: Math.round(at.x - size[0] / 2), y: Math.round(at.y - size[1] / 2), width: size[0], height: size[1], ...defaults, ...extra };
  board.data.nodes.push(node);
  board.selected = node.id;
  changed();
  drawBoard();
  if ((kind === 'note' || kind === 'text') && !node.text) editNode(node.id);
}

function editNode(id) {
  const node = nodeById(id);
  if (!node || readOnlyBoard()) return;
  if (node.type === 'file') {
    const found = files.entries.find((e) => e.path === node.file || e.path.endsWith('/' + node.file));
    if (found) safe(openFile)(found.path);
    return;
  }
  const key = node.type === 'group' ? 'label' : node.type === 'link' ? 'url' : 'text';
  const view = $('board-nodes').querySelector('[data-id="' + CSS.escape(id) + '"]');
  const area = el('textarea', { value: node[key] || '' });
  area.addEventListener('pointerdown', (e) => e.stopPropagation());
  area.addEventListener('input', () => { node[key] = area.value; changed(); });
  area.addEventListener('blur', () => { if (board.data) drawBoard(); });
  area.addEventListener('keydown', (e) => { if (e.key === 'Escape') area.blur(); });
  view.append(area);
  area.focus();
}

function removeSelected() {
  const id = board.selected;
  if (!id) return toast('Сначала выберите объект');
  board.data.nodes = board.data.nodes.filter((n) => n.id !== id);
  board.data.edges = board.data.edges.filter((e) => e.id !== id && e.fromNode !== id && e.toNode !== id);
  if (board.data['mydia:strokes']) board.data['mydia:strokes'] = board.data['mydia:strokes'].filter((s) => s.id !== id);
  board.selected = null;
  changed();
  drawBoard();
}

function cycleColor() {
  const item = [...board.data.nodes, ...board.data.edges, ...(board.data['mydia:strokes'] || [])].find((n) => n.id === board.selected);
  if (!item) return toast('Сначала выберите объект');
  const next = (Number(item.color) || 0) % 6 + 1;
  item.color = String(next);
  changed();
  drawBoard();
}

async function pickNoteCard() {
  await loadTree();
  const kind = (p) => (isAudio(p) ? 'wave' : /\.pdf$/i.test(p) ? 'file' : /\.(png|jpe?g|gif|webp|avif)$/i.test(p) ? 'image' : p.endsWith('.canvas') ? 'board' : 'file');
  const items = files.entries.filter((e) => !e.dir && !isSidecar(e.path) && e.path !== board.path && e.path !== 'chats/groups.json')
    .sort((a, b) => b.mtime - a.mtime).map((e) => [e.path, kind(e.path), titleOf(e.path), dirOf(e.path)]);
  const path = await pickFromList({ title: 'Добавить на холст', icon: 'board', items, placeholder: 'Заметка, картинка или запись' });
  if (!path) return;
  const box = $('board').getBoundingClientRect();
  addNode('file', toWorld({ clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }), { file: path });
}

function down(e) {
  // Нажатия по плееру достаются ему, а не холсту.
  if (e.target.closest('#board-tools, .player, a, .pdf-open') || e.target.tagName === 'TEXTAREA') return;
  document.activeElement?.blur();
  $('board').setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, e);
  if (pointers.size === 2) { gesture = { kind: 'pinch', distance: 0 }; return; }
  const at = toWorld(e);
  const view = e.target.closest('.board-node');
  const line = e.target.closest('path[data-id]');
  const write = !readOnlyBoard();
  gesture = { kind: 'pan', last: e, moved: false };
  if (e.target.classList.contains('link-handle') && write) gesture = startLink(view.dataset.id, e.target.dataset.side);
  else if (board.tool === 'pen' && write) {
    const stroke = { id: newId(), points: [Math.round(at.x), Math.round(at.y)] };
    (board.data['mydia:strokes'] ||= []).push(stroke);
    gesture = { kind: 'draw', stroke };
  } else if (view) {
    const node = nodeById(view.dataset.id);
    if (board.tool === 'link' && write) {
      if (board.linkFrom && board.linkFrom !== node.id) {
        board.data.edges.push({ id: newId(), fromNode: board.linkFrom, toNode: node.id });
        changed();
        setTool('pointer');
      } else board.linkFrom = node.id;
      board.selected = node.id;
    } else if (e.target.classList.contains('resize-handle') && write) gesture = { kind: 'resize', node, start: at, w: node.width, h: node.height };
    else {
      // Рамка переносится вместе с тем, что лежит внутри.
      const inside = node.type !== 'group' ? [] : board.data.nodes.filter((n) => n !== node && n.x >= node.x && n.y >= node.y && n.x + n.width <= node.x + node.width && n.y + n.height <= node.y + node.height);
      gesture = { kind: 'move', start: at, moved: false, items: [node, ...inside].map((n) => ({ n, x: n.x, y: n.y })), id: node.id, again: board.selected === node.id };
      board.selected = node.id;
    }
    drawBoard();
  } else if (line) { board.selected = line.dataset.id; gesture = null; drawBoard(); }
  else if (['note', 'text', 'square'].includes(board.tool) && write) { const kind = board.tool; setTool('pointer'); gesture = null; e.preventDefault(); addNode(kind, at); }
  else if (board.selected) { board.selected = null; drawBoard(); }
}

function move(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, e);
  if (!gesture) return;
  const at = toWorld(e);
  if (gesture.kind === 'pinch') {
    const [a, b] = [...pointers.values()];
    if (!b) return;
    const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (gesture.distance) zoomAt((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2, distance / gesture.distance);
    gesture.distance = distance;
  } else if (gesture.kind === 'pan') {
    board.x += e.clientX - gesture.last.clientX;
    board.y += e.clientY - gesture.last.clientY;
    gesture.last = e;
    placeWorld();
  } else if (gesture.kind === 'connect') {
    moveLink(gesture, e);
  } else if (gesture.kind === 'draw') {
    gesture.stroke.points.push(Math.round(at.x), Math.round(at.y));
    drawLines();
  } else if (!readOnlyBoard()) {
    const dx = at.x - gesture.start.x, dy = at.y - gesture.start.y;
    if (gesture.kind === 'move' && !gesture.moved && Math.hypot(dx, dy) * board.zoom < 4) return;
    gesture.moved = true;
    const touched = gesture.kind === 'move'
      ? gesture.items.map((i) => Object.assign(i.n, { x: Math.round(i.x + dx), y: Math.round(i.y + dy) }))
      : [Object.assign(gesture.node, { width: Math.max(80, Math.round(gesture.w + dx)), height: Math.max(40, Math.round(gesture.h + dy)) })];
    for (const n of touched) placeNode(n, $('board-nodes').querySelector('[data-id="' + CSS.escape(n.id) + '"]'));
    drawLines();
  }
}

function up(e) {
  pointers.delete(e.pointerId);
  const g = gesture;
  gesture = null;
  if (!g) return;
  if (g.kind === 'connect') return endLink(g, e);
  if (g.kind === 'draw' || g.kind === 'resize' || (g.kind === 'move' && g.moved)) changed();
  // Повторное нажатие по выбранной карточке открывает редактирование.
  else if (g.kind === 'move' && g.again) editNode(g.id);
}

function initBoard() {
  $('board-tools').replaceChildren(
    ...TOOLS.map(([tool, title]) => { const b = iconButton(tool, title, safe(() => (tool === 'file' ? pickNoteCard() : setTool(tool)))); b.dataset.tool = tool; return b; }),
    iconButton('palette', 'Цвет', cycleColor), iconButton('trash', 'Удалить', removeSelected, { id: 'board-delete' }), iconButton('fit', 'Показать всё', fitBoard));
  const area = $('board');
  area.addEventListener('pointerdown', down);
  area.addEventListener('pointermove', move);
  area.addEventListener('pointerup', up);
  area.addEventListener('pointercancel', up);
  area.addEventListener('wheel', (e) => { if (e.target.tagName === 'TEXTAREA' || e.target.closest('.player-words')) return; e.preventDefault(); zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.1 : 0.9); }, { passive: false });
  area.addEventListener('dblclick', (e) => { if (!e.target.closest('.board-node, #board-tools') && !readOnlyBoard()) addNode('note', toWorld(e)); });
  document.addEventListener('keydown', (e) => { if (state.view === 'boards' && board.selected && (e.key === 'Delete' || e.key === 'Backspace') && e.target === document.body) removeSelected(); });
  $('new-board-button').addEventListener('click', safe(() => newItem('board')));
}
