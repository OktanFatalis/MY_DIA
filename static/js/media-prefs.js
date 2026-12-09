// Фото в чате: формат и качество сжатия (по умолчанию AV1 — AVIF, кодирует нода), вид загрузки (полоски или кольца).
const MEDIA_FORMATS = [['avif', 'AV1 (AVIF)', 'Самый компактный: в 2–3 раза меньше JPEG при том же качестве. Кодирует нода.'],
  ['webp', 'WebP', 'Компактнее JPEG, кодирует само устройство.'], ['jpeg', 'JPEG', 'Привычный и самый совместимый.']];
const MEDIA_SIDES = [1280, 1600, 2048, 2560];
const PROGRESS_STYLES = [['bars', 'Полоски', 'Тонкие цветные полоски над фото — по одной на устройство'], ['rings', 'Кольца', 'Кольца одно в другом — по одному на устройство']];

function mediaPrefs() {
  const saved = JSON.parse(localStorage.getItem('mydia-media') || '{}');
  return { format: 'avif', quality: 70, side: state.status?.image_max_side || 1600, progress: 'bars', ...saved };
}
const saveMediaPrefs = (patch) => localStorage.setItem('mydia-media', JSON.stringify({ ...mediaPrefs(), ...patch }));

/** Сжатое фото: { blob, avif }. Для AV1 устройство лишь уменьшает снимок, а кодирует нода. */
async function compressImage(source) {
  const p = mediaPrefs();
  const image = await createImageBitmap(source, { imageOrientation: 'from-image' }).catch(() => { throw new Error('Не удалось прочитать изображение'); });
  const scale = Math.min(1, p.side / Math.max(image.width, image.height));
  const canvas = el('canvas', { width: Math.max(1, Math.round(image.width * scale)), height: Math.max(1, Math.round(image.height * scale)) });
  const c = canvas.getContext('2d');
  c.fillStyle = '#fff';
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.drawImage(image, 0, 0, canvas.width, canvas.height);
  const type = p.format === 'webp' ? 'image/webp' : 'image/jpeg';
  const quality = p.format === 'avif' ? 0.95 : p.quality / 100;
  const blob = await new Promise((r) => canvas.toBlob(r, type, quality));
  return { blob, avif: p.format === 'avif', ext: p.format === 'webp' ? '.webp' : '.jpg' };
}

/** PUT с ходом отправки: onProgress(доля 0..1). Возвращает JSON ответа. */
function putWithProgress(url, body, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url);
    x.setRequestHeader('x-mydia', '1');
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    x.onload = () => {
      let data = {};
      try { data = JSON.parse(x.responseText || '{}'); } catch { /* пусто */ }
      if (x.status >= 200 && x.status < 300) { onProgress?.(1); resolve(data); } else reject(new Error(data.error || x.status + ' ' + x.statusText));
    };
    x.onerror = () => reject(new Error('нет связи с нодой'));
    x.send(body);
  });
}

/** Загрузка вложения в папку чата (или заметок): AV1 — через ноду, остальное как есть. */
async function uploadItem(item, dir, name, onProgress) {
  const p = mediaPrefs();
  if (item.avif) return (await putWithProgress('/api/image?' + query({ path: dir + '/' + name.replace(/\.\w+$/, '') + '.avif', quality: p.quality, max_side: p.side }), item.blob, onProgress)).path;
  return (await putWithProgress('/api/upload?' + query({ path: dir + '/' + name }), item.blob, onProgress)).path;
}

/** Карточка настроек «Фото и файлы». */
function mediaPrefsCard() {
  const p = mediaPrefs();
  const fmt = el('select', { class: 'input', id: 'media-format' }, MEDIA_FORMATS.map(([v, label]) => el('option', { value: v, selected: v === p.format }, label)));
  const hint = el('p', { class: 'hint', id: 'media-format-hint' }, MEDIA_FORMATS.find((f) => f[0] === p.format)[2]);
  fmt.addEventListener('change', () => { saveMediaPrefs({ format: fmt.value }); hint.textContent = MEDIA_FORMATS.find((f) => f[0] === fmt.value)[2]; });
  const quality = el('input', { type: 'range', min: 40, max: 95, step: 5, value: p.quality, id: 'media-quality', class: 'grow' });
  const qText = el('span', { class: 'hint', id: 'media-quality-value' }, p.quality + '%');
  quality.addEventListener('input', () => { qText.textContent = quality.value + '%'; saveMediaPrefs({ quality: Number(quality.value) }); });
  const side = el('select', { class: 'input', id: 'media-side' }, MEDIA_SIDES.map((s) => el('option', { value: s, selected: s === p.side }, s + ' пикс.')));
  side.addEventListener('change', () => saveMediaPrefs({ side: Number(side.value) }));
  const style = el('select', { class: 'input', id: 'media-progress' }, PROGRESS_STYLES.map(([v, label]) => el('option', { value: v, selected: v === p.progress }, label)));
  style.addEventListener('change', () => saveMediaPrefs({ progress: style.value }));
  return section('media-card', 'image', 'Фото и файлы',
    el('label', { class: 'field' }, el('span', {}, 'Формат сжатия'), fmt), hint,
    el('label', { class: 'field' }, el('span', {}, 'Качество'), el('div', { class: 'row' }, quality, qText)),
    el('label', { class: 'field' }, el('span', {}, 'Длинная сторона'), side),
    el('label', { class: 'field' }, el('span', {}, 'Загрузка на устройства'), style),
    el('p', { class: 'hint' }, 'Несжатые фото (кнопка «Сжать» выключена или «Файл») уходят оригиналом и показываются в чате как файл с эскизом.'));
}
