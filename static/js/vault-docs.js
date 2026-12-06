// Документы сейфа: папки, карточки с размытым превью, просмотр и добавление. Всё шифруется в браузере.
const KINDS = { image: ['image', 'Изображение'], pdf: ['file', 'PDF'], file: ['paperclip', 'Файл'], note: ['text', 'Запись'] };
const docKind = (d) => (/^image\//.test(d.fileType || '') ? 'image' : d.fileType === 'application/pdf' ? 'pdf' : d.blob ? 'file' : 'note');
const revealMs = () => state.status.vault.reveal_secs * 1000;
const rootOf = (x) => x.folder || x.parent || null;

/** Прежние «категории» превращаем в папки один раз. */
function migrateIndex(index) {
  let changed = !index.folders;
  index.folders ||= [];
  for (const doc of index.docs) {
    if (doc.category !== undefined) {
      if (doc.category && !doc.folder) {
        let folder = index.folders.find((f) => !f.parent && f.name === doc.category);
        if (!folder) { folder = { id: crypto.randomUUID(), name: doc.category, parent: null }; index.folders.push(folder); }
        doc.folder = folder.id;
      }
      delete doc.category;
      changed = true;
    }
  }
  return changed;
}

const folderById = (id) => safeBox.index.folders.find((f) => f.id === id);
const folderPath = (id) => { const out = []; for (let f = folderById(id); f && out.length < 30; f = folderById(f.parent)) out.unshift(f); return out; };
const folderLabel = (id) => folderPath(id).map((f) => f.name).join(' / ') || 'Корень';
const within = (parent) => (x) => rootOf(x) === parent;

/** Меняет оглавление и сохраняет; при ошибке возвращает прежнее. */
async function commit(change) {
  const session = safeBox.session, before = JSON.stringify(safeBox.index);
  ensureOpen(session);
  change(safeBox.index);
  try { await saveIndex(); } catch (e) { if (session === safeBox.session) safeBox.index = JSON.parse(before); throw e; }
}

/** Миниатюра для карточки: из картинки или первой страницы PDF. */
async function makeThumb(bytes, type) {
  if (type === 'application/pdf') {
    const doc = await pdfOpen(new Uint8Array(bytes));
    try { return await pdfThumb(doc, 360); } finally { doc.destroy(); }
  }
  if (!/^image\/(png|jpeg|webp|gif)$/.test(type)) return null;
  const bitmap = await createImageBitmap(new Blob([bytes], { type }));
  const scale = Math.min(1, 360 / bitmap.width);
  const canvas = el('canvas', { width: Math.max(1, Math.round(bitmap.width * scale)), height: Math.max(1, Math.round(bitmap.height * scale)) });
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.7));
}

async function storeThumb(doc, bytes, session) {
  const image = await makeThumb(bytes, doc.fileType).catch(() => null);
  if (!image) return;
  const id = crypto.randomUUID();
  await putBlob(id, await seal(ensureOpen(session), await image.arrayBuffer(), id));
  doc.thumb = id;
}

/** У документов, добавленных раньше, миниатюры считаются тихо в фоне. */
async function backfillThumbs() {
  const session = safeBox.session;
  const todo = safeBox.index.docs.filter((d) => d.blob && !d.thumb && /^(image\/|application\/pdf)/.test(d.fileType || ''));
  let any = false;
  for (const doc of todo) {
    if (session !== safeBox.session) return;
    try { await storeThumb(doc, await unseal(ensureOpen(session), await getBlob(doc.blob), doc.blob), session); any ||= !!doc.thumb; } catch (e) { console.warn(e); }
  }
  if (any && session === safeBox.session) { await saveIndex(); if ($('vault-content')) showList(); }
}

/** Размытое превью (расшифровывается, когда карточка попадает на экран). */
function thumbOf(doc) {
  const [name] = KINDS[docKind(doc)];
  const box = el('div', { class: 'vthumb ' + docKind(doc) }, el('span', { class: 'vthumb-icon' }, icon(name)));
  if (doc.thumb) { box.dataset.thumb = doc.thumb; safeBox.watch?.observe(box); }
  return box;
}

