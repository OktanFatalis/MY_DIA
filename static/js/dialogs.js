// Свои окна вместо системных prompt/confirm: ввод, подтверждение, создание и выбор файла.

/** Окно приложения. Возвращает { box, close }; onClose вызывается при любом способе закрытия. */
function sheet(id, name, title, content, onClose) {
  $(id)?.remove();
  const box = el('dialog', { id, class: 'sheet modal' });
  const close = () => { if (box.open) box.close(); };
  box.append(el('header', { class: 'modal-head' }, el('span', { class: 'modal-badge' }, icon(name)), el('h3', {}, title), iconButton('close', 'Закрыть', close, { class: 'modal-close' })), content);
  box.addEventListener('close', () => { box.remove(); onClose?.(); });
  box.addEventListener('click', (e) => { if (e.target === box) close(); });
  document.body.append(box);
  box.showModal();
  return { box, close };
}

/**
 * Окно с полями. submit выполняется по кнопке или Enter; его ошибка показывается в окне, и оно не закрывается.
 * Обещание: результат submit или null, если окно закрыли.
 */
function formDialog({ id, icon: name, title, body, ok = 'Готово', okId = 'modal-ok', danger = false, submit, focus }) {
  return new Promise((resolve) => {
    let result = null;
    const error = el('div', { class: 'warn modal-error', role: 'alert' });
    const done = el('button', { type: 'submit', class: 'btn-primary' + (danger ? ' destructive' : ''), id: okId }, ok);
    const form = el('form', { class: 'modal-form' }, body, error,
      el('div', { class: 'modal-actions' }, el('button', { type: 'button', class: 'btn', id: 'modal-cancel', onclick: () => view.close() }, 'Отмена'), done));
    const view = sheet(id, name, title, form, () => resolve(result));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (done.disabled) return;
      done.disabled = true;
      error.textContent = '';
      try {
        const value = await submit();
        if (value !== undefined) { result = value; view.close(); }
      } catch (x) { console.error(x); error.textContent = x.message; }
      done.disabled = false;
    });
    const first = focus || (danger ? done : form.querySelector('input, select, textarea') || done);
    first.focus();
    first.select?.();
  });
}

const field = (label, input) => el('label', { class: 'modal-field' }, el('span', {}, label), input);
const textInput = (id, value = '', placeholder = '') => el('input', { class: 'input', id, value, placeholder, autocomplete: 'off', enterKeyHint: 'done' });

/** Строка текста или null. */
function askText({ title, label = 'Название', value = '', placeholder = '', ok = 'Готово', icon: name = 'edit', hint }) {
  const input = textInput('modal-input', value, placeholder);
  return formDialog({ id: 'text-modal', icon: name, title, ok, body: [field(label, input), hint ? el('p', { class: 'hint' }, hint) : null],
    submit: () => input.value.trim() || (input.focus(), undefined) });
}

/** true или false. */
async function askConfirm({ title, text, ok = 'Да', danger = false, icon: name }) {
  return !!(await formDialog({ id: 'confirm-modal', icon: name || (danger ? 'trash' : 'warning'), title, ok, danger,
    body: text ? el('p', { class: 'modal-text' }, text) : null, submit: () => true }));
}

