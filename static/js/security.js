// Экран разблокировки, шифрование диска и локальные серверы моделей.
const lockApi = (action, password) => api('/api/lock', { json: { action, password } });

function passwordInput(id, placeholder) {
  return el('input', { class: 'input grow', id, type: 'password', autocomplete: 'off', placeholder });
}

/** true — данные заперты и показан экран ввода пароля. */
async function showLockScreen() {
  const info = await api('/api/lock');
  if (!info.locked) return false;
  const password = passwordInput('unlock-password', info.encrypted ? 'Пароль шифрования' : 'Пароль');
  const submit = el('button', { id: 'unlock-button', class: 'btn-primary' }, 'Открыть');
  const form = el('form', { class: 'card', id: 'unlock-form' },
    el('h2', {}, info.encrypted ? 'Данные зашифрованы' : 'Введите пароль'), el('div', { class: 'row' }, password, submit));
  form.addEventListener('submit', safe(async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try { await lockApi('unlock', password.value); location.reload(); }
    finally { submit.disabled = false; }
  }));
  document.body.append(el('div', { id: 'lock-screen' }, form));
  password.focus();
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

async function servicesCard() {
  const list = await api('/api/services');
  if (!list.length) return null;
  return section('services-card', 'play', 'Локальные серверы',
    list.map((s) => el('div', { class: 'row' }, el('span', { class: 'state-dot' + (s.up ? ' on' : '') }), el('span', { class: 'grow' }, s.name),
      el('button', { type: 'button', class: 'btn', id: 'service-' + s.id, onclick: safe(async (e) => {
        e.target.disabled = true;
        e.target.textContent = s.up ? 'Останавливаю…' : 'Запускаю…';
        try { toast((await api('/api/services', { json: { id: s.id, start: !s.up } })).message || 'Готово'); }
        finally { await showSettings(); }
      }) }, s.up ? 'Остановить' : 'Запустить'))));
}
