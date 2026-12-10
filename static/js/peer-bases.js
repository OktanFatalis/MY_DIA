// Настройка поиска в чате: базы этого устройства и другой ноды, просмотр их файлов.
const nodeNames = () => (onPhone() ? { here: ['Телефон', 'phone'], peer: ['Ноутбук', 'laptop'] } : { here: ['Этот компьютер', 'laptop'], peer: ['Другая нода', 'phone'] });

function switchRow(id, label, note, on, toggle) {
  return el('button', { type: 'button', id, class: 'menu-row', role: 'switch', 'aria-checked': String(on), onclick: safe(() => toggle(!on)) },
    el('span', { class: 'model-text' }, el('span', {}, label), note ? el('small', {}, note) : null), el('span', { class: 'switch' + (on ? ' on' : '') }));
}

function readDialog(id, title, ...content) {
  $(id)?.close();
  const dialog = el('dialog', { id, class: 'sheet' },
    el('div', { class: 'row' }, el('h3', { class: 'grow' }, title), iconButton('close', 'Закрыть', () => dialog.close())), content);
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

/** Заметка другой ноды: только чтение, при желании — копия к себе. */
async function viewPeerFile(path) {
  const { content } = await api('/api/peer/file?' + query({ path }));
  const dialog = readDialog('peer-file', titleOf(path), el('div', { class: 'markdown sheet-body' }, renderMarkdown(content, dirOf(path))),
    el('div', { class: 'row' }, textButton('copy', 'Копия в заметки', async () => { dialog.close(); await createNote('notes', titleOf(path) + ' (копия)', content); }, { class: 'btn-primary', id: 'peer-copy' })));
}

async function viewBase(where, base) {
  let paths;
  if (where === 'peer') paths = await api('/api/peer/tree?' + query({ base: base.id }));
  else {
    await loadTree();
    const folder = base.id === 'calendar' ? 'notes/Календарь' : base.id;
    paths = files.entries.filter((e) => !e.dir && e.path.startsWith(folder + '/') && !isSidecar(e.path)).map((e) => e.path);
  }
  const list = el('div', { class: 'sheet-body', id: 'base-files' });
  const filter = el('input', { class: 'input', type: 'search', placeholder: 'Найти по названию' });
  const open = async (path) => {
    if (where === 'peer') { if (!isText(path)) throw new Error('Открыть можно только текстовые заметки'); return viewPeerFile(path); }
    document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    return openFile(path);
  };
  const draw = () => {
    const q = filter.value.trim().toLowerCase();
    const found = paths.filter((p) => p.toLowerCase().includes(q)).slice(0, 300);
    list.replaceChildren(...(found.length ? found.map((p) => el('button', { type: 'button', class: 'item', title: p, onclick: safe(() => open(p)) },
      titleOf(p), el('small', {}, dirOf(p)))) : [el('p', { class: 'hint' }, 'Пусто')]));
  };
  filter.addEventListener('input', draw);
  draw();
  readDialog('base-view', baseName(base.id) + ' · ' + nodeNames()[where][0], filter, list);
}

async function searchPanel(box, menu) {
  const [own, pair] = await Promise.all([api('/api/bases'), api('/api/pair')]);
  let theirs = null, problem = '';
  const draw = () => {
    const on = useSearch(), names = nodeNames();
    const all = own.map((b) => b.id);
    const picked = new Set(bases.selected || all);
    const peer = new Set(bases.peer);
    const row = (where, base, set, apply) => {
      const check = el('input', { type: 'checkbox', checked: set.has(base.id), disabled: !on, id: 'pick-base-' + where + '-' + base.id.replace('/', '-') });
      check.addEventListener('change', () => { if (check.checked) set.add(base.id); else set.delete(base.id); apply([...set]); draw(); });
      return el('div', { class: 'base-row' }, el('label', { class: 'grow base-label' }, check, el('span', {}, baseName(base.id)), el('small', { class: 'hint' }, String(base.files))),
        iconButton('eye', 'Посмотреть', () => viewBase(where, base)));
    };
    const head = (where) => el('div', { class: 'model-group' }, el('span', { class: 'place-icon ' + where }, icon(names[where][1])), ' ' + names[where][0]);
    box.replaceChildren(...[
      switchRow('search-toggle', 'Искать в базе', 'Подмешивать найденные заметки в ответ', on, (value) => { setSearch(value); toast(value ? 'Поиск по базе включён' : 'Без поиска по базе'); draw(); }),
      head('here'), ...own.map((b) => row('here', b, picked, (list) => saveBases(list, all.length))),
      pair.peer ? head('peer') : null,
      ...(theirs ? theirs.map((b) => row('peer', b, peer, (list) => saveBases(bases.selected, all.length, list))) : []),
      pair.peer && !theirs ? el('div', { class: 'hint model-offline' }, problem || 'Загружаю…') : null,
      pair.peer ? null : el('div', { class: 'hint model-offline' }, 'Подключите другие устройства в «Настройках → Хранилище и рой», чтобы искать и в их базах.'),
      textButton('plus', 'Новая база', async () => { menu.close(); await createBase(); }, { id: 'base-new', class: 'btn menu-item' }),
    ].filter(Boolean));
    menu.place();
  };
  draw();
  if (pair.peer) {
    try { theirs = await api('/api/peer/bases'); } catch (e) { problem = e.message; }
    if (menu.isConnected) draw();
  }
}
