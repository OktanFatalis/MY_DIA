// Модели: значок показывает, где каждая работает; для Claude Code — модель и глубина рассуждений.
const CC_NAMES = { 'qwen35-4b': 'Qwen3.5-4B', 'qwen35-9b': 'Qwen3.5-9B', qwen4: 'Qwen4-35B', default: 'По умолчанию', fable: 'Fable', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku',
  '': 'Авто', low: 'Низкий', medium: 'Средний', high: 'Высокий', xhigh: 'Очень высокий', max: 'Максимум' };
const onPhone = () => !!window.MyDiaAndroid;
const shortName = (p) => p.name.replace(/^↗ */, '');

function placeOf(p) {
  const other = onPhone() ? 'ноутбук' : 'другую ноду';
  if (p.cloud) return { group: 'cloud', icon: 'cloud', where: p.kind === 'peer' ? 'Облако · через ' + other : 'Облако' };
  if (p.kind === 'peer') return { group: 'peer', icon: 'laptop', where: 'На устройстве «' + p.name.split(' · ').pop() + '»' };
  return onPhone() ? { group: 'here', icon: 'phone', where: 'На этом телефоне' } : { group: 'here', icon: 'laptop', where: 'На этом компьютере' };
}

/** У каждой harness свой выбор модели. */
const choiceKey = (p, key) => 'mydia-cc-' + key + (p?.kind === 'qwen-code' ? '-qwen' : '');

/** Выбранные модель и усилие Claude Code (пусто — как настроено). */
function modelChoice(p) {
  const saved = (key, list) => { const v = localStorage.getItem(choiceKey(p, key)) || ''; return list?.includes(v) ? v : ''; };
  return { model: saved('model', p?.models), effort: saved('effort', p?.efforts) };
}

/** Значок места модели на шестерёнке: видно, где ответит, не открывая меню. */
function paintModelButton() {
  const p = provider(), button = $('chat-settings');
  const place = p ? placeOf(p) : { group: 'none', icon: 'warning', where: 'модель не выбрана' };
  button.dataset.place = place.group;
  button.title = 'Настройки чата' + (p ? ' · ' + shortName(p) + ' — ' + place.where : '');
  $('gear-badge').replaceChildren(icon(place.icon));
}
const paintGear = () => { if (state.status) paintModelButton(); };

/** Название выбранной модели с выбором Claude Code — для строки меню. */
function modelLabel() {
  const p = provider();
  if (!p) return 'не выбрана';
  const choice = modelChoice(p);
  return [shortName(p), choice.model && choice.model !== 'default' ? CC_NAMES[choice.model] || choice.model : '', choice.effort ? CC_NAMES[choice.effort] : ''].filter(Boolean).join(' · ');
}

function selectModel(id) {
  $('model-select').value = id;
  $('model-select').dispatchEvent(new Event('change'));
}

/** Локальные модели, которые можно выключить, чтобы устройство не грелось. */
async function localModels() {
  const list = [];
  if (onPhone()) {
    if (window.MyDiaAndroid.power) {
      const items = JSON.parse(window.MyDiaAndroid.modelsStatus()).items;
      for (const [id, name, found] of [['chat', 'Чат-модель', items.find((i) => i.chat && i.selected)], ['embed', 'Поиск по смыслу', items.find((i) => !i.chat)]]) {
        if (found) list.push({ id, name, on: !found.off && found.running, set: (on) => window.MyDiaAndroid.power(id, on) });
      }
    }
    const speech = await api('/api/speech');
    if (speech.controllable && speech.mode !== 'command') list.push({ id: 'speech', name: 'Распознавание речи', on: speech.state === 'ready' || speech.state === 'loading',
      set: (on) => api('/api/speech', { json: { action: on ? 'load' : 'unload' } }) });
  } else {
    for (const s of await api('/api/services')) list.push({ id: s.id, name: s.name, on: s.up, set: (on) => api('/api/services', { json: { id: s.id, start: on } }) });
  }
  return list;
}

function powerButton(model, redraw) {
  const label = (model.on ? 'Выключить: ' : 'Включить: ') + model.name;
  const button = el('button', { type: 'button', class: 'power-button' + (model.on ? ' on' : ''), id: 'power-' + model.id,
    title: label, 'aria-label': label, 'aria-pressed': String(model.on),
    onclick: safe(async (e) => {
      e.stopPropagation();
      button.disabled = true;
      button.classList.add('working');
      try {
        await model.set(!model.on);
        // Приложение на телефоне выключает процесс не мгновенно.
        if (onPhone()) await new Promise((r) => setTimeout(r, 900));
        toast(model.name + (model.on ? ' — выключено' : ' — включено'));
      } finally { await redraw(); }
    }) }, icon('power'));
  return button;
}

async function powerOff(list) {
  for (const m of list.filter((m) => m.on)) await m.set(false);
  if (onPhone()) await new Promise((r) => setTimeout(r, 900));
  toast('Локальные модели выключены');
}

function choiceRow(p, key, label, values, redraw) {
  const chosen = modelChoice(p)[key] || (key === 'model' ? (p.kind === 'qwen-code' ? p.base : 'default') : '');
  return el('div', { class: 'model-choices', id: 'cc-' + key }, el('span', { class: 'field-label' }, label),
    values.map((v) => el('button', { type: 'button', class: 'chip' + (v === chosen ? ' active' : ''), 'aria-pressed': String(v === chosen),
      onclick: () => { localStorage.setItem(choiceKey(p, key), v); paintModelButton(); redraw(); } }, CC_NAMES[v] || v)));
}

