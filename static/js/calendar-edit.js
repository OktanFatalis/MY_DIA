// Календарь: карточка события, быстрое создание, редактор и импорт .ics.
const CAL_REPEATS = [['', 'Не повторять'], ['daily', 'Ежедневно'], ['weekly', 'Еженедельно'], ['weekdays', 'По будням'], ['monthly', 'Ежемесячно'], ['yearly', 'Ежегодно']];

/** После изменения файла: закрыть его в редакторе заметок и перечитать календарь. */
async function calChanged(path) {
  if (path && files.path === path) closeFile();
  await loadTree();
  await calLoad();
}

async function calSave(data) {
  const { path } = data;
  await api('/api/events' + (path ? '/one' : ''), { method: path ? 'PUT' : 'POST', json: data });
  await calChanged(path);
}

/** Перенос или растягивание; у серии сдвигается вся серия. */
async function calMove(ev, s, e) {
  if (ev.repeat && !(await askConfirm({ title: 'Перенести всю серию?', text: ev.title, ok: 'Перенести', icon: 'repeat' }))) return calRender();
  const delta = Math.floor(s / 1440) - Math.floor(ev.s / 1440);
  const start = (calDay(ev.start) + delta) * 1440 + s % 1440;
  const { path, title, color, repeat, interval } = ev;
  try {
    await calSave({ path, title, color, repeat, interval, until: ev.until && calIso(calDay(ev.until) + delta), ...calFields(start, start + e - s, ev.allday) });
  } catch (error) {
    calRender(); // вернуть событие на прежнее место
    throw error;
  }
}

async function calDelete(path, title, repeat) {
  if (!(await askConfirm({ title: repeat ? 'Удалить всю серию?' : 'Удалить событие?', text: title, ok: 'Удалить', danger: true }))) return;
  await api('/api/file?' + query({ path }), { method: 'DELETE' });
  calClosePopup();
  $('calendar-editor')?.remove();
  await calChanged(path);
}

const calRead = (path) => api('/api/events/one?' + query({ path }));
const calClosePopup = () => $('calendar-popup')?.remove();
const calDismissPopup = () => calendar.dismissed;

async function calPopup(ev, pointer) {
  calClosePopup();
  calClearDraft();
  calendar.selected = Math.floor(ev.s / 1440);
  const swatch = el('span', { class: 'cal-swatch' });
  swatch.style.background = calColor(ev);
  const text = el('div', { id: 'calendar-popup-text' });
  const repeat = CAL_REPEATS.find(([id]) => id === ev.repeat);
  const box = el('div', { id: 'calendar-popup', class: 'cal-popup' },
    el('div', { class: 'cal-bar' },
      iconButton('edit', 'Изменить', async () => { calClosePopup(); calEditor({ ...await calRead(ev.path), path: ev.path }); }, { id: 'calendar-popup-edit' }),
      iconButton('file', 'Открыть заметку', () => openFile(ev.path), { id: 'calendar-popup-open' }),
      iconButton('mic', 'Изменить голосом', () => { calClosePopup(); return calVoice({ date: ev.date, time: ev.time, path: ev.path, title: ev.title }); }, { id: 'calendar-popup-voice' }), iconButton('note', 'Дневник', () => openJournal(ev.date), { id: 'calendar-popup-journal' }),
      iconButton('trash', 'Удалить', () => calDelete(ev.path, ev.title, ev.repeat), { id: 'calendar-popup-delete', class: 'danger' }),
      iconButton('close', 'Закрыть', calClosePopup, { id: 'calendar-popup-close' })),
    el('h2', {}, swatch, el('span', {}, ev.title)),
    el('div', { class: 'cal-popup-when' }, calWhen(ev.s, ev.e, ev.allday)),
    ev.repeat ? el('div', { class: 'cal-popup-repeat' }, icon('repeat'), repeat[1]) : null,
    text);
  document.body.append(box);
  const place = () => {
    if (calNarrow()) return;
    box.style.left = calClamp(pointer.clientX - box.offsetWidth / 2, 8, innerWidth - box.offsetWidth - 8) + 'px';
    box.style.top = calClamp(pointer.clientY + 12, 8, innerHeight - box.offsetHeight - 8) + 'px';
  };
  place();
  text.textContent = (await calRead(ev.path)).text;
  place();
}

/** Кнопка «+»: выделение на ближайшее удобное время. */
function calCreate() {
  const day = calJournalDay(), now = new Date();
  const from = day === calToday() ? calClamp(calSnap(now.getHours() * 60 + now.getMinutes() + 30), 0, 1440 - CAL.defaultMin) : 600;
  if (calendar.view === 30) return calDayDraft(day);
  calSetDraft(day, from, from + CAL.defaultMin);
  const box = document.querySelector('.cal-page-current .cal-scroll');
  box.scrollTop = calendar.scroll = Math.max(0, calendar.hour * (from / 60 - 1));
  calQuick();
}

