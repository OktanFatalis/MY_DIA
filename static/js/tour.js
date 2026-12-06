// Интерактивное обучение: затемнение, подсветка нужной кнопки с приближением и подсказка рядом.
// Открывается при первом запуске и из «Настроек». Листается кнопками, стрелками и свайпом; «Пропустить» — в любой момент.
const TOUR = [
  { mark: 'bulb', title: 'Добро пожаловать в MY_DIA', text: 'Личный дневник и база знаний: заметки, холсты, календарь, чат с ИИ и сейф. Покажу главное за минуту — нужные кнопки будут подсвечены. Пропустить можно в любой момент.' },
  { target: '#rail', title: 'Главное меню', text: 'Здесь четыре раздела: «Чат» с ИИ, «Заметки», «Календарь» и «Настройки». Переключайтесь в любой момент — всё сохраняется само.' },
  { view: 'chat', target: '#attach-button', title: 'Плюс у поля ввода', text: 'Добавьте к вопросу фото из галереи, снимок с камеры, файл или PDF, а также аудиозаметку. ИИ прочитает вложение и ответит по нему.' },
  { view: 'chat', target: '#chat-settings', title: 'Модель и поиск по заметкам', text: 'Шестерёнка выбирает модель (на устройстве или облачную), включает поиск по вашим базам и долгие рассуждения. Значок показывает, где работает модель.' },
  { view: 'chat', target: '#mic-button', title: 'Голосовой ввод', text: 'Нажмите микрофон и говорите: текст появляется по мере речи. Долгое нажатие на «отправить» и свайп вверх продолжают диктовку.' },
  { view: 'files', target: '#new-note-button', title: 'Новая заметка', text: 'Плюс создаёт заметку, холст или папку в одном окне: выберите тип, название и место. Рядом — дневник за сегодня, загрузка файлов и граф связей.' },
  { view: 'files', target: '#notes-search', title: 'Поиск по заметкам', text: 'Значок в поле переключает способ: по словам, по смыслу (найдёт и другими словами) или вопрос ИИ. Найдутся и тексты голосовых записей.' },
  { view: 'files', target: '#new-board-button', title: 'Холст', text: 'Свободная доска: карточки, стикеры, картинки, PDF, аудио и связи между ними. Долгое нажатие или правая кнопка по холсту — вставка и диктовка.' },
  { view: 'files', target: '#vault-button', title: 'Сейф', text: 'Зашифрованные документы и пароли. Можно завести несколько сейфов, раскладывать документы по папкам и открывать их кодом восстановления или ключом YubiKey. Превью документов размыты, пока вы их не откроете.' },
  { view: 'calendar', target: '#calendar-views', title: 'Календарь', text: 'День, 3 дня, неделя или месяц. Тяните дни вбок: полоса сдвигается ровно на столько, сколько протянули. Мышью — за числа дней. Стрелки листают целый период.' },
  { view: 'calendar', target: '#calendar-new, #calendar-fab', title: 'Новое событие', text: 'Плюс создаёт событие. Можно просто протянуть по сетке нужные часы. События — обычные заметки, их видно и в поиске.' },
  { view: 'settings', target: '#mode-card', title: 'Режим хранения', text: 'Открытый — приложение открывается сразу. Зашифрованный — пароль при каждом запуске, а на ноутбуке ещё и шифрование всех файлов на диске. Между устройствами данные идут по защищённому каналу с постквантовым обменом ключами.' },
  { view: 'settings', target: '#local-models-card, #speech-card', title: 'Модели на устройстве', text: 'Здесь выбирается распознавание речи (GigaAM или Whisper), скачиваются и удаляются модели. Смысловой поиск и ответы ИИ работают прямо на вашем устройстве.' },
  { mark: 'check', title: 'Готово', text: 'Это всё, что нужно для начала. Показать обучение снова можно в «Настройках» (внизу).', last: true },
];

const tour = { at: 0, layer: null, run: 0, from: null };
const visibleRect = (node) => { const r = node.getBoundingClientRect(); return r.width > 4 && r.height > 4 ? r : null; };

/** Первый видимый элемент из списка селекторов; ждём, пока раздел дорисуется. */
async function tourFind(selector, run) {
  for (let i = 0; i < 24 && run === tour.run; i++) {
    const found = [...document.querySelectorAll(selector)].find(visibleRect);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 120));
  }
  return null;
}

function tourExtra(step) {
  const phone = window.MyDiaAndroid?.modelsStatus;
  if (!step.last || !phone || JSON.parse(phone.call(window.MyDiaAndroid)).items.filter((i) => i.selected).every((i) => i.done === i.size)) return null;
  return textButton('download', 'Скачать модели для телефона', async () => {
    if (!(await allowDownload())) return;
    window.MyDiaAndroid.downloadModels();
    closeTour();
    showView('settings');
  }, { id: 'tour-download', class: 'btn' });
}

/** Приближённая копия кнопки поверх затемнения: видно, на что именно нажимать. */
function tourLens(target, rect) {
  const copy = target.cloneNode(true);
  copy.removeAttribute('id');
  copy.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  copy.querySelectorAll('input, textarea, select, button, a').forEach((n) => { n.tabIndex = -1; });
  const scale = Math.max(1, Math.min(1.45, (innerWidth * 0.84) / rect.width, (innerHeight * 0.4) / rect.height));
  const lens = el('div', { class: 'tour-lens', 'aria-hidden': 'true' }, copy);
  // Увеличенная копия не должна вылезать за экран: сдвигаем её внутрь.
  const inside = (from, size, limit) => Math.max(8 - from + (size * (scale - 1)) / 2, Math.min(0, limit - 8 - (from + size) - (size * (scale - 1)) / 2));
  Object.assign(lens.style, { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px', '--zoom': scale,
    '--dx': inside(rect.left, rect.width, innerWidth) + 'px', '--dy': inside(rect.top, rect.height, innerHeight) + 'px' });
  return [lens, scale];
}

