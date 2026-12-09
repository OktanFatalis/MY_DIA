// Холст в чате: карточка с миниатюрой (прямоугольники и связи) — нажатие открывает холст.
const BOARD_SVG = 'http://www.w3.org/2000/svg';
const CANVAS_COLORS = { 1: '#e5484d', 2: '#f76b15', 3: '#ffc53d', 4: '#46a758', 5: '#0090ff', 6: '#8e4ec6' };
const boardSvgEl = (tag, attrs) => { const n = document.createElementNS(BOARD_SVG, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };

async function paintBoardPreview(svg, path) {
  const data = JSON.parse((await api('/api/file?' + query({ path }))).content || '{}');
  const nodes = data.nodes || [];
  if (!nodes.length) { svg.append(boardSvgEl('text', { x: 50, y: 52, 'text-anchor': 'middle', 'font-size': 7, fill: 'currentColor', opacity: .5 })); svg.lastChild.textContent = 'Пустой холст'; return; }
  const minX = Math.min(...nodes.map((n) => n.x)), minY = Math.min(...nodes.map((n) => n.y));
  const maxX = Math.max(...nodes.map((n) => n.x + n.width)), maxY = Math.max(...nodes.map((n) => n.y + n.height));
  const pad = 40;
  svg.setAttribute('viewBox', [minX - pad, minY - pad, maxX - minX + pad * 2, maxY - minY + pad * 2].join(' '));
  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
  for (const e of data.edges || []) {
    const a = byId[e.fromNode], b = byId[e.toNode];
    if (a && b) svg.append(boardSvgEl('line', { x1: a.x + a.width / 2, y1: a.y + a.height / 2, x2: b.x + b.width / 2, y2: b.y + b.height / 2, stroke: 'currentColor', 'stroke-opacity': .45, 'stroke-width': 4 }));
  }
  for (const n of nodes) {
    const color = CANVAS_COLORS[n.color] || 'var(--accent)';
    svg.append(boardSvgEl('rect', { x: n.x, y: n.y, width: n.width, height: n.height, rx: 14, fill: color, 'fill-opacity': .22, stroke: color, 'stroke-width': 4 }));
    const label = (n.text || (n.file || '').split('/').pop() || '').replace(/[#*_>`]/g, '').split('\n').find((l) => l.trim()) || '';
    if (label) { const t = boardSvgEl('text', { x: n.x + 16, y: n.y + 38, 'font-size': 26, fill: 'currentColor' }); t.textContent = label.slice(0, Math.max(4, Math.floor(n.width / 15))); svg.append(t); }
  }
}

function boardCard(path) {
  const svg = boardSvgEl('svg', { class: 'board-preview', viewBox: '0 0 100 100', preserveAspectRatio: 'xMidYMid meet' });
  paintBoardPreview(svg, path).catch(() => {});
  return el('button', { type: 'button', class: 'board-card', title: 'Открыть холст', onclick: safe(() => openBoard(path)) }, svg,
    el('span', { class: 'board-card-title' }, icon('board'), el('span', {}, titleOf(path))));
}

/** Холст в чат: новый (в папке чата) или уже существующий. */
async function pickCanvas() {
  await loadTree();
  let pick = () => {};
  const chosen = new Promise((r) => { pick = (p) => { r(p); $('canvas-pick')?.close(); }; });
  const make = async () => {
    const dir = isRoom(chat.path) ? roomDir(chat.path) + '/files' : 'notes/Холсты';
    const path = dir + '/Холст ' + timeName() + '.canvas';
    await api('/api/file', { method: 'PUT', json: { path, content: JSON.stringify({ nodes: [], edges: [] }), create: true } });
    await loadTree();
    pick(path);
  };
  const boards = files.entries.filter((e) => !e.dir && e.path.endsWith('.canvas')).sort((a, b) => b.mtime - a.mtime);
  const page = tgPage({ id: 'canvas-pick', title: 'Холст в чат', body: [tgSection('', tgRow({ icon: 'plus', title: 'Новый холст', sub: isRoom(chat.path) ? 'в папке этого чата' : 'в заметках', id: 'canvas-new', onclick: make })),
    tgSection('Холсты', boards.length ? boards.map((e) => tgRow({ icon: 'board', title: titleOf(e.path), sub: e.path, onclick: () => pick(e.path) })) : el('p', { class: 'tg-hint' }, 'Холстов пока нет'))] });
  const path = await Promise.race([chosen, page.then(() => null)]);
  if (!path) return;
  const embedLine = '![[' + path + ']]';
  if (isRoom(chat.path) && roomKind(chat.path) === 'notes') return postText(embedLine);
  const input = $('chat-input');
  input.value = (input.value.trim() ? input.value.trimEnd() + '\n' : '') + embedLine;
  grow();
}
