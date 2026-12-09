// Загрузка, как в Telegram, но по устройствам: сообщение появляется сразу, а над фото — полоски
// или кольца одно в другом: «это устройство» (отправка на свою ноду) и каждая нода, которая хранит чат.
const NODE_COLORS = ['#3ba1ff', '#3ee089', '#ffb340', '#c55bff', '#ff5470', '#2fe0d0', '#f2e46b'];
const nodeColor = (id) => (id === 'self' ? '#ffffff' : NODE_COLORS[[...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 3) % NODE_COLORS.length]);
const SVG_NS = 'http://www.w3.org/2000/svg';
const svgNode = (tag, attrs) => { const n = document.createElementNS(SVG_NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };

/** Рисует ход загрузки на элементе (альбом, файл): entries — [{ id, name, frac, done }]. */
function paintProgress(host, entries) {
  // Звук: тонкие кольца вокруг кнопки play, как в Telegram, — по кольцу на устройство, без подписей.
  const play = host.matches('.player-row');
  const style = play ? 'rings' : mediaPrefs().progress;
  let box = host.querySelector(':scope > .deliver');
  if (!box || !box.classList.contains(style)) { box?.remove(); box = el('div', { class: 'deliver ' + style + (play ? ' play' : '') }); host.append(box); }
  const pct = (e) => (e.done ? '✓' : Math.round(e.frac * 100) + '%');
  if (style === 'rings') {
    const svg = svgNode('svg', { viewBox: '0 0 100 100', class: 'deliver-rings' });
    entries.forEach((e, i) => {
      const r = play ? 46 - i * 8 : 44 - i * 9, len = 2 * Math.PI * r, w = play ? 5 : 6;
      if (r < 10) return;
      svg.append(svgNode('circle', { cx: 50, cy: 50, r, fill: 'none', stroke: nodeColor(e.id), 'stroke-opacity': 0.22, 'stroke-width': w }),
        svgNode('circle', { cx: 50, cy: 50, r, fill: 'none', stroke: nodeColor(e.id), 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-dasharray': len, 'stroke-dashoffset': len * (1 - (e.done ? 1 : e.frac)), transform: 'rotate(-90 50 50)' }));
    });
    box.replaceChildren(svg, play ? '' : el('div', { class: 'deliver-legend' }, entries.map((e) => el('small', {}, el('i', { style: 'background:' + nodeColor(e.id) }), e.name + ' ' + pct(e)))));
  } else {
    box.replaceChildren(...entries.map((e) => el('div', { class: 'deliver-bar' }, el('span', { class: 'deliver-track' }, el('span', { class: 'deliver-fill', style: 'width:' + Math.round((e.done ? 1 : e.frac) * 100) + '%;background:' + nodeColor(e.id) })),
      el('small', {}, e.name + ' ' + pct(e)))));
  }
  box.classList.toggle('done', entries.every((e) => e.done));
  if (entries.every((e) => e.done)) setTimeout(() => box.remove(), 1600);
}

const mediaHost = (bubble) => (bubble.querySelector('.player-row') || bubble.querySelector('.album, .file-card, .video-card, .board-card') || bubble);

/** Следит, как файлы сообщения расходятся по нодам, пока все не получат (или 3 минуты). */
async function trackDelivery(bubble, path, files) {
  if (!files.length) return;
  const until = Date.now() + 180000;
  while (Date.now() < until && bubble.isConnected) {
    let res;
    try { res = await api('/api/chat/delivery?' + query({ path, files: files.join('|') })); } catch { return; }
    if (!res.nodes.length) return;
    const entries = res.nodes.map((n) => ({ id: n.id, name: n.name, frac: n.total ? n.sent / n.total : 0, done: n.done }));
    paintProgress(mediaHost(bubble), entries);
    if (entries.every((e) => e.done)) return;
    await new Promise((r) => setTimeout(r, 900));
  }
}

/** Пузырь, который появляется сразу: фото из памяти устройства и ход отправки на свою ноду. */
function pendingBubble(text, items) {
  const imgs = items.filter((i) => i.url && !i.original && !i.video).map((i) => el('img', { src: i.url, alt: '' }));
  const clips = items.filter((i) => i.video).map((i) => videoCard('', i.url));
  const docs = items.filter((i) => !i.video && (!i.url || i.original)).map((i) => el('div', { class: 'file-card pending' }, el('span', { class: 'file-icon' }, i.url ? el('img', { src: i.url, alt: '' }) : icon('file')),
    el('span', { class: 'file-text' }, el('strong', {}, i.name || 'файл'), el('small', {}, fmtSize(i.blob.size || 0)))));
  const body = el('div', { class: 'markdown' }, text ? el('p', {}, text) : '', ...clips, imgs.length ? el('div', { class: 'album n' + Math.min(imgs.length, 4) + (imgs.length > 4 ? ' many' : '') + (text ? '' : ' top') + ' bottom' }, imgs) : '', ...docs);
  const bubble = el('div', { class: 'message user has-media pending-send' }, body);
  placeTime(bubble, body, new Date().toISOString().slice(0, 10) + ' ' + new Date().toTimeString().slice(0, 5));
  return bubble;
}

const fmtSize = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + ' МБ' : Math.max(1, Math.round(n / 1e3)) + ' КБ');

/** Загружает вложения по очереди, показывая общий ход на пузыре; возвращает строки ![[…]]. */
async function uploadAll(items, bubble) {
  for (const item of items) {
    if (item.lazy) { item.blob = await item.lazy(); item.name = item.name || item.blob.name; delete item.lazy; }
    if (item.video && item.squeeze) {
      const done = await squeezeVideo(item.blob, (f) => bubble && paintProgress(mediaHost(bubble), [{ id: 'self', name: 'сжимаю видео', frac: f, done: false }]));
      if (done.ext) { item.blob = done.blob; item.name = item.name.replace(/\.\w+$/, '') + done.ext; }
    } else if (item.squeeze && !item.original && !item.video) Object.assign(item, await compressImage(item.blob));
    item.squeeze = false;
  }
  const now = new Date(), dirOf = (item) => (isRoom(chat.path) ? roomDir(chat.path) + '/files' : 'notes/' + (item.url && !item.original ? 'Изображения' : 'Вложения') + '/' + isoDate(now).slice(0, 7));
  const total = items.reduce((s, i) => s + i.blob.size, 0) || 1;
  let before = 0;
  const links = [], paths = [];
  for (const [i, item] of items.entries()) {
    const name = item.original || item.video || !item.url ? item.name || 'файл' : 'Фото ' + timeName(now) + (i ? ' ' + (i + 1) : '') + (item.ext || '.jpg');
    const path = item.path || await uploadItem(item, dirOf(item), cleanName(name), (f) => bubble && paintProgress(mediaHost(bubble), [{ id: 'self', name: 'это устройство', frac: (before + f * item.blob.size) / total, done: false }]));
    before += item.blob.size;
    item.path = path;
    paths.push(path);
    links.push('![[' + path + (item.original && item.url && !item.video ? '|оригинал' : '') + ']]');
  }
  if (items.length) await loadTree();
  return { links, paths };
}
