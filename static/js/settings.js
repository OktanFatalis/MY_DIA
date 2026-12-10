// Настройки.
const section = (id, name, title, ...content) => el('div', { class: 'card', id }, el('h2', {}, icon(name), title), content);

function providerRow(p) {
  const url = el('input', { class: 'input grow', id: 'url-' + p.id, value: p.url });
  const model = el('input', { class: 'input grow', id: 'model-' + p.id, value: p.model });
  const key = el('input', { class: 'input grow', id: 'key-' + p.id, type: 'password', autocomplete: 'off', placeholder: p.has_key ? 'сохранён' : 'API-ключ' });
  const row = (label, input) => el('div', { class: 'row' }, el('span', { class: 'field-label' }, label), input);
  return el('details', { class: 'provider', id: 'provider-' + p.id },
    el('summary', {}, icon(p.cloud ? 'cloud' : 'cpu'), p.name),
    row('Адрес', url), row('Модель', model), row('Ключ', key),
    el('div', { class: 'row' },
      textButton('check', 'Сохранить', async () => {
        const body = { id: p.id, url: url.value, model: model.value };
        if (key.value) body.key = key.value;
        await api('/api/settings', { json: body });
        toast('Сохранено');
        await showSettings();
      }, { class: 'btn-primary' }),
      p.has_key && textButton('trash', 'Удалить ключ', async () => { await api('/api/settings', { json: { id: p.id, key: '' } }); await showSettings(); }, { class: 'btn danger' })));
}

async function accessCard() {
  const { disk } = await api('/api/lock');
  const token = el('div', { class: 'link-text', id: 'token-value', hidden: true });
  return section('backup-card', 'download', 'Бэкап и доступ',
    el('div', { class: 'row' },
      el('a', { class: 'btn', id: 'backup-button', href: '/api/backup', download: '' }, icon('download'), 'Скачать бэкап'),
      textButton('bulb', 'Показать обучение', () => showTour(), { id: 'tour-button' }),
      textButton('key', 'Токен', async () => { token.textContent = (await api('/api/token')).token; token.hidden = false; }, { id: 'token-button' }),
      disk ? el('a', { class: 'btn', id: 'encrypted-backup-button', href: '/api/backup?encrypted=true', download: '' }, 'Зашифрованный бэкап') : null),
    token, el('p', { class: 'hint' }, state.status.data_dir));
}

/** Индекс, базы знаний и обогащение — всё, что готовит данные для поиска. */
async function vectorCard() {
  const parts = await Promise.all([indexCard(), basesCard(), enrichCard()]);
  return section('vector-card', 'database', 'Векторизация данных', parts.filter(Boolean).map((card) => {
    const head = card.firstElementChild;
    const block = el('div', { class: 'sub-block', id: card.id }, el('h3', {}, head.textContent));
    block.append(...[...card.childNodes].filter((node) => node !== head));
    return block;
  }));
}

async function showSettings() {
  await loadStatus();
  const cards = await Promise.all([spaceCard(), syncStateCard(), swarmCard(), mediaPrefsCard(), modelsCard(), vectorCard(), audioCard(), importCard(), pluginsCard(), accessCard()]);
  if (state.view !== 'settings') return;
  const scroll = $('settings-root').scrollTop;
  $('settings-root').replaceChildren(...cards.filter(Boolean).map(foldCard),
    el('button', { type: 'button', class: 'btn', id: 'logout-button', onclick: safe(lockNow) }, 'Выйти'));
  $('settings-root').scrollTop = scroll;
}

/** Настройки аккордеоном: видно только название раздела, нажатие раскрывает его целиком. */
const openCards = () => new Set(JSON.parse(localStorage.getItem('mydia-open-cards') || '[]'));
function foldCard(card) {
  const head = card.firstElementChild;
  if (head?.tagName !== 'H2' || !card.id) return card;
  card.classList.add('fold');
  card.classList.toggle('open', openCards().has(card.id));
  head.tabIndex = 0;
  head.setAttribute('role', 'button');
  head.append(el('span', { class: 'fold-arrow' }, icon('down')));
  const toggle = () => {
    const set = openCards();
    card.classList.toggle('open');
    if (card.classList.contains('open')) set.add(card.id); else set.delete(card.id);
    localStorage.setItem('mydia-open-cards', JSON.stringify([...set]));
  };
  head.addEventListener('click', toggle);
  head.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
  return card;
}

views.settings = { show: showSettings };
