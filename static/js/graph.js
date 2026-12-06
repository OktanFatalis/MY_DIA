// Граф связей [[…]]: простая силовая раскладка на canvas.
const graph = { nodes: [], edges: [], frame: 0, zoom: 1, x: 0, y: 0, angle: 0, heat: 0, drag: null, moved: false };
const COLORS = { notes: '#8ab4f8', archive: '#9aa3b2', chats: '#81c995' };

function hideGraph() {
  cancelAnimationFrame(graph.frame);
  $('graph').hidden = $('graph-tools').hidden = true;
  window.syncHome?.();
}

/** Приближает или отдаляет, оставляя точку под курсором (или центр) на месте. */
function zoomGraph(factor, clientX, clientY) {
  const box = $('graph').getBoundingClientRect();
  const x = clientX === undefined ? 0 : clientX - box.left - box.width / 2;
  const y = clientY === undefined ? 0 : clientY - box.top - box.height / 2;
  const zoom = Math.max(0.05, Math.min(5, graph.zoom * factor));
  graph.x = x - (x - graph.x) * zoom / graph.zoom;
  graph.y = y - (y - graph.y) * zoom / graph.zoom;
  graph.zoom = zoom;
  $('graph-zoom').textContent = Math.round(zoom * 100) + '%';
}

/** Точка графа в экранных координатах относительно центра холста (без сдвига). */
const turned = (p, angle = graph.angle) => ({ x: p.x * Math.cos(angle) - p.y * Math.sin(angle), y: p.x * Math.sin(angle) + p.y * Math.cos(angle) });

/** Поворот вокруг точки экрана (или центра). */
function rotateGraph(delta, clientX, clientY) {
  const box = $('graph').getBoundingClientRect();
  const x = clientX === undefined ? 0 : clientX - box.left - box.width / 2;
  const y = clientY === undefined ? 0 : clientY - box.top - box.height / 2;
  const from = turned({ x: graph.x - x, y: graph.y - y }, delta);
  Object.assign(graph, { x: x + from.x, y: y + from.y, angle: graph.angle + delta });
}

function fitGraph() {
  if (!graph.nodes.length) return;
  const points = graph.nodes.map((n) => turned(n));
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const canvas = $('graph');
  graph.zoom = Math.max(0.05, Math.min(1.5, (canvas.clientWidth - 60) / Math.max(1, right - left), (canvas.clientHeight - 110) / Math.max(1, bottom - top)));
  graph.x = -(left + right) / 2 * graph.zoom;
  graph.y = -(top + bottom) / 2 * graph.zoom;
  zoomGraph(1);
}

async function showGraph() {
  if (state.view !== 'files') showView('files');
  document.body.classList.remove('drawer');
  await flushSave();
  closeFile();
  const data = await api('/api/graph');
  const radius = 30 * Math.sqrt(data.nodes.length + 1);
  graph.nodes = data.nodes.map((n, i) => ({ ...n, x: Math.cos(i * 2.4) * radius * Math.sqrt((i + 1) / data.nodes.length), y: Math.sin(i * 2.4) * radius * Math.sqrt((i + 1) / data.nodes.length), vx: 0, vy: 0, degree: 0 }));
  graph.edges = data.edges.map(([a, b]) => [graph.nodes[a], graph.nodes[b]]);
  graph.edges.forEach(([a, b]) => { a.degree++; b.degree++; });
  Object.assign(graph, { zoom: 1, x: 0, y: 0, angle: 0, heat: 1 });
  $('file-empty').hidden = true;
  $('graph').hidden = $('graph-tools').hidden = false;
  window.syncHome?.();
  zoomGraph(1);
  $('file-title').textContent = 'Граф: ' + data.nodes.length + ' заметок, ' + data.edges.length + ' связей';
  cancelAnimationFrame(graph.frame);
  tick();
}

function simulate() {
  const n = graph.nodes;
  // Отталкивание считаем для каждой пары — для очень больших баз раскладку не двигаем.
  if (n.length > 1500) return;
  for (let i = 0; i < n.length; i++) {
    for (let j = i + 1; j < n.length; j++) {
      const dx = n[i].x - n[j].x, dy = n[i].y - n[j].y;
      const d2 = Math.max(dx * dx + dy * dy, 25);
      if (d2 > 90000) continue;
      const f = 900 / d2;
      n[i].vx += dx * f; n[i].vy += dy * f; n[j].vx -= dx * f; n[j].vy -= dy * f;
    }
  }
  for (const [a, b] of graph.edges) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const d = Math.hypot(dx, dy) || 1;
    const f = (d - 90) * 0.01 / d;
    a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
  }
  for (const p of n) {
    p.vx -= p.x * 0.002; p.vy -= p.y * 0.002;
    if (p !== graph.drag) { p.x += Math.max(-15, Math.min(15, p.vx)) * graph.heat; p.y += Math.max(-15, Math.min(15, p.vy)) * graph.heat; }
    p.vx *= 0.6; p.vy *= 0.6;
  }
  graph.heat *= 0.995;
}

function draw() {
  const canvas = $('graph');
  const w = canvas.clientWidth, h = canvas.clientHeight, dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const c = canvas.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  c.translate(w / 2 + graph.x, h / 2 + graph.y);
  c.rotate(graph.angle);
  c.scale(graph.zoom, graph.zoom);
  c.strokeStyle = '#8d96a655';
  c.beginPath();
  for (const [a, b] of graph.edges) { c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); }
  c.stroke();
  const color = getComputedStyle(document.body).color;
  c.font = '11px system-ui';
  c.textAlign = 'center';
  for (const p of graph.nodes) {
    const r = 4 + Math.min(p.degree, 12);
    c.fillStyle = COLORS[p.base];
    c.beginPath(); c.arc(p.x, p.y, r, 0, Math.PI * 2); c.fill();
    if ((graph.zoom > 0.8 && (graph.nodes.length < 200 || p.degree > 1)) || (graph.zoom > 0.35 && graph.nodes.length < 60)) {
      // Подписи остаются горизонтальными при повороте графа.
      c.save(); c.translate(p.x, p.y); c.rotate(-graph.angle); c.fillStyle = color; c.fillText(p.title.slice(0, 28), 0, r + 12); c.restore();
    }
  }
}

function tick() {
  if ($('graph').hidden || state.view !== 'files') return;
  if (graph.heat > 0.02) simulate();
  draw();
  graph.frame = requestAnimationFrame(tick);
}

function initGraph() { initGraphInput(); }
