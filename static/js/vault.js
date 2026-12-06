// Открытый сейф: создание, открытие YubiKey, документы со скрытыми полями. Список сейфов — vaults.js.
const safeBox = { id: null, name: '', master: null, key: null, meta: null, index: null, idle: null, urls: [], timers: [], session: 0 };
const box = () => $('vault-root');
const card = (title, ...content) => el('div', { class: 'card' }, el('h2', {}, title), content);
const button = (id, label, fn, cls = 'btn') => el('button', { id, type: 'button', class: cls, onclick: safe(fn) }, label);

function dropSecrets() {
  safeBox.urls.forEach((u) => URL.revokeObjectURL(u));
  safeBox.timers.forEach(clearTimeout);
  Object.assign(safeBox, { urls: [], timers: [] });
}

function lock() {
  safeBox.session++;
  safeBox.master?.fill(0);
  Object.assign(safeBox, { master: null, key: null, index: null, cwd: null, query: '' });
  safeBox.watch?.disconnect();
  clearTimeout(safeBox.idle);
  dropSecrets();
  box().replaceChildren();
}

function touch() {
  clearTimeout(safeBox.idle);
  if (safeBox.master) safeBox.idle = setTimeout(() => { lock(); safe(showLocked)(); }, state.status.vault.autolock_secs * 1000);
}

const safePath = (rest, id = safeBox.id) => '/api/secure/' + id + '/' + rest;
const saveMeta = (meta) => api(safePath('meta'), { method: 'PUT', json: meta });
const putBlob = (id, body) => api(safePath('blob/' + id), { method: 'PUT', body });
const getBlob = (id) => api(safePath('blob/' + id), { binary: true });

/** session — номер открытия: пока шло долгое действие, не должен был открыться другой сейф. */
function ensureOpen(session = safeBox.session) {
  if (!safeBox.key || session !== safeBox.session) throw new Error('Сейф закрылся — откройте его снова');
  return safeBox.key;
}

async function saveIndex() {
  await putBlob('index', await seal(ensureOpen(), enc.encode(JSON.stringify(safeBox.index)), 'index'));
}

async function openWith(master) {
  const key = await deriveKey(master, enc.encode(safeBox.meta.vault_id), 'mydia-data');
  let index = { docs: [] };
  try {
    index = JSON.parse(dec.decode(await unseal(key, await getBlob('index'), 'index')));
  } catch (e) {
    if (e.status !== 404) throw e;
  }
  Object.assign(safeBox, { master, key, index, cwd: null, query: '' });
  if (migrateIndex(index)) await saveIndex().catch((e) => console.warn(e));
  touch();
  showList();
}

async function showLocked() {
  lock();
  if (!safeBox.id) return showVaults();
  const session = safeBox.session;
  if (!window.crypto?.subtle) return box().replaceChildren(card('Сейф недоступен', el('p', {}, 'Шифрование в браузере работает только по https или на localhost.')));
  const meta = await api(safePath('meta'));
  if (session !== safeBox.session) return;
  if (!meta) return showVaults();
  safeBox.meta = meta;
  safeBox.name = meta.name || 'Основной сейф';
  const keys = meta.wraps.filter((w) => w.type === 'yubikey' && w.rp_id === location.hostname);
  const code = el('input', { class: 'input grow', id: 'vault-code', type: 'password', autocomplete: 'off', placeholder: 'Код восстановления' });
  box().replaceChildren(allVaults(), card(safeBox.name + ' · закрыт',
    keys.length ? button('vault-unlock', 'Открыть ключом YubiKey', async () => {
      checkWebAuthn();
      const { secret, credId } = await prfSecret(keys.map((k) => k.cred_id), fromB64(meta.prf_salt));
      const wrap = keys.find((k) => k.cred_id === credId);
      ensureSame(session);
      await openWith(await unwrapMaster(wrap, secret, meta.vault_id));
    }, 'btn-primary') : el('p', { class: 'hint' }, 'Для адреса ' + location.hostname + ' ключ ещё не добавлен. Откройте кодом восстановления и добавьте ключ.'),
    el('div', { class: 'row' }, code, button('vault-recover', 'Открыть кодом', async () => {
      let master;
      try { master = await unwrapMaster(meta.wraps.find((w) => w.type === 'recovery'), recoveryBytes(code.value), meta.vault_id); }
      catch { throw new Error('Неверный код восстановления'); }
      code.value = '';
      ensureSame(session);
      await openWith(master);
    }))), el('div', { class: 'row' }, button('vault-remove-locked', 'Удалить этот сейф', removeVault, 'btn danger')));
}

function showSetup(name) {
  const code = newRecoveryCode();
  const check = el('input', { class: 'input', id: 'vault-confirm', autocomplete: 'off', placeholder: 'Последние 4 символа' });
  box().replaceChildren(allVaults(), card(name + ' · код восстановления',
    el('p', {}, 'Сохраните код отдельно. Без него и без ключа документы не восстановить. У каждого сейфа код свой.'),
    el('div', { class: 'recovery-code', id: 'vault-recovery-code' }, code),
    el('div', { class: 'row' }, check, button('vault-confirm-button', 'Я сохранил код', async () => {
      if (check.value.trim().toUpperCase() !== code.slice(-4)) throw new Error('Символы не совпадают');
      const master = random(32);
      const meta = { vault_id: toB64(random(16)), version: 1, name, prf_salt: toB64(random(32)), wraps: [] };
      meta.wraps.push(await wrapMaster(master, recoveryBytes(code), meta.vault_id, 'recovery'));
      lock();
      Object.assign(safeBox, { id: crypto.randomUUID(), name, meta });
      await saveMeta(meta);
      await openWith(master);
      await saveIndex();
    }, 'btn-primary'))));
}

async function addKey() {
  const meta = safeBox.meta, session = safeBox.session;
  const name = await askText({ title: 'Новый ключ', value: 'YubiKey ' + meta.wraps.length, ok: 'Добавить', icon: 'key' });
  if (!name) return;
  const existing = meta.wraps.filter((w) => w.type === 'yubikey' && w.rp_id === location.hostname).map((w) => w.cred_id);
  const { secret, credId } = await registerKey(name, existing, fromB64(meta.prf_salt));
  ensureOpen(session);
  const wrap = await wrapMaster(safeBox.master, secret, meta.vault_id, 'yubikey');
  ensureOpen(session);
  const next = { ...meta, wraps: [...meta.wraps, { ...wrap, name, cred_id: credId, rp_id: location.hostname }] };
  await saveMeta(next);
  safeBox.meta = next;
  toast('Ключ добавлен');
  showList();
}

async function removeKey(target) {
  const session = safeBox.session;
  if (!(await askConfirm({ title: 'Убрать ключ из сейфа?', text: '«' + target.name + '» больше не сможет открывать сейф.', ok: 'Убрать', danger: true }))) return;
  ensureOpen(session);
  const next = { ...safeBox.meta, wraps: safeBox.meta.wraps.filter((w) => w !== target) };
  await saveMeta(next);
  safeBox.meta = next;
  showList();
}

function initVault() {
  ['pointerdown', 'keydown'].forEach((type) => $('view-vault').addEventListener(type, touch));
  // Свернули вкладку — сейф закрывается.
  document.addEventListener('visibilitychange', () => { if (document.hidden && safeBox.master) { lock(); safe(showLocked)(); } });
}

views.vault = { show: async () => { await loadStatus(); await showVaults(); }, leave: lock };
