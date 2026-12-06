// Карта на canvas: тайлы из кэша ноды, плавный масштаб, полёт, инерция. Слои — map-layers.js, жесты — map-input.js.
const TILE = 256;
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const easeOut = (t) => 1 - Math.pow(1 - t, 3);
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const toMerc = (lat, lon) => {
  const s = Math.sin(clampN(lat, -85.05, 85.05) * Math.PI / 180);
  return { x: (lon + 180) / 360, y: 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI) };
};
const fromMerc = (x, y) => ({ lon: x * 360 - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI });
const mapStyle = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
let mapSettings = null;
const mapConfig = async () => (mapSettings ||= await api('/api/map'));

class GeoMap {
  constructor(host, { lat = 55.75, lon = 37.62, zoom = 12, interactive = true } = {}) {
    this.host = host;
    host.geoMap = this;
    this.interactive = interactive;
    this.style = mapStyle();
    this.canvas = el('canvas', { class: 'geomap-canvas' });
    this.attr = el('div', { class: 'geomap-attr' });
    host.classList.add('geomap', 'geomap-' + this.style);
    host.append(this.canvas, this.attr);
    this.max = 19;
    mapConfig().then((c) => { this.attr.textContent = c.attribution; this.max = c.max_zoom; }).catch(() => {});
    const m = toMerc(lat, lon);
    this.view = { x: m.x, y: m.y, zoom };
    this.tiles = new Map();
    this.markers = [];
    this.paths = [];
    this.w = this.h = 0;
    this.last = 0;
    this.visible = true;
    this.ctx = this.canvas.getContext('2d');
    this.resizer = new ResizeObserver(() => this.resize());
    this.resizer.observe(host);
    this.watcher = new IntersectionObserver(([e]) => { this.visible = e.isIntersecting; this.kick(); });
    this.watcher.observe(host);
    if (interactive) mapInput(this);
    this.resize();
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = w; this.h = h;
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    if (this.pendingFit) { const [points, pad] = this.pendingFit; this.pendingFit = null; this.fit(points, pad, true); }
    this.kick();
  }

