// Слои карты: метки с пульсом, точка «я здесь» с кругом точности, маршрут с бегущим огнём.
const MARKER_COLOR = '#1e96eb';
const bounce = (t) => {
  if (t < 1 / 2.75) return 7.5625 * t * t;
  if (t < 2 / 2.75) return 7.5625 * (t -= 1.5 / 2.75) * t + 0.75;
  if (t < 2.5 / 2.75) return 7.5625 * (t -= 2.25 / 2.75) * t + 0.9375;
  return 7.5625 * (t -= 2.625 / 2.75) * t + 0.984375;
};

GeoMap.prototype.addMarker = function (marker) {
  const m = { color: MARKER_COLOR, born: performance.now(), ...marker };
  this.markers.push(m);
  this.kick();
  return m;
};
GeoMap.prototype.clearMarkers = function (kind) {
  this.markers = kind ? this.markers.filter((m) => m.kind !== kind) : [];
  this.kick();
};

/** coords — [{lat, lon}]. Линия появляется постепенно; setPath потом дополняет её без повторного появления. */
GeoMap.prototype.addPath = function (coords, options = {}) {
  const p = { color: MARKER_COLOR, born: performance.now(), dur: 1600, head: false, ...options };
  this.setPath(p, coords);
  this.paths.push(p);
  this.kick();
  return p;
};
GeoMap.prototype.setPath = function (p, coords) {
  p.pts = coords.map((c) => toMerc(c.lat, c.lon));
  p.cum = [0];
  for (let i = 1; i < p.pts.length; i++) p.cum.push(p.cum[i - 1] + Math.hypot(p.pts[i].x - p.pts[i - 1].x, p.pts[i].y - p.pts[i - 1].y));
  p.total = p.cum[p.cum.length - 1] || 0;
  this.kick();
};

function drawPin(ctx, x, y, color, now, born) {
  const t = clampN((now - born) / 700, 0, 1), lift = (1 - bounce(t)) * 90;
  ctx.save();
  ctx.translate(x, y - lift);
  ctx.globalAlpha = Math.min(1, t * 4);
  ctx.shadowColor = '#0006'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 3;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(-5, -9, -14, -15, -14, -26);
  ctx.arc(0, -26, 14, Math.PI, 0);
  ctx.bezierCurveTo(14, -15, 5, -9, 0, 0);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(0, -26, 5.5, 0, 7); ctx.fill();
  ctx.restore();
  return t < 1;
}

function drawLabel(ctx, text, x, y, dark) {
  ctx.font = '600 12px system-ui, sans-serif';
  const w = Math.min(ctx.measureText(text).width, 200) + 16;
  ctx.fillStyle = dark ? '#000c' : '#fffe';
  ctx.beginPath(); ctx.roundRect(x - w / 2, y - 24, w, 22, 11); ctx.fill();
  ctx.fillStyle = dark ? '#fff' : '#1f1f21';
  ctx.textAlign = 'center';
  ctx.fillText(text.length > 28 ? text.slice(0, 27) + '…' : text, x, y - 9);
}

function drawMarker(map, ctx, m, now) {
  const p = map.project(m.lat, m.lon);
  if (p.x < -60 || p.y < -80 || p.x > map.w + 60 || p.y > map.h + 60) return false;
  const phase = ((now - m.born) % 1800) / 1800;
  ctx.strokeStyle = m.color;
  ctx.lineWidth = 2;
  ctx.globalAlpha = (1 - phase) * 0.55;
  ctx.beginPath(); ctx.arc(p.x, p.y, 6 + phase * 30, 0, 7); ctx.stroke();
  ctx.globalAlpha = 1;
  if (m.kind === 'me') {
    const r = (m.acc || 0) / (156543.03 * Math.cos(m.lat * Math.PI / 180) / 2 ** map.view.zoom);
    if (r > 8) { ctx.fillStyle = m.color + '22'; ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7); ctx.fill(); }
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(p.x, p.y, 9, 0, 7); ctx.fill();
    ctx.fillStyle = m.color; ctx.beginPath(); ctx.arc(p.x, p.y, 6.5, 0, 7); ctx.fill();
    return true;
  }
  drawPin(ctx, p.x, p.y, m.color, now, m.born);
  ctx.textAlign = 'start';
  if (m.label) drawLabel(ctx, m.label, p.x, p.y - 42, map.style === 'dark');
  return true;
}

function drawPath(map, ctx, p, now) {
  if (p.pts.length < 2) return false;
  const progress = easeInOut(clampN((now - p.born) / p.dur, 0, 1)), limit = p.total * progress;
  const line = [];
  for (let i = 0; i < p.pts.length; i++) {
    let { x, y } = p.pts[i];
    if (p.cum[i] > limit) {
      const a = p.pts[i - 1], f = (limit - p.cum[i - 1]) / (p.cum[i] - p.cum[i - 1] || 1);
      x = lerp(a.x, x, f); y = lerp(a.y, y, f);
      line.push(map.screen(x, y));
      break;
    }
    const s = map.screen(x, y), prev = line[line.length - 1];
    if (!prev || Math.hypot(s.x - prev.x, s.y - prev.y) > 1.2 || i === p.pts.length - 1) line.push(s);
  }
  const stroke = (width, style, dash = []) => {
    ctx.beginPath();
    line.forEach((s, i) => (i ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y)));
    ctx.setLineDash(dash); ctx.lineWidth = width; ctx.strokeStyle = style; ctx.stroke();
  };
  ctx.lineJoin = ctx.lineCap = 'round';
  stroke(11, p.color + '30');
  stroke(4, p.color);
  ctx.lineDashOffset = -(now / 30) % 20;
  stroke(1.6, '#ffffffcc', [3, 17]);
  ctx.setLineDash([]);
  const start = line[0], head = line[line.length - 1];
  ctx.fillStyle = '#2ebd6b'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.arc(start.x, start.y, 6, 0, 7); ctx.fill(); ctx.stroke();
  const phase = (now % 1500) / 1500;
  ctx.fillStyle = p.head ? '#eb4335' : p.color;
  if (p.head) { ctx.globalAlpha = 1 - phase; ctx.beginPath(); ctx.arc(head.x, head.y, 7 + phase * 16, 0, 7); ctx.fill(); ctx.globalAlpha = 1; }
  ctx.beginPath(); ctx.arc(head.x, head.y, 6, 0, 7); ctx.fill(); ctx.stroke();
  return true;
}

/** Рисует слои поверх тайлов; true — нужна ещё одна кадр-анимация. */
function drawLayers(map, ctx, now) {
  let busy = false;
  for (const p of map.paths) busy = drawPath(map, ctx, p, now) || busy;
  for (const m of map.markers) busy = drawMarker(map, ctx, m, now) || busy;
  ctx.textAlign = 'start';
  return busy;
}
