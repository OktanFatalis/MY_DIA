// Список сейфов: создать, открыть, переименовать, удалить и вернуть. У каждого свой код и свои ключи.

/** Действие, начатое на экране одного сейфа, не должно попасть в другой. */
function ensureSame(session) {
  if (session !== safeBox.session) throw new Error('Сейф закрылся — откройте его снова');
}

const allVaults = () => el('div', { class: 'row' }, button('vault-all', '← Все сейфы', showVaults));
const keyNote = (v) => (v.keys ? 'YubiKey: ' + v.keys + ' · и код восстановления' : 'только код восстановления');

async function showVaults() {
  lock();
  safeBox.id = null;
  // Плагин — это чужой код в странице: открывать сейфы рядом с ним нельзя.
  if (pluginsActive()) {
    return box().replaceChildren(card('Сейфы открываются без плагинов',
      button('vault-noplugins', 'Перезапустить без плагинов', () => { sessionStorage.setItem('mydia-noplugins', '1'); location.hash = '#vault'; location.reload(); }, 'btn-primary')));
  }
  const session = safeBox.session;
  const data = await api('/api/secure/vaults');
  if (session === safeBox.session) paintVaults(data);
}

function paintVaults({ vaults, removed }) {
  const open = (id) => safe(async () => { safeBox.id = id; await showLocked(); });
  const act = async (id, action) => paintVaults(await api('/api/secure/vaults/' + id, { json: { action } }));
  box().replaceChildren(
    el('div', { class: 'row' }, button('vault-create', '+ Новый сейф', createVault, 'btn-primary'),
      el('span', { class: 'spacer' }), vaults.length || removed.length ? el('a', { class: 'btn', id: 'vault-backup', href: '/api/backup?secure=true', download: '' }, 'Бэкап всех сейфов') : null),
    vaults.length ? el('div', { class: 'doc-grid', id: 'vault-list' }, vaults.map((v) => el('button', { type: 'button', class: 'doc-card vault-card', onclick: open(v.id) },
      icon('lock'), el('strong', {}, v.name), el('small', {}, keyNote(v)))))
      : card('Сейфы для важных документов', el('p', { class: 'hint' }, 'Можно завести несколько: например, личный и рабочий. Каждый открывается своим кодом и ключами.')),
    el('p', { class: 'hint' }, 'Названия сейфов и ключей видны без ключа. Всё внутри зашифровано.'),
    removed.length ? el('details', { id: 'vault-removed' }, el('summary', {}, 'Удалённые сейфы: ' + removed.length), removed.map((v) => el('div', { class: 'row' },
      el('span', { class: 'grow' }, v.name),
      button('vault-restore-' + v.id, 'Вернуть', () => act(v.id, 'restore')),
      button('vault-purge-' + v.id, 'Стереть навсегда', async () => {
        if (await confirmName('Стереть сейф навсегда?', v.name, 'Документы в нём вернуть будет нельзя (останутся только в прежних бэкапах).', 'Стереть')) await act(v.id, 'purge');
      }, 'btn danger')))) : null);
}

async function createVault() {
  const name = await askText({ title: 'Новый сейф', placeholder: 'Например, Личные документы', ok: 'Дальше', icon: 'lock' });
  if (name) showSetup(name.slice(0, 60));
}

/** Опасное действие подтверждается названием сейфа: случайно не нажать. */
async function confirmName(title, name, text, ok) {
  const input = textInput('modal-input', '', name);
  return !!(await formDialog({ id: 'vault-modal', icon: 'trash', title, ok, danger: true, focus: input,
    body: [el('p', { class: 'modal-text' }, text), field('Введите название: ' + name, input)],
    submit: () => { if (input.value.trim() !== name.trim()) throw new Error('Название не совпадает'); return true; } }));
}

async function removeVault() {
  const { id, name, session } = safeBox;
  if (!(await confirmName('Удалить сейф?', name, 'Он попадёт в «Удалённые сейфы», откуда его можно вернуть вместе с документами.', 'Удалить'))) return;
  ensureSame(session);
  await api('/api/secure/vaults/' + id, { json: { action: 'remove' } });
  toast('Сейф удалён');
  await showVaults();
}

async function renameVault() {
  const session = safeBox.session;
  const name = await askText({ title: 'Название сейфа', value: safeBox.name, ok: 'Сохранить' });
  if (!name) return;
  ensureOpen(session);
  const next = { ...safeBox.meta, name: name.slice(0, 60) };
  await saveMeta(next);
  Object.assign(safeBox, { meta: next, name: next.name });
  showList();
}
