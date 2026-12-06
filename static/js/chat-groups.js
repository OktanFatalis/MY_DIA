// Цветные группы чатов: создание, изменение, назначение.
const GROUP_COLORS = ['#e5534b', '#e8893a', '#e0b43c', '#45a766', '#3aa7b8', '#1e96eb', '#8f6bf0', '#d46aa8'];

const dot = (color) => { const d = el('span', { class: 'group-dot' }); d.style.background = color; return d; };

function renderGroupChips() {
  const box = $('chat-groups');
  const chip = (id, label, color) => {
    const node = el('button', { type: 'button', class: 'chip group-chip' + (chats.filter === id ? ' active' : ''), id: 'group-' + (id || 'all') }, color ? dot(color) : null, label);
    if (color) node.style.setProperty('--group', color);
    node.addEventListener('click', () => { chats.filter = id; renderChats(); });
    if (id) onHold(node, () => true, safe(() => editGroup(chats.groups.find((g) => g.id === id), [])));
    return node;
  };
  box.replaceChildren(...(chats.groups.length ? [chip('', 'Все'), ...chats.groups.map((g) => chip(g.id, g.name, g.color))] : []),
    el('button', { type: 'button', class: 'chip', id: 'group-add', title: 'Новая группа', onclick: safe(() => editGroup(null, [])) }, icon('plus'), chats.groups.length ? '' : 'Группа'));
}

/** Назначает группу чатам (null — убрать из группы). */
const assignGroup = async (paths, id) => {
  await changeGroups((data) => { for (const p of paths) if (id) data.of[p] = id; else delete data.of[p]; });
  stopPicking();
};

function groupMenu(anchor, paths) {
  $('chat-actions')?.close();
  const row = (id, label, color, run) => el('button', { type: 'button', class: 'menu-row', id, onclick: safe(() => { $('chat-actions').close(); return run(); }) }, color ? dot(color) : icon('close'), el('span', { class: 'model-text' }, label));
  const menu = popover('chat-actions', anchor, el('div', { class: 'model-group' }, 'В группу'),
    chats.groups.map((g) => row('to-group-' + g.id, g.name, g.color, () => assignGroup(paths, g.id))),
    textButton('plus', 'Новая группа', () => { $('chat-actions').close(); return editGroup(null, paths); }, { id: 'to-new-group', class: 'btn menu-item' }),
    paths.some((p) => chats.of[p]) ? row('to-no-group', 'Убрать из группы', null, () => assignGroup(paths, null)) : null);
  menu?.place();
}

function editGroup(group, paths) {
  let color = group?.color || GROUP_COLORS[chats.groups.length % GROUP_COLORS.length];
  const name = el('input', { class: 'input', id: 'group-name', placeholder: 'Название группы', value: group?.name || '', maxLength: 40 });
  const swatches = el('div', { class: 'swatches' }, GROUP_COLORS.map((c) => {
    const b = el('button', { type: 'button', class: 'swatch' + (c === color ? ' active' : ''), 'aria-label': 'Цвет ' + c, onclick: () => { color = c; swatches.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s === b)); } });
    b.style.background = c;
    return b;
  }));
  const save = safe(async () => {
    const title = name.value.trim();
    if (!title) throw new Error('Назовите группу');
    const id = group?.id || newId();
    await changeGroups((data) => {
      const found = data.groups.find((g) => g.id === id);
      if (found) Object.assign(found, { name: title, color }); else data.groups.push({ id, name: title, color });
      for (const p of paths) data.of[p] = id;
    });
    dialog.close();
    stopPicking();
  });
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  const dialog = readDialog('group-edit', group ? 'Группа' : 'Новая группа', name, swatches, el('div', { class: 'row' },
    group ? textButton('trash', 'Убрать группу', async () => {
      await changeGroups((data) => { data.groups = data.groups.filter((g) => g.id !== group.id); for (const [p, g] of Object.entries(data.of)) if (g === group.id) delete data.of[p]; });
      if (chats.filter === group.id) { chats.filter = ''; renderChats(); }
      dialog.close();
    }, { class: 'btn danger', id: 'group-remove' }) : null,
    el('span', { class: 'spacer' }), textButton('check', 'Сохранить', save, { class: 'btn-primary', id: 'group-save' })));
  name.focus();
}
