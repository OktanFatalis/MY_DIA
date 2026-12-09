// Меню «+», как в Telegram: сверху недавние снимки (на телефоне — галерея, на компьютере — фото из базы),
// выбор кружками с номером, внизу — галерея, файл, аудио, голос, заметка, холст.
const sheet2 = { picked: [], items: [], album: '', albumName: '', cache: {} };
const SHEET_FIRST = 36;
const phoneGallery = () => !!window.MyDiaAndroid?.galleryRecent;

/** Недавние снимки: [{ key, thumb, name, load: () => File }] */
function recentPhotos() {
  if (phoneGallery()) {
    if (!MyDiaAndroid.galleryAllowed()) return null;
    const list = sheet2.album && MyDiaAndroid.galleryAlbum ? MyDiaAndroid.galleryAlbum(sheet2.album, 150) : MyDiaAndroid.galleryRecent(SHEET_FIRST);
    return JSON.parse(list).map((p) => ({ key: 'g' + p.id, thumb: p.thumb, name: p.name,
      load: async () => {
        const data = MyDiaAndroid.galleryPhoto(p.id);
        if (!data) throw new Error('Не удалось прочитать снимок');
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        return new File([bytes], p.name || 'фото.jpg', { type: /\.png$/i.test(p.name) ? 'image/png' : 'image/jpeg' });
      } }));
  }
  return files.entries.filter((e) => !e.dir && /\.(jpe?g|png|webp|gif)$/i.test(e.path) && !/значок\.jpg$/.test(e.path)).sort((a, b) => b.mtime - a.mtime).slice(0, 60)
    .map((e) => ({ key: e.path, thumb: rawUrl(e.path), name: nameOf(e.path), load: async () => new File([await (await fetch(rawUrl(e.path))).blob()], nameOf(e.path), { type: 'image/jpeg' }) }));
}

/** Снимки считаются один раз на альбом: повторное открытие меню и выбор снимков не трогают телефон. */
function cachedPhotos() {
  const key = sheet2.album || '*';
  if (!(key in sheet2.cache) || sheet2.cache[key] === null) sheet2.cache[key] = recentPhotos();
  return sheet2.cache[key];
}

/** Отметки выбора на готовых плитках, без перерисовки сетки. */
function markPicked() {
  $('attach-grid')?.querySelectorAll('.attach-tile[data-key]').forEach((t) => {
    const n = sheet2.picked.indexOf(t.dataset.key);
    t.classList.toggle('on', n >= 0);
    t.querySelector('.attach-num').textContent = n >= 0 ? String(n + 1) : '';
  });
}

function paintSheetGrid() {
  const grid = $('attach-grid');
  if (!grid) return;
  const items = cachedPhotos();
  sheet2.items = items || [];
  const tile = (name, label, id, run) => el('button', { type: 'button', class: 'attach-tile tool', id, onclick: safe(run) }, icon(name), el('span', {}, label));
  const tools = [onPhone() ? tile('camera', 'Камера', 'attach-tile-camera', () => { closeAttachSheet(); return openCamera(); }) : null,
    tile('image', onPhone() ? 'Все фото' : 'Выбрать фото', 'attach-tile-all', () => { closeAttachSheet(); return pickPhotos(); })];
  if (!items) {
    grid.replaceChildren(...tools.filter(Boolean), el('div', { class: 'attach-allow' }, el('p', {}, 'Разрешите доступ к фото — здесь появятся снимки из галереи'),
      el('button', { type: 'button', class: 'tg-text-button', id: 'attach-allow', onclick: () => MyDiaAndroid.askGallery() }, 'Разрешить')));
    return;
  }
  grid.replaceChildren(...tools.filter(Boolean), ...items.map((it) => {
    const n = sheet2.picked.indexOf(it.key);
    return el('button', { type: 'button', class: 'attach-tile' + (n >= 0 ? ' on' : ''), title: it.name, 'data-key': it.key, onclick: () => togglePicked(it.key) },
      el('img', { src: it.thumb, alt: '', loading: 'lazy', decoding: 'async' }), el('span', { class: 'attach-num' }, n >= 0 ? String(n + 1) : ''));
  }), items.length ? '' : el('p', { class: 'tg-hint attach-empty' }, phoneGallery() ? 'В галерее пока нет снимков' : 'В базе пока нет фото — выберите с диска'));
}

function togglePicked(key) {
  const i = sheet2.picked.indexOf(key);
  const limit = isRoom(chat.path) ? (state.status?.chat_max_files || 10) : (state.status?.max_images || 4);
  if (i >= 0) sheet2.picked.splice(i, 1);
  else if (sheet2.picked.length >= limit) return toast('За раз — не больше ' + limit, true);
  else sheet2.picked.push(key);
  markPicked();
  paintSheetBottom();
}

