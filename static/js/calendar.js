// Календарь: состояние, шапка и вид «Месяц». События — обычные заметки.
const CAL = {
  views: [[1, 'День'], [3, '3 дня'], [7, 'Неделя'], [30, 'Месяц']],
  colors: ['#7986cb', '#33b679', '#8e24aa', '#e67c73', '#f6bf26', '#f4511e', '#039be5', '#616161', '#3f51b5', '#0b8043', '#d50000'],
  snap: 15, pressMs: 220, defaultMin: 60, maxHours: 23, hourMax: 200,
};
const calStored = (key, fallback) => Number(localStorage.getItem('mydia-cal-' + key)) || fallback;
const calendar = {
  view: calStored('view', innerWidth <= 760 ? 3 : 7), hour: calStored('hour', 48), anchor: 0, selected: 0,
  events: [], journal: new Set(), scroll: null, busy: 0, stale: false, sliding: false, seq: 0, draft: null,
};
ICONS.repeat = 'M4 12V9a3 3 0 0 1 3-3h12M16 3l3 3-3 3M20 12v3a3 3 0 0 1-3 3H5M8 21l-3-3 3-3';
ICONS.clock = 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2';

// Даты считаются номерами дней, время — минутами «настенных» часов: без часовых поясов.
const calDay = (iso) => Date.parse(iso + 'T00:00:00Z') / 864e5;
const calIso = (day) => new Date(day * 864e5).toISOString().slice(0, 10);
const calToday = () => calDay(isoDate(new Date()));
const calWeekday = (day) => (day + 3) % 7; // 0 — понедельник
const calMins = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const calHm = (min) => String(Math.floor(min / 60) % 24).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');
const calText = (day, options) => new Date(day * 864e5).toLocaleDateString('ru', { timeZone: 'UTC', ...options });
const calCap = (s) => s.replace(/^./, (c) => c.toUpperCase());
const calMonthStart = (day, shift = 0) => { const d = new Date(day * 864e5); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + shift, 1) / 864e5; };
const calClamp = (v, low, high) => Math.min(Math.max(v, low), high);
const calNarrow = () => innerWidth <= 760;

/** Добавляет к событию с сервера начало s и конец e в минутах. */
function calModel(raw) {
  const day = calDay(raw.date);
  const s = day * 1440 + (raw.allday ? 0 : calMins(raw.time));
  let e = raw.allday ? (calDay(raw.last) + 1) * 1440 : s + CAL.defaultMin;
  if (!raw.allday && raw.end) e = calDay(raw.last) * 1440 + calMins(raw.end.slice(-5));
  return { ...raw, s, e };
}
/** Минуты начала и конца — в поля заметки. */
function calFields(s, e, allday) {
  const first = Math.floor(s / 1440), last = Math.floor((allday ? e - 1 : e) / 1440);
  if (allday) return { date: calIso(first), time: '', allday: true, end: last > first ? calIso(last) : '' };
  return { date: calIso(first), time: calHm(s % 1440), allday: false, end: (last > first ? calIso(last) + ' ' : '') + calHm(e % 1440) };
}

function calWhen(s, e, allday) {
  const day = (min) => calText(Math.floor(min / 1440), { weekday: 'short', day: 'numeric', month: 'long' });
  const first = Math.floor(s / 1440), last = Math.floor((e - 1) / 1440);
  if (allday) return day(s) + (last > first ? ' – ' + day(e - 1) : '');
  return day(s) + ', ' + calHm(s % 1440) + ' – ' + (last > first ? day(e) + ', ' : '') + calHm(e % 1440);
}

const calLong = (ev) => ev.allday || ev.e - ev.s >= 1440;
const calOn = (day) => calendar.events.filter((ev) => ev.s < (day + 1) * 1440 && ev.e > day * 1440);
const calColor = (ev) => ev.color || 'var(--cal-default)';

/** Первый день на экране. В «Неделе» и «3 днях» это сам anchor: полосу можно остановить на любом дне. */
function calStart(anchor = calendar.anchor) {
  if (calendar.view === 30) { const first = calMonthStart(anchor); return first - calWeekday(first); }
  return anchor;
}
/** С какого дня начинать вид, когда его выбирают или переходят на «Сегодня»: неделя — с понедельника. */
const calHome = (day, view = calendar.view) => (view === 7 ? day - calWeekday(day) : day);
const calCount = () => (calendar.view === 30 ? 42 : calendar.view);
const calNeighbour = (dir) => (calendar.view === 30 ? calMonthStart(calendar.anchor, dir) : calendar.anchor + dir * calendar.view);

