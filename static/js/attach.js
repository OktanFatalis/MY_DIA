// Вложения к сообщению: изображения и файлы — из галереи, с камеры или из буфера обмена.
const attach = { items: [] };

/** Всплывающее меню у кнопки (или у точки нажатия); закрывается нажатием мимо. */
function popover(id, anchor, ...content) {
  const old = $(id);
  if (old) { old.close(); return null; }
  const box = el('div', { id, class: 'popover' }, content);
  const outside = (e) => { if (!box.contains(e.target) && !anchor.contains(e.target)) box.close(); };
  const key = (e) => { if (e.key === 'Escape') box.close(); };
  box.close = () => { box.remove(); document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', key); };
  document.body.append(box);
  const place = () => {
    const r = anchor.getBoundingClientRect();
    box.style.left = Math.max(8, Math.min(r.left, innerWidth - box.offsetWidth - 8)) + 'px';
    // Над кнопкой, а если сверху тесно — под ней.
    const above = r.top > Math.min(box.scrollHeight + 20, innerHeight / 2);
    box.style.bottom = above ? (innerHeight - r.top + 8) + 'px' : 'auto';
    box.style.top = above ? 'auto' : (r.bottom + 8) + 'px';
    box.style.maxHeight = Math.max(160, (above ? r.top : innerHeight - r.bottom) - 20) + 'px';
  };
  place();
  box.place = place;
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('keydown', key);
  return box;
}

const MAX_FILE = 25e6;
const cleanName = (name) => name.replace(/[\\/:*?"<>|#\[\]\0]/g, ' ').replace(/^[. ]+/, '').trim().slice(-80) || 'файл';
const timeName = (now = new Date()) => isoDate(now) + '_' + now.toTimeString().slice(0, 8).replaceAll(':', '-');

/** Загружает файл в notes/Изображения или notes/Вложения и возвращает путь. */
async function uploadFile(body, name, folder = 'Вложения') {
  // В чате-папке вложения лежат в его files/ — и уезжают вместе с чатом туда, где он хранится.
  const inRoom = state.view === 'chat' && isRoom(chat.path);
  const path = (inRoom ? roomDir(chat.path) + '/files/' : 'notes/' + folder + '/' + isoDate(new Date()).slice(0, 7) + '/') + cleanName(name);
  return (await api('/api/upload?' + query({ path }), { method: 'PUT', body })).path;
}

function paintAttached() {
  const strip = $('attach-strip');
  strip.hidden = !attach.items.length;
  strip.replaceChildren(...attach.items.map((item, i) => el('div', { class: 'attach-thumb' + (item.url ? '' : ' attach-doc'), title: item.name || '' },
    item.url ? el('img', { src: item.url, alt: 'Изображение ' + (i + 1) }) : el('span', {}, icon('file'), el('small', {}, item.name)),
    iconButton('close', 'Убрать', () => { if (item.url) URL.revokeObjectURL(item.url); attach.items.splice(i, 1); paintAttached(); }, { class: 'attach-remove' }))));
  window.paintAction?.();
}

function checkRoom() {
  const limit = isRoom(chat.path) ? (state.status?.chat_max_files || 10) : (state.status?.max_images || 4);
  if (attach.items.length >= limit) throw new Error('Не больше ' + limit + ' вложений в сообщении');
}

/** Уменьшает снимок и сжимает: модели и ленте не нужны десятки мегапикселей. */
async function addImage(source) {
  checkRoom();
  // Камера отдаёт холст, а в сообщение и createObjectURL идёт только файл.
  if (source instanceof HTMLCanvasElement) {
    const blob = await new Promise((r) => source.toBlob(r, 'image/jpeg', 0.92));
    if (!blob) throw new Error('Не удалось сохранить снимок');
    source = new File([blob], timeName() + '.jpg', { type: 'image/jpeg' });
  }
  // Снимок появляется сразу, сжатие (формат и качество — из настроек «Фото и файлы») — при отправке.
  attach.items.push({ blob: source, name: source.name || '', url: URL.createObjectURL(source), path: null, squeeze: true });
  paintAttached();
}

function addDocument(file) {
  checkRoom();
  // В чате-папке файл хранится как есть (оригинал любого типа); модели — только то, из чего можно достать текст.
  const keep = isRoom(chat.path);
  const max = keep ? (state.status?.chat_max_file_mb || 200) * 1e6 : MAX_FILE;
  if (file.size > max) throw new Error('Файл больше ' + max / 1e6 + ' МБ');
  if (!keep && !/\.(pdf|docx|txt|md|csv|tsv|json|xml|html|toml|ya?ml|log|ini|rs|py|js|ts|java|c|cpp|h|sh|ics)$/i.test(file.name)) throw new Error('Из этого файла нельзя достать текст: подойдут PDF, DOCX и текстовые файлы');
  attach.items.push({ blob: file, name: cleanName(file.name), url: null, path: null });
  paintAttached();
}

const addFiles = safe(async (list) => { for (const file of list) if (file.type.startsWith('image/')) await addImage(file); else addDocument(file); });

/** Забирает вложения из поля ввода: загружает в заметки и возвращает ссылки для сообщения. */
async function takeAttached() {
  const items = attach.items.slice();
  const { links } = await uploadAll(items, null);
  attach.items = [];
  paintAttached();
  return { items, links };
}

function giveBack(items) {
  attach.items = items.concat(attach.items);
  paintAttached();
}

function pickAttach(accept) {
  const picker = $('attach-input');
  picker.accept = accept;
  picker.click();
}

function initAttach() {
  const picker = el('input', { type: 'file', id: 'attach-input', multiple: true, hidden: true });
  picker.addEventListener('change', async () => { await addFiles([...picker.files]); picker.value = ''; });
  $('composer').append(picker);
  $('chat-input').addEventListener('paste', (e) => {
    const list = [...(e.clipboardData?.files || [])];
    if (list.length) { e.preventDefault(); addFiles(list); }
  });
  $('composer').addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  $('composer').addEventListener('drop', (e) => { if (e.dataTransfer.files.length) { e.preventDefault(); addFiles([...e.dataTransfer.files]); } });
}