function paintSheetBottom() {
  const bottom = $('attach-bottom');
  const n = sheet2.picked.length;
  $('attach-sheet-title').replaceChildren(n ? 'Выбрано: ' + n : sheet2.albumName || 'Недавние', n || !window.MyDiaAndroid?.galleryAlbums ? '' : icon('down'));
  if (!n) {
    const act = (name, label, color, id, run) => el('button', { type: 'button', class: 'attach-act', id, onclick: safe(() => { closeAttachSheet(); return run(); }) },
      el('span', { class: 'attach-act-icon', style: '--tint:' + color }, icon(name)), el('span', {}, label));
    bottom.replaceChildren(el('div', { class: 'attach-acts' },
      act('image', 'Галерея', '#3e88f7', 'attach-act-gallery', pickPhotos), act('paperclip', 'Файл', '#6fb5e6', 'attach-act-file', () => (isRoom(chat.path) ? pickOriginals() : pickAttach(''))),
      act('pin', 'Место', '#41b883', 'attach-act-place', sendPlace), act('text', 'Заметка', '#5cba63', 'attach-act-note', pickNote), act('board', 'Холст', '#9a72e0', 'attach-act-canvas', pickCanvas)));
    return;
  }
  const caption = el('input', { class: 'attach-caption', id: 'attach-caption', placeholder: 'Подпись', value: $('chat-input').value, autocomplete: 'off' });
  const squeeze = tgCheck('attach-compress', localStorage.getItem('mydia-compress') !== 'off');
  squeeze.addEventListener('change', () => localStorage.setItem('mydia-compress', squeeze.checked ? 'on' : 'off'));
  const send = el('button', { type: 'button', class: 'attach-send', id: 'attach-send', title: 'Отправить', onclick: safe(async () => {
    send.disabled = true;
    try {
      const chosen = sheet2.picked.map((k) => sheet2.items.find((x) => x.key === k)).filter(Boolean);
      closeAttachSheet();
      // Сообщение появляется сразу с миниатюрами, а сами снимки читаются и сжимаются уже на отправке.
      await queueLazy(chosen, squeeze.checked, caption.value);
    } finally { send.disabled = false; }
  }) }, icon('send'), el('span', { class: 'attach-send-count' }, String(n)));
  bottom.replaceChildren(el('label', { class: 'attach-squeeze' }, squeeze, el('span', {}, 'Сжать')), caption, send);
  caption.focus();
}

/** Выбор альбома телефона, как «Недавние ▾» в Telegram. */
function pickAlbum() {
  if (sheet2.picked.length || !window.MyDiaAndroid?.galleryAlbums) return;
  const choose = (id, name) => { sheet2.album = id; sheet2.albumName = name; $('attach-albums')?.remove(); paintSheetGrid(); paintSheetBottom(); $('attach-grid').scrollTop = 0; };
  const list = [{ id: '', name: 'Недавние' }, ...JSON.parse(MyDiaAndroid.galleryAlbums())];
  $('attach-albums')?.remove();
  $('attach-grid').before(el('div', { class: 'attach-albums', id: 'attach-albums' }, list.map((a) => el('button', { type: 'button', class: 'attach-album-row' + (a.id === sheet2.album ? ' on' : ''), onclick: () => choose(a.id, a.id ? a.name : '') },
    el('span', {}, a.name), a.count ? el('small', {}, String(a.count)) : ''))));
}

/** Место на карте в чат: карточка с картой и подписью. */
async function sendPlace() {
  const place = await pickPlace();
  if (!place) return;
  const line = geoEmbed(place);
  if (isRoom(chat.path) && roomKind(chat.path) === 'notes') return postText(line);
  const input = $('chat-input');
  input.value = (input.value.trim() ? input.value.trimEnd() + '\n' : '') + line;
  grow();
}

function closeAttachSheet() { $('attach-sheet')?.close(); }

function openAttachSheet() {
  // Кэш снимков живёт полминуты: новые фото всё равно появятся.
  if (Date.now() - (sheet2.stamp || 0) > 30000) { sheet2.cache = {}; sheet2.stamp = Date.now(); }
  sheet2.picked = [];
  sheet2.album = '';
  sheet2.albumName = '';
  $('attach-sheet')?.remove();
  const box = el('dialog', { id: 'attach-sheet', class: 'attach-sheet' },
    el('div', { class: 'attach-head' }, el('span', { class: 'attach-handle' }), el('button', { type: 'button', class: 'attach-album', id: 'attach-sheet-title', onclick: safe(pickAlbum) }, 'Недавние'), iconButton('close', 'Закрыть', closeAttachSheet, { id: 'attach-sheet-close' })),
    el('div', { class: 'attach-grid', id: 'attach-grid' }), el('div', { class: 'attach-bottom', id: 'attach-bottom' }));
  box.addEventListener('close', () => box.remove());
  box.addEventListener('click', (e) => { if (e.target === box) closeAttachSheet(); });
  document.body.append(box);
  box.showModal();
  paintSheetBottom();
  // Меню открывается сразу, снимки подгружаются следующим кадром.
  const grid = $('attach-grid');
  if (sheet2.cache['*'] === undefined && phoneGallery()) grid.append(el('p', { class: 'tg-hint attach-empty' }, 'Загружаю…'));
  requestAnimationFrame(() => setTimeout(() => { if (box.isConnected) paintSheetGrid(); }, 0));
}

/** Приложение сообщает, что доступ к галерее дали. */
window.onGalleryAccess = () => { sheet2.cache = {}; paintSheetGrid(); };
