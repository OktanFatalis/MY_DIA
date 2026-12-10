// Пространства: начальное меню, создание, вход по логину и паролю, выгрузка.
const spacesApi = (json) => api('/api/spaces', { json });
const spaceInput = (id, placeholder, autocomplete = 'off') => el('input', { class: 'input grow', id, placeholder, autocomplete, autocapitalize: 'off', spellcheck: false });

/** Нода перезапускается на другой папке: ждём её и открываем заново. */
async function waitSpace(id) {
  $('spaces-screen')?.replaceChildren(el('div', { class: 'card' }, el('h2', {}, 'Открываю пространство…')));
  await new Promise((r) => setTimeout(r, 900));
  for (let i = 0; i < 40; i++) {
    try { if ((await api('/api/spaces')).active === id) break; } catch { /* ещё не поднялась */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  localStorage.setItem('mydia-space-seen', '1');
  localStorage.removeItem('mydia-model');
  location.hash = '';
  location.reload();
}

function spaceForm(title, ok, fields, submit, back) {
  const button = el('button', { class: 'btn-primary', id: 'space-submit' }, ok);
  const form = el('form', { class: 'card', id: 'space-form' }, el('h2', {}, title), fields,
    el('div', { class: 'row' }, el('button', { type: 'button', class: 'btn', id: 'space-back', onclick: back }, 'Назад'), button));
  form.addEventListener('submit', safe(async (e) => {
    e.preventDefault();
    button.disabled = true;
    try { await submit(); } finally { button.disabled = false; }
  }));
  return form;
}

/** Полноэкранное меню пространств. Обещание выполняется, когда остаёмся в нынешнем. */
async function showSpaces() {
  const info = await api('/api/spaces');
  $('spaces-screen')?.remove();
  const screen = el('div', { id: 'spaces-screen' });
  document.body.append(screen);
  return new Promise((resolve) => {
    const stay = () => { localStorage.setItem('mydia-space-seen', '1'); screen.remove(); resolve(); };
    const open = async (s, login = '', password = '') => {
      await spacesApi({ action: 'open', id: s.id, login, password });
      if (s.id !== info.active) return waitSpace(s.id);
      if (info.locked) return location.reload();
      return stay();
    };
    const ask = (s) => {
      const login = spaceInput('space-login', 'Логин', 'username'), password = passwordInput('space-password', 'Пароль');
      login.value = savedLogin();
      screen.replaceChildren(spaceForm(s.name, 'Войти', [s.login ? login : null, password], () => { rememberLogin(s.login ? login.value : ''); return open(s, login.value, password.value); }, list));
      (s.login ? login : password).focus();
    };
    const make = () => {
      const name = spaceInput('space-name', 'Название пространства'), login = spaceInput('space-login', 'Логин', 'username');
      const password = passwordInput('space-password', 'Пароль (от 6 символов)'), repeat = passwordInput('space-repeat', 'Пароль ещё раз');
      screen.replaceChildren(spaceForm('Новое пространство', 'Создать', [name, login, password, repeat,
        el('p', { class: 'hint' }, 'У пространства свои заметки, чаты и файлы. Логин и пароль понадобятся при каждом входе; восстановить забытый пароль нельзя.')],
        async () => {
          if (password.value !== repeat.value) throw new Error('Пароли не совпадают');
          const { id } = await spacesApi({ action: 'create', name: name.value, login: login.value, password: password.value });
          rememberLogin(login.value);
          await waitSpace(id);
        }, list));
      name.focus();
    };
    const row = (s) => el('button', { type: 'button', class: 'space-row' + (s.id === info.active ? ' active' : ''), id: 'space-' + (s.id || 'main'),
      onclick: safe(() => {
        if (s.id === info.active && !info.locked) return stay();
        // Зашифрованное на диске открывается своим экраном пароля шифрования — после перехода.
        if (s.password && !s.encrypted) return ask(s);
        return open(s);
      }) },
      el('span', { class: 'place-icon here' }, icon(s.password ? 'lock' : 'folder')),
      el('span', { class: 'model-text' }, el('span', {}, s.name), el('small', {}, [s.id === info.active ? 'открыто сейчас' : '', s.login ? 'вход по логину и паролю' : s.password ? 'вход по паролю' : 'пароль ещё не задан'].filter(Boolean).join(' · '))),
      icon('right'));
    function list() {
      screen.replaceChildren(el('div', { class: 'card', id: 'spaces-card' }, el('h2', {}, 'Пространства'), info.spaces.map(row),
        textButton('plus', 'Создать пространство', make, { id: 'space-new', class: 'btn-primary' }),
        scanButton('Подключиться по QR', 'space-join-scan'),
        info.locked ? null : el('a', { class: 'btn', id: 'space-export', href: '/api/backup', download: '' }, icon('download'), 'Выгрузить открытое пространство со всеми файлами')));
    }
    list();
  });
}

/** Задать или сменить логин и пароль нынешнего пространства. */
async function setCredentials(info) {
  const space = info.spaces.find((s) => s.id === info.active);
  const old = passwordInput('space-old', 'Нынешний пароль'), login = spaceInput('space-login', 'Логин', 'username');
  const password = passwordInput('space-password', 'Новый пароль (от 6 символов)'), repeat = passwordInput('space-repeat', 'Ещё раз');
  const done = await formDialog({ id: 'space-modal', icon: 'key', title: 'Логин и пароль', ok: 'Сохранить', focus: login,
    body: [space.password ? field('Нынешний пароль', old) : null, field('Логин', login), field('Пароль', password), field('Повтор', repeat)].filter(Boolean),
    submit: async () => {
      if (password.value !== repeat.value) throw new Error('Пароли не совпадают');
      await spacesApi({ action: 'credentials', login: login.value, password: password.value, old: old.value });
      rememberLogin(login.value);
      window.MyDiaAndroid?.fingerprintForget?.();
      return true;
    } });
  if (done) { toast('Теперь вход — по логину и паролю'); await showSettings(); }
}

async function spaceCard() {
  const info = await api('/api/spaces');
  const space = info.spaces.find((s) => s.id === info.active);
  return section('space-card', 'folder', 'Пространство: ' + space.name,
    el('div', { class: 'row' },
      textButton('folder', 'Все пространства', () => showSpaces(), { id: 'space-switch', class: 'btn-primary' }),
      textButton('key', space.login ? 'Сменить логин и пароль' : 'Задать логин и пароль', () => setCredentials(info), { id: 'space-credentials' }),
      el('a', { class: 'btn', id: 'space-download', href: '/api/backup', download: '' }, icon('download'), 'Выгрузить со всеми файлами')),
    qrControls(info), fingerprintControls(info),
    el('p', { class: 'hint' }, 'В архиве: заметки, чаты с вложениями, сейф (зашифрованным) и настройки. Без токена, ключей и пароля.'));
}

/** Название пространства в шапке; нажатие открывает меню пространств. */
async function initSpaces() {
  $('workspace-name').addEventListener('click', safe(showSpaces));
  if (!localStorage.getItem('mydia-space-seen')) await showSpaces();
  // Открытого режима нет: пространство без пароля сначала получает логин и пароль.
  const info = await api('/api/spaces');
  const space = info.spaces.find((s) => s.id === info.active);
  if (!space.password && !(await api('/api/lock')).disk) await setCredentials(info);
}

/** Вход по сети: логин и пароль, а пока их не завели — токен. */
async function prepareLogin() {
  const { login } = await (await fetch('/api/login-info')).json();
  $('login-name').hidden = $('login-password').hidden = !login;
  $('login-token').hidden = login;
}