/** Папки, в которые можно писать: заметки и свои базы. */
function folderSelect(current) {
  const list = ['notes', ...files.entries.filter((e) => e.dir && /^(notes\/|bases\/)/.test(e.path)).map((e) => e.path)];
  if (!list.includes(current)) list.push(current);
  const label = (path) => path.replace(/^notes(\/|$)/, 'Заметки$1').replace(/^bases\//, 'Базы/').replace(/\/$/, '').replaceAll('/', ' / ');
  const select = el('select', { class: 'input', id: 'modal-folder' }, list.sort((a, b) => a.localeCompare(b, 'ru')).map((p) => el('option', { value: p }, label(p))));
  select.value = current;
  return select;
}

const NEW_KINDS = {
  note: { icon: 'file', label: 'Заметка', title: 'Новая заметка', base: 'Заметка', ext: '.md' },
  board: { icon: 'board', label: 'Холст', title: 'Новый холст', base: 'Холст', ext: '.canvas' },
  folder: { icon: 'folderPlus', label: 'Папка', title: 'Новая папка', base: 'Папка', ext: '' },
};

/** Путь, которого ещё нет: «Заметка 2026-01-01», «… 2» и так далее. */
function freeName(folder, name, ext) {
  const taken = new Set(files.entries.map((e) => e.path.toLowerCase()));
  for (let n = 1; ; n++) {
    const next = n === 1 ? name : name + ' ' + n;
    if (!taken.has((folder + '/' + next + ext).toLowerCase())) return next;
  }
}

/** Одно окно для новой заметки, холста и папки: тип, название и место. */
async function newItem(start = 'note') {
  await loadTree();
  let kind = start;
  const folder = folderSelect(writableFolder());
  const input = textInput('modal-input');
  const kinds = el('div', { class: 'segmented choice', id: 'new-kind' });
  const heading = () => NEW_KINDS[kind];
  const paint = () => {
    input.placeholder = freeName(folder.value, heading().base + ' ' + isoDate(new Date()), heading().ext);
    kinds.replaceChildren(...Object.entries(NEW_KINDS).map(([id, k]) => el('button', { type: 'button', id: 'new-kind-' + id, class: id === kind ? 'active' : '', 'aria-pressed': String(id === kind),
      onclick: () => { kind = id; paint(); input.focus(); } }, icon(k.icon), el('span', {}, k.label))));
    const title = $('new-modal')?.querySelector('h3');
    if (title) title.textContent = heading().title;
  };
  folder.addEventListener('change', paint);
  paint();
  const made = await formDialog({ id: 'new-modal', icon: 'plus', title: heading().title, ok: 'Создать', focus: input,
    body: [kinds, field('Название', input), field('Где', folder)],
    submit: async () => {
      const name = input.value.trim().replace(/\.(md|canvas)$/i, '') || input.placeholder;
      const path = folder.value + '/' + name + heading().ext;
      if (kind === 'folder') await api('/api/folder', { json: { path } });
      else await api('/api/file', { method: 'PUT', json: { path, content: kind === 'note' ? '# ' + titleOf(path) + '\n\n' : '{"nodes":[],"edges":[]}', create: true } });
      return { kind, path, folder: folder.value };
    } });
  if (!made) return;
  files.folder = made.kind === 'folder' ? made.path : made.folder;
  await loadTree();
  if (made.kind === 'note') await openFile(made.path, true);
  else if (made.kind === 'board') await openBoard(made.path);
  else toast('Папка создана');
}

/** Переименование и перенос: название и папка по отдельности. */
async function askMove(path) {
  await loadTree();
  const ext = nameOf(path).match(/\.[^.]+$/)?.[0] || '';
  const input = textInput('modal-input', nameOf(path).slice(0, nameOf(path).length - ext.length));
  const folder = folderSelect(dirOf(path));
  return formDialog({ id: 'move-modal', icon: 'move', title: 'Переименовать или переместить', ok: 'Сохранить', body: [field('Название', input), field('Папка', folder)],
    submit: () => (input.value.trim() ? folder.value + '/' + input.value.trim() + ext : undefined) });
}

/** Список с поиском; возвращает выбранный элемент [значение, значок, название, пояснение]. */
function pickFromList({ title, icon: name, items, placeholder = 'Найти', empty = 'Ничего не найдено' }) {
  return new Promise((resolve) => {
    let chosen = null;
    const input = el('input', { class: 'input', id: 'modal-input', type: 'search', placeholder, autocomplete: 'off' });
    const list = el('div', { id: 'pick-list' });
    const take = (value) => { chosen = value; view.close(); };
    const matches = () => { const q = input.value.trim().toLowerCase(); return items.filter((i) => (i[2] + ' ' + i[3]).toLowerCase().includes(q)).slice(0, 80); };
    const draw = () => {
      const found = matches();
      list.replaceChildren(...(found.length ? found.map(([value, mark, label, note]) => el('button', { type: 'button', class: 'menu-row', onclick: () => take(value) },
        icon(mark), el('span', { class: 'model-text' }, el('span', {}, label), el('small', {}, note)))) : [el('p', { class: 'hint' }, empty)]));
    };
    input.addEventListener('input', draw);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && matches()[0]) { e.preventDefault(); take(matches()[0][0]); } });
    const view = sheet('pick-modal', name, title, el('div', { class: 'modal-form' }, input, list), () => resolve(chosen));
    draw();
    input.focus();
  });
}
