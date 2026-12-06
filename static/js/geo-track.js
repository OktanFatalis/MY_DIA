// Непрерывная запись маршрута. На телефоне точки собирает служба Android (работает при выключенном экране),
// в браузере — страница, пока она открыта. Нода складывает точки в файл GeoJSON.
const tracker = { active: false, status: null, watch: 0, buffer: [], flushTimer: 0, pollTimer: 0, clock: 0 };
const nativeTrack = () => (window.MyDiaAndroid?.trackStart ? window.MyDiaAndroid : null);

const trackPost = (body) => api('/api/track', { json: body });

async function trackFlush() {
  if (!tracker.buffer.length) return;
  const points = tracker.buffer.splice(0);
  try { paintTrack(await trackPost({ action: 'points', points })); }
  catch (e) {
    if (e.status === 409) return trackForget();
    tracker.buffer.unshift(...points);
  }
}

function watchHere() {
  if (!navigator.geolocation || tracker.watch) return;
  tracker.watch = navigator.geolocation.watchPosition(
    (p) => tracker.buffer.push({ lat: p.coords.latitude, lon: p.coords.longitude, alt: p.coords.altitude ?? undefined, acc: p.coords.accuracy, t: p.timestamp }),
    (e) => { if (e.code === 1) { toast(GEO_ERRORS[1], true); trackStop().catch(() => {}); } },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
}

async function trackBegin(status) {
  tracker.active = true;
  paintTrack(status);
  const native = nativeTrack();
  if (native) native.trackStart(); else watchHere();
  const cfg = await mapConfig();
  clearInterval(tracker.flushTimer);
  tracker.flushTimer = setInterval(() => safe(trackFlush)(), cfg.track_flush_secs * 1000);
  clearInterval(tracker.pollTimer);
  tracker.pollTimer = setInterval(() => safe(trackRefresh)(), 5000);
  clearInterval(tracker.clock);
  tracker.clock = setInterval(drawPill, 1000);
}

/** Свои данные об идущей записи сбрасываем, когда нода о ней уже не знает. */
function trackForget() {
  tracker.active = false;
  tracker.buffer = [];
  if (tracker.watch) navigator.geolocation.clearWatch(tracker.watch);
  tracker.watch = 0;
  [tracker.flushTimer, tracker.pollTimer, tracker.clock].forEach(clearInterval);
  nativeTrack()?.trackStop();
  paintTrack(null);
}

async function trackStart() {
  const native = nativeTrack();
  if (native && !native.trackAllowed()) {
    native.trackAsk();
    throw new Error('Разрешите приложению определять местоположение и начните запись ещё раз');
  }
  if (!native) await currentPosition();
  await trackBegin(await trackPost({ action: 'start', name: 'Маршрут ' + timeName().replace('_', ' ') }));
  toast('Запись маршрута началась');
}

async function trackStop() {
  await trackFlush();
  const native = nativeTrack();
  native?.trackStop();
  await new Promise((r) => setTimeout(r, native ? 600 : 0));
  const done = await trackPost({ action: 'stop' });
  trackForget();
  await loadTree();
  if (done.saved?.count) toast('Маршрут сохранён: ' + fmtDistance(done.saved.meters) + ', ' + done.saved.count + ' точек');
  else toast('Маршрут пуст: точек не было');
  return done.saved;
}

async function trackRefresh() {
  const status = await api('/api/track');
  if (status.active && !tracker.active) await trackBegin(status);
  else if (!status.active && tracker.active) trackForget();
  else paintTrack(status);
}

function paintTrack(status) {
  tracker.status = status?.active ? status : null;
  drawPill();
  document.dispatchEvent(new CustomEvent('track-changed', { detail: tracker.status }));
}

function drawPill() {
  let pill = $('track-pill');
  const s = tracker.status;
  if (!s) return pill?.remove();
  if (!pill) {
    pill = el('div', { id: 'track-pill', class: 'track-pill' }, el('span', { class: 'track-dot' }), el('span', { id: 'track-pill-text' }),
      iconButton('pin', 'Показать маршрут на карте', () => openMapSheet({ live: true }), { id: 'track-pill-map' }),
      iconButton('stop', 'Остановить запись', () => trackStop(), { id: 'track-pill-stop' }));
    document.body.append(pill);
  }
  $('track-pill-text').textContent = 'Маршрут · ' + fmtDistance(s.meters) + ' · ' + fmtDuration(Date.now() - s.started);
}

/** Маршруты, записанные ранее: самые свежие первыми. */
const savedTracks = () => files.entries.filter((e) => !e.dir && /\.geojson$/i.test(e.path)).sort((a, b) => b.path.localeCompare(a.path));

async function pickTrack() {
  const items = savedTracks();
  if (!items.length) { toast('Записанных маршрутов пока нет'); return null; }
  return pickFromList({ title: 'Маршрут', icon: 'route', items: items.map((e) => [e.path, 'route', nameOf(e.path).replace(/\.geojson$/i, ''), dirOf(e.path)]) });
}

async function toggleTrack() { return tracker.active ? trackStop() : trackStart(); }

async function mapCardSettings() {
  const body = el('div', { id: 'map-settings' });
  const draw = () => {
    const tracks = savedTracks();
    body.replaceChildren(
      el('div', { class: 'hint' }, 'Точки пишутся в файл GeoJSON в «' + (mapSettings?.tracks_folder || 'notes/Маршруты') + '». На телефоне запись идёт и при выключенном экране.'),
      el('div', { class: 'row' }, textButton(tracker.active ? 'stop' : 'pin', tracker.active ? 'Остановить запись' : 'Начать запись маршрута', async () => { await toggleTrack(); draw(); }, { id: 'track-toggle', class: tracker.active ? 'btn danger' : 'btn-primary' })),
      tracks.length ? el('div', { class: 'track-list' }, tracks.slice(0, 8).map((e) => el('button', { type: 'button', class: 'btn track-item', onclick: safe(() => openMapSheet({ track: e.path })) }, icon('route'), nameOf(e.path).replace(/\.geojson$/i, '')))) : el('div', { class: 'hint' }, 'Записанных маршрутов пока нет.'));
  };
  await mapConfig();
  await trackRefresh().catch(() => {});
  draw();
  document.addEventListener('track-changed', () => body.isConnected && draw());
  return section('map-card', 'pin', 'Карта и маршруты', body);
}

async function initTracker() { await trackRefresh().catch(() => {}); }
