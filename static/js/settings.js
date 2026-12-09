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

function modelsCard() {
  const s = state.status;
  const select = el('select', { class: 'input grow', id: 'default-model' }, s.providers.map((p) => el('option', { value: p.id }, p.name)));
  select.value = s.default_provider;
  select.addEventListener('change', safe(async () => {
    await api('/api/settings', { json: { default_provider: select.value } });
    localStorage.removeItem('mydia-model');
    $('model-select').replaceChildren();
    toast('Сохранено');
  }));
  return section('models-card', 'cpu', 'Модели', el('div', { class: 'row' }, el('span', { class: 'field-label' }, 'По умолчанию'), select), s.providers.map(providerRow));
}

function accessCard() {
  const token = el('div', { class: 'link-text', id: 'token-value', hidden: true });
  return section('backup-card', 'download', 'Бэкап и доступ',
    el('div', { class: 'row' },
      el('a', { class: 'btn', id: 'backup-button', href: '/api/backup', download: '' }, icon('download'), 'Скачать бэкап'),
      textButton('bulb', 'Показать обучение', () => showTour(), { id: 'tour-button' }),
      textButton('key', 'Токен', async () => { token.textContent = (await api('/api/token')).token; token.hidden = false; }, { id: 'token-button' })),
    token, el('p', { class: 'hint' }, state.status.data_dir));
}

async function showSettings() {
  await loadStatus();
  const cards = await Promise.all([syncStateCard(), swarmCard(), mediaPrefsCard(), speechCard(), localModelsCard(), indexCard(), basesCard(), enrichCard(), audioCard(), importCard(), phoneCard(), modelsCard(), servicesCard(), pluginsCard(), modeCard(), mapCardSettings(), accessCard()]);
  if (state.view !== 'settings') return;
  const scroll = $('settings-root').scrollTop;
  $('settings-root').replaceChildren(...cards.filter(Boolean).map(foldCard));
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