function calDraftData(title) {
  const { day, from, to, allday } = calendar.draft;
  return { title, color: '', repeat: '', interval: 1, until: '', text: '', ...calFields(day * 1440 + from, day * 1440 + to, allday) };
}

function calQuickUpdate() {
  const label = $('calendar-quick-when'), d = calendar.draft;
  if (label) label.textContent = calWhen(d.day * 1440 + d.from, d.day * 1440 + d.to, d.allday);
}

function calQuick() {
  $('calendar-quick')?.remove();
  const title = el('input', { id: 'calendar-quick-title', placeholder: 'Название', autocomplete: 'off' });
  const save = async () => {
    if (!calendar.draft) return;
    const data = calDraftData(title.value.trim());
    calClearDraft();
    await calSave(data);
  };
  const sheet = el('form', { id: 'calendar-quick', onsubmit: safe((e) => { e.preventDefault(); return save(); }) },
    el('div', { class: 'cal-bar' },
      iconButton('close', 'Закрыть', calClearDraft, { id: 'calendar-quick-close' }), el('span', { class: 'spacer' }),
      iconButton('mic', 'Сказать голосом', () => { const d = calDraftData(''); calClearDraft(); return calVoice({ date: d.date, time: d.time, end: d.end }); }, { id: 'calendar-quick-voice' }), iconButton('note', 'Дневник', () => openJournal(calIso(calendar.draft.day)), { id: 'calendar-quick-journal' }),
      iconButton('settings', 'Все параметры', () => { const data = calDraftData(title.value.trim()); calClearDraft(); calEditor(data); }, { id: 'calendar-quick-more' }),
      iconButton('check', 'Сохранить', save, { id: 'calendar-quick-save', class: 'primary' })),
    title, el('div', { id: 'calendar-quick-when' }));
  document.body.append(sheet);
  $('view-calendar').classList.add('creating');
  calQuickUpdate();
  const mark = calendar.draft.node.getBoundingClientRect();
  if (!calNarrow()) {
    const right = mark.right + 12 + sheet.offsetWidth < innerWidth;
    sheet.style.left = calClamp(right ? mark.right + 12 : mark.left - sheet.offsetWidth - 12, 8, innerWidth - sheet.offsetWidth - 8) + 'px';
    sheet.style.top = calClamp(mark.top - 20, 8, innerHeight - sheet.offsetHeight - 8) + 'px';
  } else {
    const box = calendar.draft.node.closest('.cal-scroll');
    const hidden = mark.bottom - sheet.getBoundingClientRect().top + 16;
    if (box && hidden > 0) box.scrollTop += hidden;
  }
  // На телефоне клавиатуру не открываем, пока не нажали на название: сначала можно подвигать ручки.
  if (!matchMedia('(pointer: coarse)').matches) title.focus({ preventScroll: true });
}

