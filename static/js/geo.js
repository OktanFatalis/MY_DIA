// Координаты: разбор разных записей, текст для заметки, текущее положение.
const NUM = '-?\\d+(?:[.,]\\d+)?';
const inRange = (lat, lon) => (Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && Number.isFinite(lat + lon) ? { lat, lon } : null);
const decimal = (s) => parseFloat(String(s).replace(',', '.'));

/** Градусы-минуты-секунды с буквой стороны света в градусы со знаком. */
function dms(deg, min, sec, side) {
  const value = decimal(deg) + (min ? decimal(min) / 60 : 0) + (sec ? decimal(sec) / 3600 : 0);
  return /[SЮWЗ]/i.test(side || '') ? -value : value;
}

/** Понимает «55.7558, 37.6173», «55°45′21″ N 37°37′2″ E», ссылки карт и geo:. Возвращает {lat, lon} или null. */
function parseCoords(text) {
  const s = String(text || '').trim().replace(/[′’]/g, "'").replace(/[″”]/g, '"');
  if (!s) return null;
  let m = s.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) || s.match(/[?&](?:q|ll|query|mlat)=(-?\d+\.\d+)(?:,|%2C|&mlon=)(-?\d+\.\d+)/i) || s.match(/^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/i);
  if (m) return inRange(+m[1], +m[2]);
  const part = '(\\d+(?:[.,]\\d+)?)\\s*°\\s*(?:(\\d+(?:[.,]\\d+)?)\\s*\\x27\\s*)?(?:(\\d+(?:[.,]\\d+)?)\\s*"\\s*)?([NSEWСЮВЗ])?';
  const both = [...s.matchAll(new RegExp(part, 'gi'))];
  if (both.length === 2) {
    const [a, b] = both.map((x) => ({ v: dms(x[1], x[2], x[3], x[4]), side: x[4] || '' }));
    return /[EWВЗ]/i.test(a.side) || /[NSСЮ]/i.test(b.side) ? inRange(b.v, a.v) : inRange(a.v, b.v);
  }
  m = s.match(new RegExp('^(\\d+(?:[.,]\\d+)?)\\s*([NSСЮ])[\\s,;]*(\\d+(?:[.,]\\d+)?)\\s*([EWВЗ])$', 'i'));
  if (m) return inRange(dms(m[1], 0, 0, m[2]), dms(m[3], 0, 0, m[4]));
  m = s.match(new RegExp('^(' + NUM + ')\\s*[,;]\\s*(' + NUM + ')$')) || s.match(new RegExp('^(' + NUM + ')\\s+(' + NUM + ')$'));
  if (m) return inRange(decimal(m[1]), decimal(m[2]));
  return null;
}

const fmtCoord = (n) => n.toFixed(5);
const fmtCoords = (lat, lon) => fmtCoord(lat) + ', ' + fmtCoord(lon);
const cleanLabel = (s) => String(s || '').replace(/[\[\]|\n\r]+/g, ' ').trim().slice(0, 80);

/** Что вставляется в заметку: карта с меткой. */
const geoEmbed = ({ lat, lon, label }) => '![[geo:' + fmtCoord(lat) + ',' + fmtCoord(lon) + (cleanLabel(label) ? '|' + cleanLabel(label) : '') + ']]';
const geoTarget = (target) => { const m = String(target).match(/^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/i); return m && inRange(+m[1], +m[2]); };
const externalMap = ({ lat, lon }) => 'https://www.openstreetmap.org/?mlat=' + lat + '&mlon=' + lon + '#map=16/' + lat + '/' + lon;

function fmtDistance(m) {
  if (m < 1000) return Math.round(m) + ' м';
  return (m / 1000).toFixed(m < 10000 ? 2 : 1).replace('.', ',') + ' км';
}
function fmtDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000)), p = (n) => String(n).padStart(2, '0');
  return (s >= 3600 ? Math.floor(s / 3600) + ':' : '') + p(Math.floor(s / 60) % 60) + ':' + p(s % 60);
}
function haversine(a, b) {
  const r = Math.PI / 180, h = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lon - a.lon) * r / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}

const GEO_ERRORS = { 1: 'Нет доступа к местоположению: разрешите его для сайта или приложения', 2: 'Не удалось определить местоположение (нет сигнала или службы геолокации)', 3: 'Местоположение не определилось вовремя' };

function currentPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Определение местоположения недоступно'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy }),
      (e) => reject(new Error(GEO_ERRORS[e.code] || e.message)),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 });
  });
}

/** Читает GeoJSON-маршрут: точки, длина, время. */
async function loadTrack(path) {
  const data = await (await fetch('/api/raw?' + query({ path }), { headers: { 'x-mydia': '1' } })).json();
  const line = data.features?.[0], coords = line?.geometry?.coordinates || [], times = line?.properties?.times || [];
  const points = coords.map(([lon, lat], i) => ({ lat, lon, t: times[i] || 0 }));
  let meters = 0;
  for (let i = 1; i < points.length; i++) meters += haversine(points[i - 1], points[i]);
  const span = points.length > 1 && points[0].t ? points[points.length - 1].t - points[0].t : 0;
  return { path, name: line?.properties?.name || nameOf(path), points, meters, span };
}
