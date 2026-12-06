// Жесты карты: перетаскивание с инерцией, колесо, щипок, двойной щелчок, нажатие.
function mapInput(map) {
  const c = map.canvas, pts = new Map();
  c.style.touchAction = 'none';
  let moved = 0, started = 0, speed = { x: 0, y: 0 }, tick = 0, pinch = null;
  const local = (e) => { const r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const two = () => { const [a, b] = [...pts.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };

  c.addEventListener('pointerdown', (e) => {
    c.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, local(e));
    map.anim = null; map.fling = null;
    if (pts.size === 1) { moved = 0; started = performance.now(); speed = { x: 0, y: 0 }; tick = started; }
    if (pts.size === 2) { const t = two(); pinch = { d: t.d, zoom: map.view.zoom, x: t.x, y: t.y }; }
  });
  c.addEventListener('pointermove', (e) => {
    const prev = pts.get(e.pointerId);
    if (!prev) return;
    const p = local(e);
    pts.set(e.pointerId, p);
    if (pts.size === 1) {
      const dx = p.x - prev.x, dy = p.y - prev.y, now = performance.now(), dt = Math.max(1, now - tick);
      moved += Math.hypot(dx, dy);
      speed = { x: 0.7 * speed.x + 0.3 * dx / dt, y: 0.7 * speed.y + 0.3 * dy / dt };
      tick = now;
      map.panBy(dx, dy);
    } else if (pts.size === 2 && pinch) {
      const t = two(), anchor = map.at(pinch.x, pinch.y);
      map.view.zoom = clampN(pinch.zoom + Math.log2(t.d / pinch.d), 2, map.max);
      const k = map.world;
      map.view.x = anchor.x - (t.x - map.w / 2) / k;
      map.view.y = anchor.y - (t.y - map.h / 2) / k;
      pinch.x = t.x; pinch.y = t.y;
      moved = 99;
      map.clamp(); map.kick();
    }
  });
  const up = (e) => {
    if (!pts.delete(e.pointerId)) return;
    pinch = null;
    if (pts.size) return;
    const tap = moved < 6 && performance.now() - started < 450 && e.type === 'pointerup';
    if (tap) {
      const p = local(e), m = map.at(p.x, p.y), geo = fromMerc(m.x, m.y);
      map.onTap?.({ ...geo, x: p.x, y: p.y });
    } else if (Math.hypot(speed.x, speed.y) > 0.05 && performance.now() - tick < 80) {
      map.fling = { vx: speed.x, vy: speed.y };
      map.kick();
    }
    map.onMoveEnd?.();
  };
  c.addEventListener('pointerup', up);
  c.addEventListener('pointercancel', up);
  c.addEventListener('wheel', (e) => {
    e.preventDefault();
    const p = local(e), unit = e.deltaMode === 1 ? 32 : 1;
    map.zoomAt(map.zoomTarget() - e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.004), p.x, p.y);
  }, { passive: false });
  c.addEventListener('dblclick', (e) => { const p = local(e); map.zoomAt(map.zoomTarget() + 1, p.x, p.y); });
}
