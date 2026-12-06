// Граф под рукой: тянуть — двигать, два пальца — масштаб и поворот, правая кнопка или Shift — поворот.
const graphTouch = { pointers: new Map(), gesture: null, timer: null };

const centered = (e) => { const box = $('graph').getBoundingClientRect(); return { x: e.clientX - box.left - box.width / 2, y: e.clientY - box.top - box.height / 2 }; };

function graphPoint(e) {
  const p = centered(e);
  const back = turned({ x: p.x - graph.x, y: p.y - graph.y }, -graph.angle);
  return { x: back.x / graph.zoom, y: back.y / graph.zoom };
}

/** Заметка под курсором: только само кружочек с небольшим запасом, иначе в густом графе нечего тянуть. */
function graphHit(e) {
  const p = graphPoint(e), spare = e.pointerType === 'touch' ? 14 : 4;
  let best = null, near = Infinity;
  for (const n of graph.nodes) {
    const d = Math.hypot(n.x - p.x, n.y - p.y) * graph.zoom;
    if (d < (4 + Math.min(n.degree, 12)) * graph.zoom + spare && d < near) { best = n; near = d; }
  }
  return best;
}

const pairOf = () => {
  const [a, b] = [...graphTouch.pointers.values()];
  return { span: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), angle: Math.atan2(b.clientY - a.clientY, b.clientX - a.clientX), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
};

function graphDown(e) {
  const canvas = $('graph');
  canvas.setPointerCapture(e.pointerId);
  graphTouch.pointers.set(e.pointerId, e);
  clearTimeout(graphTouch.timer);
  if (graphTouch.pointers.size > 1) { graphTouch.gesture = { kind: 'pinch', moved: true, ...pairOf() }; graph.drag = null; return; }
  const node = graphHit(e), turn = e.button === 2 || e.shiftKey;
  const gesture = graphTouch.gesture = { kind: turn ? 'turn' : 'pan', node, moved: false, x: e.clientX, y: e.clientY };
  if (!node || turn || e.button === 1) return;
  const grab = () => { gesture.kind = 'node'; graph.drag = node; };
  // Мышью кружок тянется сразу; пальцем — после удержания, чтобы обычный жест всегда двигал граф.
  if (e.pointerType !== 'touch') grab();
  else graphTouch.timer = setTimeout(() => { if (!gesture.moved) { navigator.vibrate?.(12); grab(); } }, 380);
}

function graphMove(e) {
  const g = graphTouch.gesture;
  if (!g || !graphTouch.pointers.has(e.pointerId)) return;
  graphTouch.pointers.set(e.pointerId, e);
  if (g.kind === 'pinch') {
    if (graphTouch.pointers.size < 2) return;
    const now = pairOf();
    graph.x += now.x - g.x;
    graph.y += now.y - g.y;
    if (g.span) zoomGraph(now.span / g.span, now.x, now.y);
    rotateGraph(Math.atan2(Math.sin(now.angle - g.angle), Math.cos(now.angle - g.angle)), now.x, now.y);
    Object.assign(g, now);
    return;
  }
  const dx = e.clientX - g.x, dy = e.clientY - g.y;
  if (!g.moved && Math.hypot(dx, dy) < (e.pointerType === 'touch' ? 8 : 3)) return;
  g.moved = true;
  clearTimeout(graphTouch.timer);
  if (g.kind === 'node') { Object.assign(graph.drag, graphPoint(e)); graph.heat = Math.max(graph.heat, 0.3); }
  else if (g.kind === 'turn') {
    const box = $('graph').getBoundingClientRect(), cx = box.left + box.width / 2, cy = box.top + box.height / 2;
    const delta = Math.atan2(e.clientY - cy, e.clientX - cx) - Math.atan2(g.y - cy, g.x - cx);
    rotateGraph(Math.atan2(Math.sin(delta), Math.cos(delta)));
  } else { graph.x += dx; graph.y += dy; }
  g.x = e.clientX;
  g.y = e.clientY;
}

function graphUp(e) {
  clearTimeout(graphTouch.timer);
  const g = graphTouch.gesture;
  graphTouch.pointers.delete(e.pointerId);
  graph.drag = null;
  // Второй палец остался на экране — продолжаем им двигать, не открывая заметку.
  const left = [...graphTouch.pointers.values()][0];
  graphTouch.gesture = left ? { kind: 'pan', moved: true, x: left.clientX, y: left.clientY } : null;
  if (e.type === 'pointerup' && !left && g?.node && !g.moved && e.button === 0) safe(openFile)(g.node.path);
}

function initGraphInput() {
  const canvas = $('graph');
  canvas.addEventListener('pointerdown', graphDown);
  canvas.addEventListener('pointermove', graphMove);
  canvas.addEventListener('pointerup', graphUp);
  canvas.addEventListener('pointercancel', graphUp);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoomGraph(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) / 400), e.clientX, e.clientY);
  }, { passive: false });
  document.addEventListener('keydown', (e) => {
    if (state.view !== 'files' || canvas.hidden || e.target.matches('input, textarea')) return;
    const step = { ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40] }[e.key];
    if (!step) return;
    e.preventDefault();
    graph.x += step[0];
    graph.y += step[1];
  });
  $('graph-tools').append(iconButton('zoomOut', 'Отдалить', () => zoomGraph(1 / 1.35), { id: 'graph-zoom-out' }),
    el('span', { id: 'graph-zoom' }, '100%'),
    iconButton('plus', 'Приблизить', () => zoomGraph(1.35), { id: 'graph-zoom-in' }),
    iconButton('rotate', 'Повернуть', () => rotateGraph(Math.PI / 8), { id: 'graph-rotate' }),
    iconButton('fit', 'Показать всё', fitGraph, { id: 'graph-fit' }));
  $('graph-button').addEventListener('click', safe(showGraph));
}