function tourPlace(card, rect, scale) {
  const gap = 14, w = Math.min(380, innerWidth - 20);
  card.style.width = w + 'px';
  const h = card.offsetHeight;
  if (!rect) return Object.assign(card.style, { left: (innerWidth - w) / 2 + 'px', top: Math.max(10, (innerHeight - h) / 2) + 'px' });
  const grow = (rect.height * (scale - 1)) / 2;
  const below = innerHeight - rect.bottom - grow, above = rect.top - grow;
  const top = below >= h + gap + 8 || below >= above ? Math.min(innerHeight - h - 10, rect.bottom + grow + gap) : Math.max(10, rect.top - grow - gap - h);
  const left = Math.max(10, Math.min(innerWidth - w - 10, rect.left + rect.width / 2 - w / 2));
  Object.assign(card.style, { left: left + 'px', top: Math.max(10, top) + 'px' });
}

async function tourShow(index) {
  const run = ++tour.run;
  tour.at = Math.max(0, Math.min(TOUR.length - 1, index));
  const step = TOUR[tour.at], layer = tour.layer;
  const keep = layer.querySelector('.tour-lens');
  if (step.view && state.view !== step.view) { showView(step.view); await new Promise((r) => setTimeout(r, 250)); }
  const target = step.target ? await tourFind(step.target, run) : null;
  if (run !== tour.run) return;
  target?.scrollIntoView({ block: 'center', inline: 'center' });
  if (target) await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const rect = target && visibleRect(target);
  keep?.remove();
  const spot = layer.querySelector('.tour-spot'), card = layer.querySelector('.tour-card');
  const pad = 8;
  if (rect) {
    Object.assign(spot.style, { left: rect.left - pad + 'px', top: rect.top - pad + 'px', width: rect.width + pad * 2 + 'px', height: rect.height + pad * 2 + 'px', opacity: 1 });
  } else Object.assign(spot.style, { left: innerWidth / 2 + 'px', top: innerHeight / 2 + 'px', width: '0px', height: '0px', opacity: 1 });
  let scale = 1;
  if (rect) { const [lens, s] = tourLens(target, rect); scale = s; layer.append(lens); }
  const last = tour.at === TOUR.length - 1;
  card.replaceChildren(...[
    el('button', { type: 'button', class: 'tour-skip', id: 'tour-skip', onclick: closeTour }, 'Пропустить'),
    step.mark ? el('span', { class: 'tour-badge' }, icon(step.mark)) : null,
    el('div', { class: 'tour-count' }, 'Шаг ' + (tour.at + 1) + ' из ' + TOUR.length),
    el('h3', {}, step.title), el('p', {}, step.text), tourExtra(step),
    el('div', { class: 'tour-bar' }, el('span', { style: 'width:' + ((tour.at + 1) / TOUR.length * 100) + '%' })),
    el('div', { class: 'tour-actions' },
      el('button', { type: 'button', class: 'btn', id: 'tour-back', disabled: !tour.at, onclick: () => tourShow(tour.at - 1) }, 'Назад'),
      el('button', { type: 'button', class: 'btn-primary', id: 'tour-next', onclick: () => (last ? closeTour() : tourShow(tour.at + 1)) }, last ? 'Начать' : 'Далее'))].filter(Boolean));
  tourPlace(card, rect, scale);
  card.classList.remove('fresh');
  void card.offsetWidth;
  card.classList.add('fresh');
  card.querySelector('#tour-next').focus({ preventScroll: true });
}

function closeTour() {
  tour.run++;
  tour.layer?.remove();
  tour.layer = null;
  document.removeEventListener('keydown', tourKeys, true);
  removeEventListener('resize', tourResize);
  localStorage.setItem('mydia-tour', '1');
}

function tourKeys(e) {
  if (e.key === 'Escape') closeTour();
  else if (e.key === 'ArrowRight' || e.key === 'Enter') tour.at === TOUR.length - 1 && e.key === 'Enter' ? closeTour() : tourShow(tour.at + 1);
  else if (e.key === 'ArrowLeft') tourShow(tour.at - 1);
  else return;
  e.preventDefault();
  e.stopPropagation();
}

const tourResize = () => { if (tour.layer) tourShow(tour.at); };

function showTour() {
  if (tour.layer) closeTour();
  document.querySelectorAll('dialog[open]').forEach((d) => { if (d.id !== 'login-dialog') d.close(); });
  const layer = el('div', { id: 'tour', role: 'dialog', 'aria-label': 'Обучение' }, el('div', { class: 'tour-spot' }), el('div', { class: 'tour-card' }));
  layer.addEventListener('pointerdown', (e) => { tour.from = e.clientX; });
  layer.addEventListener('pointerup', (e) => {
    if (tour.from !== null && Math.abs(e.clientX - tour.from) > 70) tourShow(tour.at + (e.clientX < tour.from ? 1 : -1));
    tour.from = null;
  });
  tour.layer = layer;
  document.body.append(layer);
  document.addEventListener('keydown', tourKeys, true);
  addEventListener('resize', tourResize);
  tourShow(0);
}

/** Только при первом запуске и когда вход уже выполнен. */
async function firstRun() {
  if (localStorage.getItem('mydia-tour')) return;
  await loadStatus();
  if (!$('login-dialog').open) showTour();
}
