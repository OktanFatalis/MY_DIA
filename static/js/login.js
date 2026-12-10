// Экран входа в пространство: логин запоминается, на телефоне — вход по отпечатку.
const savedLogin = () => localStorage.getItem('mydia-login') || '';
const rememberLogin = (login) => { if (login) localStorage.setItem('mydia-login', login.trim()); };
const fingerprint = () => (window.MyDiaAndroid?.fingerprintAvailable?.() ? window.MyDiaAndroid : null);

/** Приложение отвечает на касание пальцем: пароль, "" (сохранён) или null (отказ). */
const askFingerprint = (run) => new Promise((resolve) => { window.onFingerprint = resolve; run(); });

/** Открывает нынешнее пространство паролем из-под отпечатка. */
async function enterByFingerprint(spaces) {
  const password = await askFingerprint(() => fingerprint().fingerprintLoad());
  if (password === null) return;
  try { await spacesApi({ action: 'open', id: spaces.active, login: savedLogin(), password }); }
  catch (e) {
    // Пароль сменили на другом устройстве.
    fingerprint().fingerprintForget();
    throw new Error(e.message + '. Войдите паролем и включите отпечаток заново');
  }
  location.reload();
}

/** Строки экрана входа для телефона с датчиком: кнопка или предложение включить. */
function fingerprintRows(spaces) {
  const phone = fingerprint();
  if (!phone) return { rows: [], remember: async () => {} };
  if (phone.fingerprintSaved()) {
    // Датчик предлагается сразу, как открылся экран.
    setTimeout(safe(() => enterByFingerprint(spaces)), 300);
    return { rows: [textButton('unlock', 'Войти по отпечатку', () => enterByFingerprint(spaces), { id: 'unlock-fingerprint', class: 'btn-primary' })], remember: async () => {} };
  }
  const check = el('input', { type: 'checkbox', id: 'fingerprint-enable', checked: true });
  return { rows: [el('label', { class: 'base-label' }, check, el('span', {}, 'Дальше входить по отпечатку'))],
    remember: async (password) => { if (check.checked) await askFingerprint(() => phone.fingerprintSave(password)); } };
}

/** «Настройки → Пространство»: включить или выключить отпечаток. */
function fingerprintControls(info) {
  const phone = fingerprint();
  if (!phone) return null;
  const enable = async () => {
    const password = passwordInput('fingerprint-password', 'Пароль пространства'), login = spaceInput('fingerprint-login', 'Логин', 'username');
    login.value = savedLogin();
    const done = await formDialog({ id: 'fingerprint-modal', icon: 'unlock', title: 'Вход по отпечатку', ok: 'Дальше', focus: password, body: [field('Логин', login), field('Пароль', password)],
      submit: async () => { await spacesApi({ action: 'open', id: info.active, login: login.value, password: password.value }); return true; } });
    if (!done) return;
    rememberLogin(login.value);
    if ((await askFingerprint(() => phone.fingerprintSave(password.value))) === null) return;
    // Открывать без пароля это устройство больше не должно.
    await spacesApi({ action: 'ask-password' });
    toast('Теперь вход — по отпечатку');
    await showSettings();
  };
  return el('div', { class: 'row' }, phone.fingerprintSaved()
    ? textButton('lock', 'Отключить вход по отпечатку', async () => { phone.fingerprintForget(); await showSettings(); }, { id: 'fingerprint-off' })
    : textButton('unlock', 'Включить вход по отпечатку', enable, { id: 'fingerprint-on' }));
}
