// Режим хранения: открытый или зашифрованный. Выбирается при первом запуске и в «Настройках».
const lockNow = async () => {
  const info = await api('/api/lock');
  if (!info.encrypted && !info.password) return;
  await flushSave().catch(() => {});
  await lockApi('lock');
  location.reload();
};

/** Что обещает каждый режим на этом устройстве. */
function modeTexts(info) {
  const strong = info.available;
  return {
    open: ['unlock', 'Открытый', 'Приложение открывается сразу, без пароля. Файлы лежат на устройстве как есть. Подходит, если устройство только ваше и защищено экраном блокировки.'],
    secure: strong
      ? ['lock', 'Зашифрованный', 'Все файлы и их имена шифруются на диске: AES-256-GCM, ключ получается из пароля (scrypt). Пароль нужен при каждом запуске и после простоя. 256-битное симметричное шифрование устойчиво к квантовым компьютерам.']
      : ['lock', 'С паролем на вход', 'Приложение открывается только по паролю (хранится как хеш Argon2id) и запирается после простоя и выхода из приложения. Сами файлы на телефоне шифрует Android; собственное шифрование файлов приложением — следующий этап.'],
  };
}

const isSecure = (info) => info.encrypted || info.password;

/** Новый пароль и повтор; для диска показывается ключ восстановления. */
async function setupSecure(info) {
  const first = passwordInput('encrypt-password', info.available ? 'Пароль (от 10 символов)' : 'Пароль (от 6 символов)');
  const second = passwordInput('encrypt-repeat', 'Ещё раз');
  const done = await formDialog({ id: 'mode-modal', icon: 'lock', title: 'Придумайте пароль', ok: info.available ? 'Зашифровать' : 'Включить', focus: first,
    body: [field('Пароль', first), field('Повтор', second), el('p', { class: 'hint' }, info.available
      ? 'Пароль забыть нельзя: без него и без ключа восстановления данные не открыть. Ключ покажу один раз.'
      : 'Если забудете пароль, данные приложения придётся стирать вместе с ним.')],
    submit: async () => {
      if (first.value !== second.value) throw new Error('Пароли не совпадают');
      if (info.available) return lockApi('enable', first.value);
      await lockApi('gate_enable', first.value);
      return {};
    } });
  if (!done) return false;
  if (done.recovery) showRecovery(done.recovery);
  return true;
}

async function dropSecure(info) {
  const password = passwordInput('decrypt-password', 'Пароль');
  const done = await formDialog({ id: 'mode-modal', icon: 'unlock', title: 'Перейти в открытый режим', ok: 'Выключить защиту', danger: true, focus: password,
    body: [el('p', { class: 'modal-text' }, info.available ? 'Файлы снова будут лежать на диске открытыми.' : 'Приложение будет открываться без пароля.'), field('Текущий пароль', password)],
    submit: async () => { await lockApi(info.available ? 'disable' : 'gate_disable', password.value); return true; } });
  return !!done;
}

/** Две крупные плитки. choose вызывается с 'open' или 'secure'. */
function modeTiles(info, choose) {
  const texts = modeTexts(info), now = isSecure(info) ? 'secure' : 'open';
  return el('div', { class: 'mode-tiles', id: 'mode-tiles' }, ['open', 'secure'].map((id) => {
    const [mark, title, text] = texts[id];
    return el('button', { type: 'button', id: 'mode-' + id, class: 'mode-tile' + (id === now ? ' active' : ''), 'aria-pressed': String(id === now), onclick: safe(() => choose(id)) },
      el('span', { class: 'mode-mark' }, icon(mark)), el('strong', {}, title), el('span', { class: 'mode-text' }, text), id === now ? el('span', { class: 'mode-now' }, 'сейчас') : null);
  }));
}

async function modeCard() {
  const [info, pair] = await Promise.all([api('/api/lock'), api('/api/pair')]);
  const card = section('mode-card', 'lock', 'Режим хранения');
  const choose = async (id) => {
    if (id === (isSecure(info) ? 'secure' : 'open')) return;
    if (id === 'secure' ? await setupSecure(info) : await dropSecure(info)) { localStorage.setItem('mydia-mode', id); await showSettings(); }
  };
  card.append(modeTiles(info, choose));
  if (isSecure(info)) {
    card.append(el('div', { class: 'row' },
      el('button', { type: 'button', class: 'btn-primary', id: 'lock-button', onclick: safe(lockNow) }, 'Запереть сейчас'),
      info.encrypted ? el('a', { class: 'btn', id: 'encrypted-backup-button', href: '/api/backup?encrypted=true', download: '' }, 'Зашифрованный бэкап') : null),
    info.encrypted ? el('p', { class: 'hint' }, 'Открыто: ' + info.folder + '. Шифротекст: ' + info.cipher) : null);
  }
  if (!info.available && !window.MyDiaAndroid) card.append(el('p', { class: 'hint' }, 'Для шифрования диска: sudo apt install gocryptfs'));
  card.append(el('p', { class: 'hint', id: 'channel-note' }, 'Связь между устройствами: ' + pair.channel + '.'));
  return card;
}

/** При первом запуске предлагаем выбрать режим; закрытие окна — «открытый». */
async function firstMode() {
  if (localStorage.getItem('mydia-mode')) return;
  const info = await api('/api/lock');
  if (isSecure(info)) return localStorage.setItem('mydia-mode', 'secure');
  await new Promise((resolve) => {
    const view = sheet('first-mode', 'lock', 'Как хранить данные?', el('div', { class: 'modal-form' },
      el('p', { class: 'hint' }, 'Это можно поменять в «Настройках → Режим хранения».'),
      modeTiles(info, async (id) => {
        view.close();
        if (id === 'secure' && !(await setupSecure(info))) return;
        localStorage.setItem('mydia-mode', id);
      })), resolve);
  });
  localStorage.setItem('mydia-mode', localStorage.getItem('mydia-mode') || 'open');
}