function calEditor(data) {
  $('calendar-editor')?.remove();
  const start = calModel({ ...data, last: data.end.length >= 10 ? data.end.slice(0, 10) : data.date });
  const lastMin = data.allday ? start.e - 1 : start.e;
  const input = (id, type, value, title) => el('input', { id: 'calendar-' + id, class: 'input', type, value, title, 'aria-label': title });
  const title = el('input', { id: 'calendar-title-input', placeholder: 'Название', value: data.title, autocomplete: 'off' });
  const allday = el('input', { id: 'calendar-allday', type: 'checkbox', checked: data.allday });
  const fromDate = input('from-date', 'date', data.date, 'Начало');
  const fromTime = input('from-time', 'time', data.allday ? '10:00' : data.time, 'Время начала');
  const toDate = input('to-date', 'date', calIso(Math.floor(lastMin / 1440)), 'Конец');
  const toTime = input('to-time', 'time', data.allday ? '11:00' : calHm(start.e % 1440), 'Время конца');
  const repeat = el('select', { id: 'calendar-repeat', class: 'input', title: 'Повтор' }, CAL_REPEATS.map(([value, label]) => el('option', { value }, label)));
  repeat.value = data.repeat;
  const until = input('until', 'date', data.until, 'Повторять до');
  let color = data.color;
  const dots = el('div', { id: 'calendar-colors' }, ['', ...CAL.colors].map((value) => {
    const dot = el('button', { type: 'button', class: 'cal-dot' + (value === color ? ' active' : ''), title: value || 'Обычный цвет', 'aria-label': value || 'Обычный цвет' });
    dot.style.background = value || 'var(--cal-default)';
    dot.addEventListener('click', () => { color = value; dots.querySelectorAll('.cal-dot').forEach((d) => d.classList.toggle('active', d === dot)); });
    return dot;
  }));
  const text = el('textarea', { id: 'calendar-text', class: 'input', placeholder: 'Описание', value: data.text || '' });
  const sync = () => { fromTime.hidden = toTime.hidden = allday.checked; until.hidden = !repeat.value; };
  allday.addEventListener('change', sync);
  repeat.addEventListener('change', sync);
  // Перенос начала сдвигает и конец: длительность сохраняется.
  const minutes = (date, time) => calDay(date.value) * 1440 + calMins(time.value || '00:00');
  let previous = minutes(fromDate, fromTime);
  const follow = () => {
    const now = minutes(fromDate, fromTime), end = minutes(toDate, toTime) + now - previous;
    if (Number.isNaN(end)) return;
    previous = now;
    toDate.value = calIso(Math.floor(end / 1440));
    toTime.value = calHm(((end % 1440) + 1440) % 1440);
  };
  fromDate.addEventListener('change', follow);
  fromTime.addEventListener('change', follow);
  const close = () => $('calendar-editor').remove();
  const save = safe(async (e) => {
    e.preventDefault();
    const s = allday.checked ? calDay(fromDate.value) * 1440 : minutes(fromDate, fromTime);
    const end = allday.checked ? (calDay(toDate.value) + 1) * 1440 : minutes(toDate, toTime);
    if (!(end > s)) throw new Error('конец события должен быть позже начала');
    const { path, mtime } = data;
    await calSave({ path, mtime, title: title.value.trim(), text: text.value, color, repeat: repeat.value, until: until.value,
      interval: repeat.value === data.repeat ? data.interval : 1, ...calFields(s, end, allday.checked) });
    close();
  });
  const line = (name, ...nodes) => el('div', { class: 'cal-line' }, icon(name), el('div', { class: 'cal-fields' }, nodes));
  const form = el('form', { class: 'cal-modal', onsubmit: save },
    el('div', { class: 'cal-bar' },
      iconButton('close', 'Закрыть', close, { id: 'calendar-editor-close' }), el('span', { class: 'spacer' }),
      data.path ? iconButton('file', 'Открыть заметку', () => { close(); return openFile(data.path); }, { id: 'calendar-editor-open' }) : null,
      iconButton('mic', 'Сказать голосом', () => { close(); return calVoice({ date: fromDate.value, time: allday.checked ? '' : fromTime.value, end: allday.checked ? '' : toTime.value, path: data.path, title: data.title }); }, { id: 'calendar-editor-voice' }), iconButton('note', 'Дневник', () => { close(); return openJournal(fromDate.value); }, { id: 'calendar-editor-journal' }),
      data.path ? iconButton('trash', 'Удалить', () => calDelete(data.path, data.title, data.repeat), { id: 'calendar-editor-delete', class: 'danger' }) : null,
      el('button', { id: 'calendar-editor-save', class: 'icon-button primary', title: 'Сохранить', 'aria-label': 'Сохранить' }, icon('check'))),
    title,
    line('clock', el('div', { class: 'cal-when-row' }, fromDate, fromTime), el('div', { class: 'cal-when-row' }, toDate, toTime),
      el('label', { class: 'cal-check' }, allday, 'Весь день')),
    line('repeat', repeat, until),
    line('palette', dots),
    line('text', text));
  const overlay = el('div', { id: 'calendar-editor', class: 'cal-overlay' }, form);
  overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  document.body.append(overlay);
  sync();
  if (!data.path) title.focus();
}

/* ---------- Импорт .ics ---------- */

const ICS_DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

/** Время из .ics — в минуты местных «настенных» часов. */
function icsTime(prop) {
  const m = prop?.value.match(/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)\d\d(Z)?)?/);
  if (!m) return null;
  const wall = Date.UTC(m[1], m[2] - 1, m[3], m[4] || 0, m[5] || 0);
  if (!m[4]) return { allday: true, min: wall / 6e4 };
  const zone = prop.params.match(/TZID="?([^";:]+)/)?.[1];
  let moment = m[6] ? wall : null;
  if (!m[6] && zone) {
    try {
      const format = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short', timeStyle: 'medium' });
      const offset = (at) => Date.parse(format.format(at).replace(' ', 'T') + 'Z') - at;
      moment = wall - offset(wall - offset(wall));
    } catch { /* незнакомый пояс — считаем время местным */ }
  }
  if (moment === null) return { allday: false, min: wall / 6e4 };
  const local = new Date(moment);
  return { allday: false, min: calDay(isoDate(local)) * 1440 + local.getHours() * 60 + local.getMinutes() };
}

function icsLength(text) {
  const m = text?.match(/P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/);
  return m ? (m[1] || 0) * 10080 + (m[2] || 0) * 1440 + (m[3] || 0) * 60 + Number(m[4] || 0) : 0;
}

