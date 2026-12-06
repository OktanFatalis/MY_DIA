// Холст: файлы .canvas в открытом формате JSON Canvas (как в Obsidian). Незнакомые поля сохраняются.
const board = { path: null, data: null, mtime: null, x: 0, y: 0, zoom: 1, tool: 'pointer', selected: null, linkFrom: null, dirty: false, timer: null, saving: Promise.resolve(), bodies: new Map() };
const SVG = 'http://www.w3.org/2000/svg';
const PALETTE = { 1: '#e5534b', 2: '#e8893a', 3: '#e0b43c', 4: '#45a766', 5: '#3aa7b8', 6: '#9a6dd7' };
const colorOf = (c) => PALETTE[c] || (/^#[0-9a-f]{3,8}$/i.test(c || '') ? c : '');
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
const nodeById = (id) => board.data.nodes.find((n) => n.id === id);
const readOnlyBoard = () => board.path.startsWith('archive/');

function flushBoard() {
  clearTimeout(board.timer);
  board.saving = board.saving.catch(() => {}).then(async () => {
    if (!board.dirty) return;
    const { path, data } = board;
    board.dirty = false;
    try {
      const res = await api('/api/file', { method: 'PUT', json: { path, content: JSON.stringify(data, null, '\t'), mtime: board.mtime } });
      board.mtime = res.mtime;
      $('board-state').textContent = '✓';
    } catch (e) {
      board.dirty = true;
      $('board-state').textContent = 'не сохранено';
      throw e;
    }
  });
  return board.saving;
}

function changed() {
  if (readOnlyBoard()) return;
  board.dirty = true;
  $('board-state').textContent = '…';
  clearTimeout(board.timer);
  board.timer = setTimeout(safe(flushBoard), 800);
}

function placeWorld() {
  $('board-world').style.transform = 'translate(' + board.x + 'px,' + board.y + 'px) scale(' + board.zoom + ')';
  $('board').style.backgroundPosition = board.x + 'px ' + board.y + 'px';
  // Кружки связей не мельчают при отдалении.
  $('board').style.setProperty('--inv', Math.max(1, Math.min(2.6, 1 / board.zoom)));
}

function placeNode(node, view) {
  Object.assign(view.style, { left: node.x + 'px', top: node.y + 'px', width: node.width + 'px', height: node.height + 'px' });
}

const isAudio = (path) => /\.(webm|ogg|mp3|m4a|mp4|wav|flac)$/i.test(path);

async function fillFileNode(body, node) {
  const found = files.entries.find((e) => e.path === node.file) || files.entries.find((e) => e.path.endsWith('/' + node.file));
  body.append(el('div', { class: 'node-title' }, titleOf(node.file || '')));
  if (!found) return;
  if (/\.(png|jpe?g|gif|webp|avif)$/i.test(found.path)) return body.replaceChildren(el('img', { src: rawUrl(found.path), alt: '', draggable: false, style: 'max-width:100%' }));
  if (isAudio(found.path)) return body.append(createPlayer(found.path));
  if (/\.pdf$/i.test(found.path)) return body.append(pdfCard(found.path, { button: true }));
  if (!isText(found.path)) return body.append(el('a', { class: 'file-chip', href: rawUrl(found.path), download: nameOf(found.path) }, icon('paperclip'), el('span', {}, nameOf(found.path))));
  const data = await api('/api/file?' + query({ path: found.path }));
  body.append(el('div', { class: 'markdown' }, renderMarkdown(data.content.slice(0, 3000), dirOf(found.path))));
}

/** Содержимое карточки файла переживает перерисовки: иначе плеер замолкал бы от каждого нажатия. */
function fileBody(node) {
  const known = board.bodies.get(node.id);
  if (known?.file === node.file) return known.body;
  const body = el('div', { class: 'node-body' });
  board.bodies.set(node.id, { file: node.file, body });
  safe(fillFileNode)(body, node);
  return body;
}

function nodeView(node) {
  const body = node.type === 'file' ? fileBody(node) : el('div', { class: 'node-body' });
  if (node.type === 'file') { /* уже заполнено */ }
  else if (node.type === 'link') body.append(el('div', { class: 'markdown' }, renderMarkdown(node.url || '')));
  else body.append(el('div', { class: 'markdown' }, renderMarkdown((node.type === 'group' ? node.label : node.text) || '')));
  const view = el('div', { class: 'board-node' + (node.type === 'group' ? ' group' : '') + (node['mydia:plain'] ? ' plain' : '') + (board.selected === node.id ? ' selected' : '') },
    body, board.selected === node.id ? el('div', { class: 'resize-handle' }) : null, readOnlyBoard() ? null : linkHandles());
  view.dataset.id = node.id;
  const color = colorOf(node.color);
  if (color) { view.style.borderColor = color; view.style.backgroundColor = node.type === 'group' ? color + '14' : 'color-mix(in srgb, ' + color + ' 18%, var(--card))'; }
  placeNode(node, view);
  return view;
}

function svgPath(d, cls, id) {
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', d);
  path.setAttribute('class', cls + (board.selected === id ? ' selected' : ''));
  if (id) path.dataset.id = id;
  return path;
}

const strokePath = (p) => 'M' + p[0] + ' ' + p[1] + ' L' + p.join(' ');

function edgePath(edge) {
  const a = nodeById(edge.fromNode), b = nodeById(edge.toNode);
  if (!a || !b) return null;
  const center = (n) => [n.x + n.width / 2, n.y + n.height / 2];
  // Линия идёт между серединами обращённых друг к другу сторон.
  const side = (n, other) => {
    const [cx, cy] = center(n), [ox, oy] = center(other);
    return Math.abs(ox - cx) / n.width > Math.abs(oy - cy) / n.height
      ? [cx + Math.sign(ox - cx) * n.width / 2, cy, Math.sign(ox - cx), 0]
      : [cx, cy + Math.sign(oy - cy) * n.height / 2, 0, Math.sign(oy - cy)];
  };
  // Сторона, выбранная при протягивании связи, важнее вычисленной.
  const from = sidePoint(a, edge.fromSide) || side(a, b), to = sidePoint(b, edge.toSide) || side(b, a);
  return curve(from, to);
}

function curve([x1, y1, dx1, dy1], [x2, y2, dx2, dy2]) {
  const bend = Math.min(120, Math.hypot(x2 - x1, y2 - y1) / 2);
  return 'M' + x1 + ' ' + y1 + ' C' + (x1 + dx1 * bend) + ' ' + (y1 + dy1 * bend) + ' ' + (x2 + dx2 * bend) + ' ' + (y2 + dy2 * bend) + ' ' + x2 + ' ' + y2;
}

function drawLines() {
  const paths = [];
  for (const e of board.data.edges) {
    const d = edgePath(e);
    if (d) paths.push(svgPath(d, 'edge', e.id), svgPath(d, 'edge-hit', e.id));
  }
  for (const s of board.data['mydia:strokes'] || []) {
    const path = svgPath(strokePath(s.points), 'stroke', s.id);
    path.style.strokeWidth = 3;
    if (colorOf(s.color)) path.style.stroke = colorOf(s.color);
    paths.push(path);
  }
  $('board-lines').replaceChildren(...paths);
}

function drawBoard() {
  // Рамки рисуются под остальными карточками.
  const ordered = [...board.data.nodes].sort((a, b) => (b.type === 'group') - (a.type === 'group'));
  $('board-nodes').replaceChildren(...ordered.map(nodeView));
  drawLines();
  placeWorld();
}

function fitBoard() {
  const nodes = board.data.nodes;
  const box = $('board').getBoundingClientRect();
  if (!nodes.length) { Object.assign(board, { x: box.width / 2, y: box.height / 2, zoom: 1 }); return placeWorld(); }
  const left = Math.min(...nodes.map((n) => n.x)), top = Math.min(...nodes.map((n) => n.y));
  const w = Math.max(...nodes.map((n) => n.x + n.width)) - left, h = Math.max(...nodes.map((n) => n.y + n.height)) - top;
  board.zoom = Math.min(1.2, (box.width - 40) / w, (box.height - 100) / h);
  board.x = (box.width - w * board.zoom) / 2 - left * board.zoom;
  board.y = (box.height - 60 - h * board.zoom) / 2 - top * board.zoom;
  placeWorld();
}

async function openBoard(path) {
  if (board.path) await flushBoard();
  if (state.view !== 'boards') { board.path = path; showView('boards'); }
  document.body.classList.remove('drawer');
  const [file] = await Promise.all([api('/api/file?' + query({ path })), loadTree()]);
  const data = JSON.parse(file.content.trim() || '{}');
  data.nodes ||= [];
  data.edges ||= [];
  Object.assign(board, { path, data, mtime: file.mtime, selected: null, linkFrom: null, dirty: false, bodies: new Map() });
  $('board').hidden = false;
  $('board-title').textContent = titleOf(path);
  $('board-state').textContent = readOnlyBoard() ? 'архив' : '';
  paintModes('canvas');
  setTool('pointer');
  drawBoard();
  fitBoard();
}

views.boards = {
  show: async () => { if (board.data) { board.bodies = new Map(); paintModes('canvas'); drawBoard(); } },
  leave: () => { $('board').querySelectorAll('audio').forEach((a) => a.pause()); safe(flushBoard)(); },
};