  kick() {
    if (!this.raf && this.w && this.visible && !document.hidden && !this.gone) this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  destroy() {
    this.gone = true;
    cancelAnimationFrame(this.raf);
    this.resizer.disconnect();
    this.watcher.disconnect();
    this.canvas.remove();
  }

  get world() { return TILE * 2 ** this.view.zoom; }

  /** Точка карты (0..1) под пикселем экрана. */
  at(px, py) { return { x: this.view.x + (px - this.w / 2) / this.world, y: this.view.y + (py - this.h / 2) / this.world }; }
  project(lat, lon) { const m = toMerc(lat, lon); return this.screen(m.x, m.y); }
  screen(x, y) { const k = this.world; return { x: (x - this.view.x) * k + this.w / 2, y: (y - this.view.y) * k + this.h / 2 }; }
  panBy(dx, dy) { this.view.x -= dx / this.world; this.view.y -= dy / this.world; this.clamp(); this.kick(); }

  clamp() {
    const v = this.view;
    v.zoom = clampN(v.zoom, 2, this.max);
    v.y = clampN(v.y, 0, 1);
    v.x = ((v.x % 1) + 1) % 1;
  }

  /** Масштаб с плавной анимацией так, чтобы точка под (px, py) осталась на месте. */
  zoomAt(zoom, px = this.w / 2, py = this.h / 2) {
    const a = this.at(px, py);
    this.anim = { kind: 'zoom', z0: this.view.zoom, z1: clampN(zoom, 2, this.max), ax: a.x, ay: a.y, px, py, t0: performance.now(), dur: 300, ease: easeOut };
    this.fling = null;
    this.kick();
  }
  zoomTarget() { return this.anim?.kind === 'zoom' ? this.anim.z1 : this.view.zoom; }

  /** Полёт: на большом расстоянии камера сначала отъезжает, потом приближается. */
  flyTo(lat, lon, zoom = this.view.zoom, instant = false) {
    const m = toMerc(lat, lon);
    zoom = clampN(zoom, 2, this.max);
    if (instant || !this.w) { this.view = { x: m.x, y: m.y, zoom }; this.anim = null; return this.kick(); }
    const px = Math.hypot(m.x - this.view.x, m.y - this.view.y) * TILE * 2 ** Math.min(this.view.zoom, zoom);
    const bump = clampN(Math.log2(px / Math.max(this.w, this.h) + 1) * 1.1, 0, 5);
    this.anim = { kind: 'fly', x0: this.view.x, y0: this.view.y, z0: this.view.zoom, x1: m.x, y1: m.y, z1: zoom, bump, t0: performance.now(), dur: 700 + bump * 260, ease: easeInOut };
    this.fling = null;
    this.kick();
  }

  /** Показать все точки сразу. */
  fit(points, pad = 56, instant = false) {
    if (!points.length) return;
    if (!this.w) { this.pendingFit = [points, pad]; return; }
    const ms = points.map((p) => toMerc(p.lat, p.lon));
    const xs = ms.map((m) => m.x), ys = ms.map((m) => m.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const span = Math.max((x1 - x0) * TILE / Math.max(1, this.w - pad * 2), (y1 - y0) * TILE / Math.max(1, this.h - pad * 2));
    const zoom = span > 0 ? Math.min(Math.log2(1 / span), 17) : 15;
    const c = fromMerc((x0 + x1) / 2, (y0 + y1) / 2);
    this.flyTo(c.lat, c.lon, zoom, instant);
  }

  step(now) {
    const v = this.view, a = this.anim;
    if (a) {
      const p = clampN((now - a.t0) / a.dur, 0, 1), e = a.ease(p);
      if (a.kind === 'zoom') {
        v.zoom = lerp(a.z0, a.z1, e);
        const k = this.world;
        v.x = a.ax - (a.px - this.w / 2) / k;
        v.y = a.ay - (a.py - this.h / 2) / k;
      } else {
        v.x = lerp(a.x0, a.x1, e); v.y = lerp(a.y0, a.y1, e);
        v.zoom = lerp(a.z0, a.z1, e) - a.bump * Math.sin(Math.PI * e);
      }
      if (p >= 1) { if (a.kind === 'fly') v.zoom = a.z1; this.anim = null; }
    }
    const f = this.fling;
    if (f) {
      const dt = Math.min(now - (this.last || now), 50);
      this.panBy(f.vx * dt, f.vy * dt);
      f.vx *= Math.pow(0.93, dt / 16); f.vy *= Math.pow(0.93, dt / 16);
      if (Math.hypot(f.vx, f.vy) < 0.02) this.fling = null;
    }
    this.clamp();
  }

  tile(z, x, y) {
    const n = 2 ** z;
    if (y < 0 || y >= n) return null;
    const key = z + '/' + (((x % n) + n) % n) + '/' + y;
    let t = this.tiles.get(key);
    if (!t) {
      t = { img: new Image(), ok: false, at: 0, fail: 0 };
      t.img.onload = () => { t.ok = true; t.at = performance.now(); this.kick(); };
      t.img.onerror = () => { t.fail = performance.now(); };
      t.img.src = '/api/tile/' + key;
      this.tiles.set(key, t);
      if (this.tiles.size > 500) [...this.tiles.keys()].slice(0, 150).forEach((k) => this.tiles.delete(k));
    } else if (t.fail && performance.now() - t.fail > 6000) {
      t.fail = 0;
      t.img.src = '/api/tile/' + key + '?r=' + Math.random().toString(36).slice(2);
    }
    return t;
  }

  /** Пока тайл не пришёл, показываем кусок тайла помельче. */
  coarse(ctx, z, tx, ty, dx, dy, size) {
    for (let d = 1; d <= 3 && z - d >= 0; d++) {
      const t = this.tile(z - d, Math.floor(tx / 2 ** d), Math.floor(ty / 2 ** d));
      if (!t?.ok) continue;
      const part = TILE / 2 ** d;
      ctx.drawImage(t.img, (((tx % 2 ** d) + 2 ** d) % 2 ** d) * part, (((ty % 2 ** d) + 2 ** d) % 2 ** d) * part, part, part, dx, dy, size, size);
      return;
    }
  }

  draw(now) {
    const ctx = this.ctx, { w, h } = this, v = this.view;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = this.style === 'dark' ? '#14161a' : '#e9ebee';
    // Тёмная тема: те же тайлы, перекрашенные при рисовании.
    const tint = this.style === 'dark' ? 'invert(1) hue-rotate(180deg) brightness(0.82) contrast(0.92) saturate(0.7)' : 'none';
    ctx.fillRect(0, 0, w, h);
    const z = clampN(Math.floor(v.zoom + 1e-6), 0, this.max), size = TILE * 2 ** (v.zoom - z), k = this.world;
    const left = v.x * k - w / 2, top = v.y * k - h / 2;
    let busy = false;
    ctx.filter = tint;
    for (let ty = Math.floor(top / size); ty <= Math.floor((top + h) / size); ty++) {
      for (let tx = Math.floor(left / size); tx <= Math.floor((left + w) / size); tx++) {
        const dx = tx * size - left, dy = ty * size - top;
        const t = this.tile(z, tx, ty);
        if (!t) continue;
        const alpha = t.ok ? clampN((now - t.at) / 260, 0, 1) : 0;
        if (alpha < 1) { this.coarse(ctx, z, tx, ty, dx, dy, size + 0.5); busy = busy || (!t.ok && !t.fail) || t.ok; }
        if (t.ok) { ctx.globalAlpha = alpha; ctx.drawImage(t.img, dx, dy, size + 0.5, size + 0.5); ctx.globalAlpha = 1; }
      }
    }
    ctx.filter = 'none';
    return drawLayers(this, ctx, now) || busy;
  }

  frame(now) {
    this.raf = 0;
    if (this.gone) return;
    if (this.seen && !this.host.isConnected) return this.destroy();
    this.seen = this.host.isConnected;
    // Маленькие карты в заметке рисуются реже, пока их не трогают.
    if (!this.interactive && !this.anim && now - this.last < 33) return this.kick();
    this.step(now);
    const busy = this.draw(now) || this.anim || this.fling;
    this.last = now;
    if (busy) this.kick();
  }
}