/** Правило повтора — в одну или несколько простых серий; simple = false, если что-то потерялось. */
function icsSeries(rule, start) {
  const r = Object.fromEntries(rule.split(';').map((p) => p.split('=')));
  let repeat = (r.FREQ || '').toLowerCase(), interval = Number(r.INTERVAL) || 1;
  if (!['daily', 'weekly', 'monthly', 'yearly'].includes(repeat)) return { list: [{ start }], simple: false };
  let days = r.BYDAY?.split(',') || [], starts = [start], simple = !r.BYSETPOS;
  if (['daily', 'weekly'].includes(repeat) && interval === 1 && days.join() === 'MO,TU,WE,TH,FR') { repeat = 'weekdays'; days = []; }
  if (repeat === 'weekly' && days.length) {
    const day = Math.floor(start / 1440), monday = day - calWeekday(day);
    starts = days.map((name) => {
      let first = monday + ICS_DAYS.indexOf(name);
      if (first < day) first += 7 * interval;
      return start + (first - day) * 1440;
    }).sort((a, b) => a - b);
  } else if (days.length) simple = false;
  let until = icsTime({ value: r.UNTIL || '', params: '' });
  until = until ? calIso(Math.floor(until.min / 1440)) : '';
  if (r.COUNT) {
    // Номер последнего повтора превращаем в дату окончания серии.
    const count = Number(r.COUNT), per = starts.length;
    let last = Math.floor(starts[(count - 1) % per] / 1440);
    const cycle = Math.floor((count - 1) / per) * interval;
    if (repeat === 'daily') last += cycle;
    else if (repeat === 'weekly') last += cycle * 7;
    else if (repeat === 'weekdays') for (let left = count - 1; left > 0;) { last++; if (calWeekday(last) < 5) left--; }
    else {
      const d = new Date(last * 864e5);
      last = Date.UTC(d.getUTCFullYear() + (repeat === 'yearly' ? cycle : 0), d.getUTCMonth() + (repeat === 'monthly' ? cycle : 0), d.getUTCDate()) / 864e5;
    }
    until = calIso(last);
  }
  return { list: starts.map((s) => ({ start: s, repeat, interval, until })), simple };
}

function calParseIcs(source) {
  const events = [], stack = [];
  let props = null, simplified = 0;
  for (const line of source.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n')) {
    const m = line.match(/^([A-Za-z0-9-]+)((?:;[^=;:]+=(?:"[^"]*"|[^;:])*)*):(.*)$/);
    if (!m) continue;
    const name = m[1].toUpperCase();
    if (name === 'BEGIN') { stack.push(m[3]); if (m[3] === 'VEVENT') props = {}; continue; }
    if (name !== 'END') { if (stack.at(-1) === 'VEVENT') props[name] = { params: m[2], value: m[3] }; continue; }
    if (stack.pop() !== 'VEVENT') continue;
    const start = icsTime(props.DTSTART);
    // Отменённые и отдельно изменённые повторы пропускаются.
    if (!start || props['RECURRENCE-ID'] || props.STATUS?.value === 'CANCELLED') { simplified++; continue; }
    const plain = (key) => (props[key]?.value || '').replace(/\\([\\;,nN])/g, (_, c) => (c.toLowerCase() === 'n' ? '\n' : c));
    const end = icsTime(props.DTEND)?.min ?? start.min + (icsLength(props.DURATION?.value) || (start.allday ? 1440 : CAL.defaultMin));
    const length = end > start.min ? end - start.min : start.allday ? 1440 : CAL.defaultMin;
    const series = props.RRULE ? icsSeries(props.RRULE.value, start.min) : { list: [{ start: start.min }], simple: true };
    if (!series.simple || props.EXDATE) simplified++;
    const text = [plain('LOCATION'), plain('DESCRIPTION')].filter(Boolean).join('\n\n');
    for (const { start: s, repeat = '', interval = 1, until = '' } of series.list) {
      events.push({ title: plain('SUMMARY'), text, repeat, interval, until, ...calFields(s, s + length, start.allday) });
    }
  }
  return { events, simplified };
}

async function calImport(picked) {
  const { events, simplified } = calParseIcs(await picked.text());
  if (!events.length) throw new Error('в файле нет событий');
  let created = 0, skipped = 0;
  for (let i = 0; i < events.length; i += 200) {
    const done = await api('/api/events/import', { json: { events: events.slice(i, i + 200) } });
    created += done.created;
    skipped += done.skipped;
  }
  toast('Импорт: добавлено ' + created + (skipped ? ', пропущено ' + skipped : '') + (simplified ? ', упрощено ' + simplified : ''));
  await calChanged();
}
