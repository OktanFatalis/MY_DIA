// Экран разблокировки, шифрование диска и локальные серверы моделей.
const lockApi = (action, password) => api('/api/lock', { json: { action, password } });

function passwordInput(id, placeholder) {
  return el('input', { class: 'input grow', id, type: 'password', autocomplete: 'off', placeholder });
}

/** true — данные заперты и показан экран ввода пароля. */
async function showLockScreen() {
  const info = await api('/api/lock');
  if (!info.locked) return false;
  const spaces = await api('/api/spaces');
  const login = spaces.login && !info.encrypted ? spaceInput('unlock-login', 'Логин', 'username') : null;
  const password = passwordInput('unlock-password', info.encrypted ? 'Пароль шифрования' : 'Пароль');
  const submit = el('button', { id: 'unlock-button', class: 'btn-primary' }, 'Открыть');
  if (login) login.value = savedLogin();
  const finger = login ? fingerprintRows(spaces) : { rows: [], remember: async () => {} };
  const form = el('form', { class: 'card', id: 'unlock-form' },
    el('h2', {}, info.encrypted ? 'Данные зашифрованы' : spaces.spaces.find((s) => s.id === spaces.active).name),
    login, el('div', { class: 'row' }, password, submit), ...finger.rows,
    // Телефон может отсканировать QR с открытого устройства; здесь QR не показывается.
    window.MyDiaAndroid ? scanButton('Войти по QR', 'unlock-scan') : null,
    el('button', { type: 'button', class: 'btn', id: 'unlock-spaces', onclick: safe(showSpaces) }, 'Другое пространство'));
  form.addEventListener('submit', safe(async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try {
      if (login) {
        await spacesApi({ action: 'open', id: spaces.active, login: login.value, password: password.value });
        rememberLogin(login.value);
        await finger.remember(password.value);
      } else await lockApi('unlock', password.value);
      location.reload();
    }
    finally { submit.disabled = false; }
  }));
  document.body.append(el('div', { id: 'lock-screen' }, form));
  (login && !login.value ? login : password).focus();
  return true;
}

function showRecovery(key) {
  const screen = el('div', { id: 'lock-screen' }, el('div', { class: 'card' },
    el('h2', {}, 'Ключ восстановления'),
    el('p', {}, 'Запишите и храните отдельно от ноутбука. Он открывает данные, если пароль забыт. Больше он не покажется.'),
    el('div', { class: 'recovery-code', id: 'master-key' }, key),
    el('div', { class: 'row' }, el('button', { class: 'btn-primary', id: 'master-key-ok', onclick: () => screen.remove() }, 'Ключ записан'))));
  document.body.append(screen);
}
