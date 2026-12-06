// Карта в заметке (метка и маршрут) и на весь экран.
const mapButton = (name, label, fn, id) => el('button', { type: 'button', class: 'map-btn', id, title: label, 'aria-label': label, onclick: safe(fn) }, icon(name));
const trackTitle = (path) => nameOf(path).replace(/\.geojson$/i, '');

/** Число плавно «набегает» до значения. */
function countUp(node, to, format, ms = 900) {
  const t0 = performance.now();
  const tick = (now) => {
    const p = clampN((now - t0) / ms, 0, 1);
    node.textContent = format(to * easeOut(p));
    if (p < 1 && node.isConnected) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

const stat = (label, id) => el('div', { class: 'map-stat' }, el('strong', { id }, '—'), el('span', {}, label));

/** Карточка внутри заметки: маленькая живая карта; нажатие открывает её на весь экран. */
function liveCard(kind, spec, caption, start) {
  const host = el('div', { class: 'geo-map' });
  const card = el('div', { class: 'geo-card clickable', tabIndex: 0, title: 'Открыть карту' }, host, caption);
  const open = () => safe(openMapSheet)(spec);
  card.addEventListener('click', open);
  card.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
  const watcher = new IntersectionObserver(async ([e]) => {
    if (!e.isIntersecting) return;
    watcher.disconnect();
    try { await mapConfig(); await start(host); } catch (err) { host.replaceChildren(el('div', { class: 'hint geo-error' }, 'Карта не открылась: ' + err.message)); }
  });
  watcher.observe(card);
  card.dataset.kind = kind;
  return card;
}

function geoCard(place) {
  const caption = el('div', { class: 'geo-caption' }, icon('pin'), el('strong', {}, place.label || 'Точка на карте'), el('span', { class: 'geo-coords' }, fmtCoords(place.lat, place.lon)));
  return liveCard('place', { place }, caption, async (host) => {
    const map = new GeoMap(host, { lat: place.lat, lon: place.lon, zoom: 3, interactive: false });
    map.addMarker({ lat: place.lat, lon: place.lon, label: place.label });
    setTimeout(() => map.flyTo(place.lat, place.lon, 15), 250);
  });
}

function trackCard(path) {
  const meta = el('span', { class: 'geo-coords' }, 'загружается…');
  const caption = el('div', { class: 'geo-caption' }, icon('route'), el('strong', {}, trackTitle(path)), meta);
  return liveCard('track', { track: path }, caption, async (host) => {
    const track = await loadTrack(path);
    if (track.points.length < 2) { meta.textContent = 'точек пока мало'; return; }
    const first = track.points[0];
    const map = new GeoMap(host, { lat: first.lat, lon: first.lon, zoom: 3, interactive: false });
    map.addPath(track.points);
    setTimeout(() => map.fit(track.points, 40), 250);
    meta.textContent = fmtDistance(track.meters) + (track.span ? ' · ' + fmtDuration(track.span) : '');
  });
}

async function openMapSheet(spec) {
  const host = el('div', { class: 'map-full' });
  const info = el('div', { class: 'map-info glass' });
  const here = { marker: null };
  let map = null, stop = () => {};
  const controls = el('div', { class: 'map-controls' },
    mapButton('plus', 'Приблизить', () => map.zoomAt(map.zoomTarget() + 1), 'map-zoom-in'),
    mapButton('minus', 'Отдалить', () => map.zoomAt(map.zoomTarget() - 1), 'map-zoom-out'),
    mapButton('locate', 'Где я', async () => {
      const p = await currentPosition();
      map.clearMarkers('me');
      map.addMarker({ kind: 'me', lat: p.lat, lon: p.lon, acc: p.acc });
      map.flyTo(p.lat, p.lon, Math.max(map.view.zoom, 16));
    }, 'map-locate'));
  const title = spec.live ? 'Идёт запись маршрута' : spec.track ? trackTitle(spec.track) : spec.place.label || 'Точка на карте';
  const view = sheet('map-sheet', spec.place ? 'pin' : 'route', title, el('div', { class: 'map-sheet-body' }, host, controls, info), () => { stop(); map?.destroy(); });
  await mapConfig();
  const start = spec.place || { lat: 55.75, lon: 37.62 };
  map = new GeoMap(host, { lat: start.lat, lon: start.lon, zoom: 3 });
  if (spec.place) showPlace(map, info, spec.place);
  else stop = await showTrack(map, info, controls, spec);
  return view;
}

function showPlace(map, info, place) {
  map.addMarker({ lat: place.lat, lon: place.lon, label: place.label });
  setTimeout(() => map.flyTo(place.lat, place.lon, 16), 200);
  const text = fmtCoords(place.lat, place.lon);
  info.append(el('div', { class: 'map-coords' }, icon('pin'), el('span', { id: 'map-coords-text' }, text)),
    el('div', { class: 'row' },
      textButton('copy', 'Копировать', async () => { await clip.write(text); toast('Координаты скопированы'); }, { id: 'map-copy', class: 'btn' }),
      el('a', { class: 'btn', id: 'map-external', href: externalMap(place), target: '_blank', rel: 'noopener noreferrer' }, 'OpenStreetMap')));
}

/** Готовый маршрут или идущая запись (тогда он обновляется каждые несколько секунд). */
async function showTrack(map, info, controls, spec) {
  info.append(el('div', { class: 'map-stats' }, stat('расстояние', 'stat-dist'), stat('время', 'stat-time'), stat('точек', 'stat-count')));
  controls.append(mapButton('fit', 'Весь маршрут', () => track && map.fit(track.points, 70), 'map-fit'));
  let track = null, path = null, first = true, alive = true;
  const load = async () => {
    const file = spec.track || tracker.status?.path;
    if (!file) return;
    track = await loadTrack(file);
    const live = !!tracker.status && tracker.status.path === file;
    if (first) {
      first = false;
      countUp($('stat-dist'), track.meters, fmtDistance);
      countUp($('stat-count'), track.points.length, (n) => String(Math.round(n)));
    } else {
      $('stat-dist').textContent = fmtDistance(track.meters);
      $('stat-count').textContent = String(track.points.length);
    }
    $('stat-time').textContent = live ? fmtDuration(Date.now() - tracker.status.started) : track.span ? fmtDuration(track.span) : '—';
    if (track.points.length < 2) return;
    if (path) map.setPath(path, track.points);
    else {
      path = map.addPath(track.points, { head: live });
      map.fit(track.points, 70);
    }
  };
  await load();
  if (!spec.live) return () => {};
  const refresh = () => alive && load().catch(() => {});
  document.addEventListener('track-changed', refresh);
  return () => { alive = false; document.removeEventListener('track-changed', refresh); };
}
