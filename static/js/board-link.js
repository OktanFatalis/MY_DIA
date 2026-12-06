// Связи на холсте: потяните кружок на середине стороны к другому прямоугольнику.
const SIDES = { top: [0.5, 0, 0, -1], right: [1, 0.5, 1, 0], bottom: [0.5, 1, 0, 1], left: [0, 0.5, -1, 0] };

/** Точка на середине стороны и направление от неё наружу. */
function sidePoint(node, side) {
  const s = SIDES[side];
  return s ? [node.x + node.width * s[0], node.y + node.height * s[1], s[2], s[3]] : null;
}

const linkHandles = () => Object.keys(SIDES).map((side) => {
  const dot = el('div', { class: 'link-handle ' + side, title: 'Потяните к другому прямоугольнику' });
  dot.dataset.side = side;
  return dot;
});

function startLink(from, side) {
  board.selected = from;
  $('board').classList.add('linking');
  return { kind: 'connect', from, side };
}

/** Карточка под пальцем (кроме той, откуда тянем) и ближайшая к точке сторона. */
function linkTarget(g, e) {
  const view = document.elementsFromPoint(e.clientX, e.clientY).map((n) => n.closest('.board-node')).find((n) => n && n.dataset.id !== g.from);
  if (!view) return null;
  const node = nodeById(view.dataset.id), at = toWorld(e);
  const distance = (side) => { const [x, y] = sidePoint(node, side); return Math.hypot(x - at.x, y - at.y); };
  return { view, node, side: Object.keys(SIDES).sort((a, b) => distance(a) - distance(b))[0] };
}

function moveLink(g, e) {
  drawLines();
  const target = linkTarget(g, e), at = toWorld(e);
  $('board-nodes').querySelectorAll('.link-target').forEach((n) => n.classList.remove('link-target'));
  target?.view.classList.add('link-target');
  const from = sidePoint(nodeById(g.from), g.side);
  const to = target ? sidePoint(target.node, target.side) : [at.x, at.y, -from[2], -from[3]];
  $('board-lines').append(svgPath(curve(from, to), 'edge linking-line'));
}

function endLink(g, e) {
  $('board').classList.remove('linking');
  const target = e.type === 'pointerup' ? linkTarget(g, e) : null;
  if (target) {
    const same = (x) => x.fromNode === g.from && x.toNode === target.node.id && x.fromSide === g.side && x.toSide === target.side;
    if (!board.data.edges.some(same)) board.data.edges.push({ id: newId(), fromNode: g.from, fromSide: g.side, toNode: target.node.id, toSide: target.side });
    changed();
    navigator.vibrate?.(10);
  }
  drawBoard();
}