function makeWatcher() {
  safeBox.watch?.disconnect();
  const session = safeBox.session;
  safeBox.watch = new IntersectionObserver((entries) => entries.forEach(async (e) => {
    if (!e.isIntersecting) return;
    safeBox.watch.unobserve(e.target);
    try {
      const id = e.target.dataset.thumb;
      const bytes = await unseal(ensureOpen(session), await getBlob(id), id);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
      safeBox.urls.push(url);
      e.target.prepend(el('img', { src: url, alt: '', draggable: false }));
      e.target.classList.add('ready');
    } catch { /* без превью остаётся значок */ }
  }), { rootMargin: '200px' });
}

const moveInto = (kind, id, target) => commit((index) => {
  if (kind === 'doc') index.docs.find((d) => d.id === id).folder = target;
  else {
    // Папку нельзя поместить в саму себя или в свою вложенную.
    const loop = folderPath(target).some((f) => f.id === id);
    if (!loop) index.folders.find((f) => f.id === id).parent = target;
  }
});

/** Принимает перетаскиваемый документ или папку. */
function dropTarget(node, target) {
  node.addEventListener('dragover', (e) => { e.preventDefault(); node.classList.add('drop'); });
  node.addEventListener('dragleave', () => node.classList.remove('drop'));
  node.addEventListener('drop', safe(async (e) => {
    e.preventDefault();
    node.classList.remove('drop');
    const [kind, id] = (e.dataTransfer.getData('text/plain') || '').split(':');
    if ((kind === 'doc' || kind === 'folder') && id && id !== target) { await moveInto(kind, id, target); showList(); }
  }));
}
const dragSource = (node, kind, id) => { node.draggable = true; node.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', kind + ':' + id)); };

function folderTile(folder) {
  const docs = safeBox.index.docs.filter(within(folder.id)).length, subs = safeBox.index.folders.filter(within(folder.id)).length;
  const tile = el('div', { class: 'vfolder', role: 'button', tabIndex: 0, onclick: () => { safeBox.cwd = folder.id; showList(); }, onkeydown: (e) => { if (e.key === 'Enter') { safeBox.cwd = folder.id; showList(); } } },
    icon('folder'), el('span', { class: 'vfolder-name' }, folder.name), el('small', {}, docs + subs ? [docs && docs + ' док.', subs && subs + ' пап.'].filter(Boolean).join(', ') : 'пусто'),
    iconButton('edit', 'Переименовать', async () => { const name = await askText({ title: 'Название папки', value: folder.name, ok: 'Сохранить', icon: 'folder' }); if (name) { await commit(() => { folder.name = name.slice(0, 60); }); showList(); } }, { class: 'vfolder-tool', onclick: (e) => e.stopPropagation() }),
    iconButton('trash', 'Удалить папку', async () => {
      if (!(await askConfirm({ title: 'Удалить папку «' + folder.name + '»?', text: docs + subs ? 'Её содержимое переедет в папку выше, ничего не пропадёт.' : '', ok: 'Удалить', danger: true }))) return;
      await commit((index) => { index.docs.forEach((d) => { if (d.folder === folder.id) d.folder = folder.parent || null; }); index.folders.forEach((f) => { if (f.parent === folder.id) f.parent = folder.parent || null; }); index.folders = index.folders.filter((f) => f !== folder); });
      showList();
    }, { class: 'vfolder-tool danger' }));
  // Кнопки в плитке не должны открывать папку.
  tile.querySelectorAll('.vfolder-tool').forEach((b) => b.addEventListener('click', (e) => e.stopPropagation(), true));
  dragSource(tile, 'folder', folder.id);
  dropTarget(tile, folder.id);
  return tile;
}

function docCard(doc, hint) {
  const [, label] = KINDS[docKind(doc)];
  const card = el('button', { type: 'button', class: 'vdoc', onclick: safe(() => showDoc(doc.id)) }, thumbOf(doc),
    el('span', { class: 'vdoc-title' }, doc.title), el('small', {}, [label, hint, doc.fields.length ? doc.fields.length + ' полей' : ''].filter(Boolean).join(' · ')));
  dragSource(card, 'doc', doc.id);
  return card;
}

function drawContent() {
  const q = safeBox.query.trim().toLowerCase(), index = safeBox.index;
  const docs = q ? index.docs.filter((d) => (d.title + ' ' + (d.fileName || '')).toLowerCase().includes(q)) : index.docs.filter(within(safeBox.cwd));
  const folders = q ? [] : index.folders.filter(within(safeBox.cwd)).sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  makeWatcher();
  const grid = [...folders.map(folderTile), ...docs.sort((a, b) => a.title.localeCompare(b.title, 'ru')).map((d) => docCard(d, q && d.folder ? folderLabel(d.folder) : ''))];
  $('vault-content').replaceChildren(...(grid.length ? [el('div', { class: 'vgrid' }, grid)]
    : [el('div', { class: 'vempty' }, icon('lock'), el('strong', {}, q ? 'Ничего не найдено' : 'Здесь пока пусто'), el('span', {}, q ? 'Поиск идёт по названиям документов.' : 'Добавьте документ или создайте папку.'))]));
}

function crumbs() {
  const part = (label, target) => { const b = el('button', { type: 'button', class: 'vcrumb', onclick: () => { safeBox.cwd = target; safeBox.query = ''; showList(); } }, label); dropTarget(b, target); return b; };
  return el('nav', { class: 'vcrumbs', 'aria-label': 'Путь' }, part(safeBox.name, null), ...folderPath(safeBox.cwd).flatMap((f) => [el('span', {}, '›'), part(f.name, f.id)]));
}

function keysPanel() {
  const keys = safeBox.meta.wraps.filter((w) => w.type === 'yubikey');
  return el('details', { class: 'card vsettings', id: 'vault-settings' }, el('summary', {}, icon('key'), 'Ключи и настройки сейфа'),
    keys.length < 2 ? el('p', { class: 'warn' }, keys.length ? 'Добавьте второй YubiKey про запас.' : 'Пока сейф открывается только кодом восстановления. Добавьте YubiKey.') : null,
    keys.map((k) => el('div', { class: 'row' }, el('span', { class: 'grow' }, k.name + ' · ' + k.rp_id), button('', 'Убрать', () => removeKey(k), 'btn danger'))),
    el('div', { class: 'row' }, button('vault-add-key', 'Добавить YubiKey', addKey), button('vault-rename', 'Переименовать сейф', renameVault),
      el('a', { class: 'btn', id: 'vault-backup', href: '/api/backup?secure=true', download: '' }, 'Бэкап сейфов'),
      el('span', { class: 'spacer' }), button('vault-remove', 'Удалить сейф', removeVault, 'btn danger')));
}

function showList() {
  ensureOpen();
  dropSecrets();
  const search = el('input', { class: 'input vsearch', id: 'vault-search', type: 'search', placeholder: 'Найти документ', value: safeBox.query, autocomplete: 'off' });
  search.addEventListener('input', () => { safeBox.query = search.value; drawContent(); });
  box().replaceChildren(allVaults(),
    el('div', { class: 'vbar' }, el('h2', { id: 'vault-name' }, icon('lock'), safeBox.name), el('span', { class: 'spacer' }),
      button('vault-add', '+ Документ', () => showForm(), 'btn-primary'),
      button('vault-new-folder', '+ Папка', async () => {
        const name = await askText({ title: 'Новая папка', ok: 'Создать', icon: 'folderPlus' });
        if (name) { await commit((index) => index.folders.push({ id: crypto.randomUUID(), name: name.slice(0, 60), parent: safeBox.cwd })); showList(); }
      }),
      button('vault-lock', 'Закрыть', showLocked)),
    el('div', { class: 'vtools' }, crumbs(), search),
    el('div', { id: 'vault-content' }), keysPanel());
  drawContent();
  if (!safeBox.thumbsRun || safeBox.thumbsRun !== safeBox.session) { safeBox.thumbsRun = safeBox.session; safe(backfillThumbs)(); }
}

function secretField(value) {
  const node = el('button', { type: 'button', class: 'secret hiddenvalue', title: 'Нажмите, чтобы показать' }, '••••••••');
  let timer;
  const hide = () => { clearTimeout(timer); node.textContent = '••••••••'; node.classList.add('hiddenvalue'); };
  node.addEventListener('click', () => {
    if (!node.classList.contains('hiddenvalue')) return hide();
    // Значение попадает в страницу только на время показа.
    node.textContent = value;
    node.classList.remove('hiddenvalue');
    timer = setTimeout(hide, revealMs());
    safeBox.timers.push(timer);
  });
  return node;
}

async function decryptFile(doc) {
  const session = safeBox.session;
  const data = await unseal(ensureOpen(session), await getBlob(doc.blob), doc.blob);
  ensureOpen(session);
  const previewable = /^(application\/pdf|image\/(png|jpeg|webp|gif))$/.test(doc.fileType);
  const url = URL.createObjectURL(new Blob([data], { type: previewable ? doc.fileType : 'application/octet-stream' }));
  safeBox.urls.push(url);
  return { url, data, previewable };
}

function showDoc(id) {
  ensureOpen();
  dropSecrets();
  const session = safeBox.session, doc = safeBox.index.docs.find((d) => d.id === id);
  if (!doc) return showList();
  const kind = docKind(doc);
  const stage = el('div', { class: 'vstage' + (doc.blob ? ' blurred' : ''), id: 'doc-preview-area' }, thumbOf(doc));
  makeWatcher();
  stage.querySelectorAll('[data-thumb]').forEach((n) => safeBox.watch.observe(n));
  const reveal = el('button', { type: 'button', class: 'btn-primary', id: 'doc-reveal', onclick: safe(async () => {
    if (!stage.dataset.shown) {
      const file = await decryptFile(doc);
      if (!file.previewable) throw new Error('Этот тип файла можно только скачать');
      stage.replaceChildren(kind === 'pdf' ? pdfViewer(await pdfOpen(file.data), { title: '', href: file.url, fileName: doc.fileName }) : el('img', { src: file.url, class: 'vfull', alt: doc.title }));
      stage.dataset.shown = '1';
    }
    stage.classList.remove('blurred');
    reveal.textContent = 'Скрыть';
    clearTimeout(stage.timer);
    stage.timer = setTimeout(() => { stage.classList.add('blurred'); reveal.textContent = 'Показать на ' + state.status.vault.reveal_secs + ' с'; }, revealMs());
    safeBox.timers.push(stage.timer);
  }) }, 'Показать на ' + state.status.vault.reveal_secs + ' с');
  reveal.addEventListener('click', () => { if (reveal.textContent === 'Скрыть') { clearTimeout(stage.timer); stage.classList.add('blurred'); reveal.textContent = 'Показать на ' + state.status.vault.reveal_secs + ' с'; } }, true);
  const where = el('select', { class: 'input', id: 'doc-folder', onchange: safe(async () => { await commit(() => { doc.folder = where.value || null; }); toast('Перенесено'); }) },
    el('option', { value: '' }, 'Корень'), safeBox.index.folders.map((f) => el('option', { value: f.id }, folderLabel(f.id))));
  where.value = doc.folder || '';
  const back = () => { safeBox.cwd = doc.folder || null; showList(); };
  box().replaceChildren(allVaults(), el('div', { class: 'vbar' }, button('doc-back', '← ' + folderLabel(doc.folder), back), el('span', { class: 'spacer' }),
    button('doc-delete', 'Удалить', async () => {
      if (!(await askConfirm({ title: 'Убрать документ из сейфа?', text: doc.title, ok: 'В корзину', danger: true }))) return;
      ensureOpen(session);
      const id = safeBox.id;
      await commit((index) => { index.docs = index.docs.filter((d) => d !== doc); });
      for (const blob of [doc.blob, doc.thumb].filter(Boolean)) await api(safePath('blob/' + blob, id), { method: 'DELETE' }).catch(() => {});
      if (session === safeBox.session) back();
    }, 'btn danger')),
    el('div', { class: 'vview' },
      doc.blob ? el('div', { class: 'vpreview' }, stage, ['image', 'pdf'].includes(kind) ? el('div', { class: 'row' }, reveal) : null,
        el('div', { class: 'row' }, kind === 'file' || kind === 'image' || kind === 'pdf' ? button('doc-download', 'Скачать расшифрованный', async () => el('a', { href: (await decryptFile(doc)).url, download: doc.fileName }).click()) : null)) : null,
      el('div', { class: 'vinfo card' },
        el('h2', { id: 'doc-title-view' }, doc.title, iconButton('edit', 'Переименовать', async () => { const name = await askText({ title: 'Название документа', value: doc.title, ok: 'Сохранить' }); if (name) { await commit(() => { doc.title = name.slice(0, 120); }); showDoc(doc.id); } }, { class: 'vrename' })),
        el('div', { class: 'row' }, el('span', { class: 'field-label' }, 'Папка'), where),
        doc.fields.map((f) => el('div', { class: 'row' }, el('span', { class: 'field-label' }, f.label || 'Поле'), secretField(f.value),
          iconButton('copy', 'Копировать', async () => { await clip.write(f.value); toast('Скопировано'); }))),
        doc.note ? el('div', { class: 'row' }, el('span', { class: 'field-label' }, 'Заметка'), secretField(doc.note)) : null,
        !doc.fields.length && !doc.note ? el('p', { class: 'hint' }, 'Только файл.') : null)));
}

function showForm() {
  ensureOpen();
  const title = el('input', { class: 'input grow', id: 'doc-title', placeholder: 'Название, например «Паспорт»' });
  const folder = el('select', { class: 'input', id: 'doc-form-folder' }, el('option', { value: '' }, 'Корень'), safeBox.index.folders.map((f) => el('option', { value: f.id }, folderLabel(f.id))));
  folder.value = safeBox.cwd || '';
  const file = el('input', { id: 'doc-file', type: 'file' });
  const note = el('textarea', { class: 'input grow', id: 'doc-note', rows: 3, placeholder: 'Заметка' });
  const fields = el('div', { id: 'doc-fields' });
  const addField = () => fields.append(el('div', { class: 'row doc-field' },
    el('input', { class: 'input', placeholder: 'Поле (Номер)' }), el('input', { class: 'input grow', placeholder: 'Значение', autocomplete: 'off' })));
  addField();
  const save = button('doc-save', 'Зашифровать и сохранить', async () => {
    if (!title.value.trim()) throw new Error('Укажите название');
    const key = ensureOpen(), session = safeBox.session;
    save.disabled = true;
    try {
      const doc = { id: crypto.randomUUID(), title: title.value.trim(), folder: folder.value || null, note: note.value,
        fields: [...fields.children].map((r) => ({ label: r.children[0].value.trim(), value: r.children[1].value })).filter((f) => f.value) };
      const picked = file.files[0];
      if (picked) {
        Object.assign(doc, { fileName: picked.name, fileType: picked.type, blob: crypto.randomUUID() });
        const bytes = await picked.arrayBuffer();
        await putBlob(doc.blob, await seal(key, bytes, doc.blob));
        await storeThumb(doc, bytes, session);
      }
      ensureOpen(session);
      await commit((index) => { index.docs.push(doc); });
      safeBox.cwd = doc.folder;
      showList();
    } finally { save.disabled = false; }
  }, 'btn-primary');
  box().replaceChildren(allVaults(), card('Новый документ', el('div', { class: 'row' }, title, folder), el('div', { class: 'row' }, file), fields,
    button('doc-add-field', '+ Скрытое поле', addField), el('div', { class: 'row' }, note), el('div', { class: 'row' }, save, button('doc-cancel', 'Отмена', showList))));
}