function calTitle() {
  const first = calStart(), last = first + calCount() - 1;
  const month = (day) => calCap(calText(day, { month: 'long' }));
  if (calendar.view === 30) return month(calendar.anchor) + ' ' + calIso(calendar.anchor).slice(0, 4);
  if (calNarrow()) return month(first) + (calIso(first).slice(0, 4) !== isoDate(new Date()).slice(0, 4) ? ' ' + calIso(first).slice(0, 4) : '');
  const full = (day) => calText(day, { day: 'numeric', month: 'long', year: 'numeric' }).replace(' г.', '');
  if (first === last) return full(first);
  return (calIso(first).slice(0, 7) === calIso(last).slice(0, 7) ? Number(calIso(first).slice(8)) : calText(first, { day: 'numeric', month: 'long' })) + ' – ' + full(last);
}

async function calLoad() {
  const seq = ++calendar.seq;
  const from = calStart(calNeighbour(-1)), to = calStart(calNeighbour(1)) + calCount();
  const events = await api('/api/events?' + query({ from: calIso(from), to: calIso(to) }));
  if (seq !== calendar.seq) return;
  calendar.events = events.map(calModel);
  calRender();
}

function calPage(anchor, side) {
  const page = el('div', { class: 'cal-page cal-page-' + side });
  page.append(...(calendar.view === 30 ? [calMonth(anchor)] : calTimeView(calStart(anchor), side !== 'current')));
  return page;
}

function calRender() {
  if (state.view !== 'calendar') return;
  if (calendar.busy || calendar.sliding) { calendar.stale = true; return; }
  calendar.stale = false;
  $('calendar-title').textContent = calTitle();
  document.querySelectorAll('.cal-view-button').forEach((b) => b.classList.toggle('active', Number(b.dataset.days) === calendar.view));
  $('calendar-track').classList.remove('animating', 'swiping');
  $('calendar-track').classList.toggle('timed', calendar.view !== 30);
  $('calendar-track').style.removeProperty('--swipe');
  $('calendar-track').replaceChildren(calPage(calendar.anchor, 'current'));
  calRestoreScroll();
  calNowLine();
  calAttachDraft();
}

function calRestoreScroll() {
  const box = $('calendar-track').querySelector('.cal-page-current .cal-scroll');
  if (!box) return;
  calendar.scroll ??= Math.max(0, calendar.hour * 7 - 20);
  calFitHour(box);
  box.scrollTop = calendar.scroll;
  box.addEventListener('scroll', () => { calendar.scroll = box.scrollTop; });
}

async function calGo(anchor = calendar.anchor, view = calendar.view) {
  calClearDraft();
  calClosePopup();
  if (view !== calendar.view) anchor = calHome(anchor, view);
  Object.assign(calendar, { anchor, view, sliding: false });
  localStorage.setItem('mydia-cal-view', view);
  calRender();
  await calLoad();
}

function calMonth(anchor) {
  const first = calStart(anchor), month = calIso(anchor).slice(0, 7);
  const height = ($('calendar-pager').clientHeight - 24) / 6;
  const limit = Math.max(1, Math.floor((height - 28) / 19));
  const cells = Array.from({ length: 42 }, (_, i) => {
    const day = first + i, iso = calIso(day);
    const items = calOn(day).sort((a, b) => calLong(b) - calLong(a) || a.s - b.s);
    const shown = items.length > limit ? Math.max(0, limit - 1) : items.length;
    const open = () => calGo(day, 1);
    const classes = ['cal-cell', iso.slice(0, 7) !== month && 'other', day === calToday() && 'today', calendar.journal.has(iso) && 'journal'];
    const cell = el('div', { class: classes.filter(Boolean).join(' ') },
      el('button', { type: 'button', class: 'cal-dnum', title: calText(day, { day: 'numeric', month: 'long' }), onclick: safe(open) }, String(Number(iso.slice(8)))),
      items.slice(0, shown).map((ev) => calChip(ev, day)),
      items.length > shown ? el('button', { type: 'button', class: 'cal-more', onclick: safe(open) }, '+' + (items.length - shown)) : null);
    cell.dataset.day = day;
    cell.addEventListener('click', safe((e) => {
      if (e.target.closest('.cal-chip, button') || calDismissPopup()) return;
      calendar.selected = day;
      return calNarrow() ? open() : calDayDraft(day);
    }));
    return cell;
  });
  return el('div', { class: 'cal-month' },
    el('div', { class: 'cal-month-head' }, Array.from({ length: 7 }, (_, i) => el('div', {}, calText(first + i, { weekday: 'short' })))),
    el('div', { class: 'cal-month-body' }, cells));
}

/** День для кнопки «Дневник»: выбранный, если виден, иначе сегодня или первый на экране. */
function calJournalDay() {
  const first = calStart(), inside = (day) => day >= first && day < first + calCount();
  if (calendar.view === 1) return calendar.anchor;
  return [calendar.selected, calToday()].find(inside) ?? first;
}

