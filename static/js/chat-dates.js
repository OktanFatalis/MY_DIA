// Даты в чате, как в Telegram: плашка дня (прилипает сверху при прокрутке) и календарь для перехода к дню.
const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const MONTHS_OF = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

const dayOf = (meta) => (/^\d{4}-\d{2}-\d{2}/.test(meta || '') ? meta.slice(0, 10) : '');

/** «Сегодня», «Вчера», «8 декабря», «8 декабря 2025». */
function dayLabel(day) {
  const [y, m, d] = day.split('-').map(Number);
  const now = new Date(), date = new Date(y, m - 1, d);
  const diff = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - date) / 864e5);
  if (diff === 0) return 'Сегодня';
  if (diff === 1) return 'Вчера';
  return d + ' ' + MONTHS_OF[m - 1] + (y === now.getFullYear() ? '' : ' ' + y);
}

function dateChip(day) {
  return el('div', { class: 'date-chip', 'data-date': day }, el('button', { type: 'button', title: 'Перейти к дате', onclick: () => openDatePicker(day) }, dayLabel(day)));
}

/** Узлы сообщений с плашками дней между ними. */
function withDates(messages, toNode) {
  const out = [];
  let last = '';
  messages.forEach((m, i) => {
    const day = dayOf(m.meta);
    if (day && day !== last) { out.push(dateChip(day)); last = day; }
    out.push(toNode(m, i));
  });
  return out;
}

/** Плашка для нового сообщения, если день сменился. */
function dateBefore(meta) {
  const day = dayOf(meta);
  const chips = $('chat-messages').querySelectorAll('.date-chip');
  return day && chips[chips.length - 1]?.dataset.date !== day ? dateChip(day) : null;
}

/** Календарь: дни с сообщениями можно выбрать, остальные бледные. */
function openDatePicker(start) {
  const days = new Set([...$('chat-messages').querySelectorAll('.date-chip')].map((c) => c.dataset.date));
  if (!days.size) return toast('В этом чате ещё нет дат', true);
  const sorted = [...days].sort();
  let [y, m] = (start || sorted[sorted.length - 1]).split('-').map(Number);
  const box = el('div', { class: 'tg-calendar', id: 'chat-calendar' });
  const pad = (n) => String(n).padStart(2, '0');
  const paint = () => {
    const first = new Date(y, m - 1, 1), count = new Date(y, m, 0).getDate(), shift = (first.getDay() + 6) % 7;
    const key = (d) => y + '-' + pad(m) + '-' + pad(d);
    const prev = sorted.some((d) => d < key(1)), next = sorted.some((d) => d > key(count));
    const cells = [...Array(shift)].map(() => el('span'));
    for (let d = 1; d <= count; d++) {
      const has = days.has(key(d));
      cells.push(el('button', { type: 'button', class: 'tg-day' + (has ? ' has' : '') + (key(d) === isoDate(new Date()) ? ' today' : ''), disabled: !has, id: 'chat-calendar-' + key(d),
        onclick: () => { $('chat-calendar-dialog')?.close(); goToDay(key(d)); } }, String(d)));
    }
    box.replaceChildren(el('div', { class: 'tg-cal-head' }, iconButton('left', 'Раньше', () => { if (--m < 1) { m = 12; y--; } paint(); }, { id: 'chat-calendar-prev', disabled: !prev }),
      el('strong', {}, MONTHS[m - 1] + ' ' + y), iconButton('right', 'Позже', () => { if (++m > 12) { m = 1; y++; } paint(); }, { id: 'chat-calendar-next', disabled: !next })),
      el('div', { class: 'tg-cal-week' }, ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map((w) => el('span', {}, w))), el('div', { class: 'tg-cal-grid' }, cells));
  };
  paint();
  tgAlert({ id: 'chat-calendar-dialog', title: 'Перейти к дате', body: box, ok: 'Закрыть', cancel: '' });
}

/** К первому сообщению дня. */
function goToDay(day) {
  const chip = $('chat-messages').querySelector('.date-chip[data-date="' + day + '"]');
  if (!chip) return;
  chip.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const first = chip.nextElementSibling;
  if (first) { first.classList.remove('flash'); void first.offsetWidth; first.classList.add('flash'); }
}