function calKeys(e) {
  if (state.view !== 'calendar' || calendar.busy || e.ctrlKey || e.metaKey || e.altKey || $('calendar-editor') || document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape') { calClosePopup(); calClearDraft(); return; }
  if (e.target.matches('input, textarea, select')) return;
  const views = { 1: 1, d: 1, 3: 3, 7: 7, w: 7, m: 30, 0: 30 };
  if (e.key === 'ArrowLeft') calShift(-1);
  else if (e.key === 'ArrowRight') calShift(1);
  else if (e.key === 't') safe(calGo)(calHome(calToday()));
  else if (views[e.key]) safe(calGo)(calendar.anchor, views[e.key]);
}

function initCalendar() {
  calendar.selected = calToday();
  calendar.anchor = calHome(calToday());
  const view = $('view-calendar');
  view.style.setProperty('--cal-hour', calendar.hour + 'px');
  const file = el('input', { type: 'file', id: 'calendar-ics-input', accept: '.ics,text/calendar', hidden: true });
  file.addEventListener('change', safe(async () => { const [picked] = file.files; if (picked) await calImport(picked); file.value = ''; }));
  view.append(
    el('header', { class: 'view-header', id: 'calendar-header' },
      iconButton('menu', 'Список', () => document.body.classList.add('drawer'), { class: 'menu-button' }),
      el('h1', { class: 'view-title', id: 'calendar-title' }),
      iconButton('today', 'Сегодня', () => { calendar.selected = calToday(); calendar.scroll = null; return calGo(calHome(calToday())); }, { id: 'calendar-today' }),
      iconButton('left', 'Назад', () => calShift(-1), { id: 'calendar-prev' }),
      iconButton('right', 'Вперёд', () => calShift(1), { id: 'calendar-next' }),
      el('div', { id: 'calendar-views' }, CAL.views.map(([days, label]) => {
        const button = el('button', { type: 'button', class: 'cal-view-button', onclick: safe(() => calGo(days === 30 || calendar.view === 30 ? calJournalDay() : calendar.anchor, days)) }, label);
        button.dataset.days = days;
        return button;
      })),
      iconButton('mic', 'Сказать, что изменить', () => calVoice({ date: calIso(calJournalDay()) }), { id: 'calendar-voice' }),
      iconButton('note', 'Дневник', () => openJournal(calIso(calJournalDay())), { id: 'calendar-journal' }),
      iconButton('upload', 'Импорт .ics', () => file.click(), { id: 'calendar-import' }),
      iconButton('plus', 'Новое событие', () => calCreate(), { id: 'calendar-new', class: 'primary' }),
      file),
    el('div', { id: 'calendar-pager' }, el('div', { id: 'calendar-track' })),
    iconButton('plus', 'Новое событие', () => calCreate(), { id: 'calendar-fab' }),
    iconButton('mic', 'Сказать, что изменить', () => calVoice({ date: calIso(calJournalDay()) }), { id: 'calendar-voice-fab' }));
  calGestures($('calendar-pager'));
  document.addEventListener('keydown', calKeys);
  document.addEventListener('pointerdown', (e) => {
    if (state.view !== 'calendar' || !e.isPrimary) return;
    // Нажатие мимо карточки события только закрывает её, не создавая нового.
    calendar.dismissed = Boolean($('calendar-popup')) && !e.target.closest('#calendar-popup');
    if (!e.target.closest('#calendar-popup, .cal-event, .cal-chip')) calClosePopup();
    if (!e.target.closest('.cal-selection, #calendar-quick, .cal-col, .cal-cell, .cal-allday-cell, #calendar-editor')) calClearDraft();
  }, true);
  let width = innerWidth;
  addEventListener('resize', () => { if (innerWidth !== width) { width = innerWidth; calClosePopup(); calRender(); } });
  const keyboard = () => document.documentElement.style.setProperty('--cal-kb', Math.max(0, innerHeight - visualViewport.height - visualViewport.offsetTop) + 'px');
  window.visualViewport?.addEventListener('resize', keyboard);
  setInterval(() => { if (state.view === 'calendar') calNowLine(); }, 60000);
}

async function showCalendar() {
  calRender();
  await flushSave().catch((e) => toast(e.message, true));
  await loadTree();
  calendar.journal = new Set(files.entries.filter((e) => e.path.startsWith('notes/Дневник/')).map((e) => titleOf(e.path)));
  await calLoad();
}

views.calendar = { show: showCalendar, leave: () => { calClearDraft(); calClosePopup(); $('calendar-editor')?.remove(); } };
