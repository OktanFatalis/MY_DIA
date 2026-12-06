// Календарь: сетка по часам, выделение нового события и перетаскивание.
function calTimeView(first, side) {
  const days = Array.from({ length: calendar.view }, (_, i) => first + i);
  const row = (id, gutter, cells) => {
    const node = el('div', { class: id }, el('div', { class: 'cal-gutter' }, gutter), cells);
    node.style.gridTemplateColumns = (side ? '0px' : 'var(--cal-gutter)') + ' repeat(' + days.length + ', minmax(0, 1fr))';
    return node;
  };
  const head = row('cal-days', null, days.map((day) => {
    const classes = ['cal-day', day === calToday() && 'today', day === calendar.selected && 'selected', calendar.journal.has(calIso(day)) && 'journal'];
    // Нажатие на число открывает день, а в виде «День» — дневник этой даты.
    return el('button', { type: 'button', class: classes.filter(Boolean).join(' '), title: calendar.view === 1 ? 'Дневник' : 'Открыть день',
      onclick: safe(() => { calendar.selected = day; return calendar.view === 1 ? openJournal(calIso(day)) : calGo(day, 1); }) },
    el('span', { class: 'cal-weekday' }, calText(day, { weekday: 'short' })), el('span', { class: 'cal-number' }, String(Number(calIso(day).slice(8)))));
  }));
  const allday = row('cal-allday', null, days.map((day) => {
    const cell = el('div', { class: 'cal-allday-cell' }, calOn(day).filter(calLong).map((ev) => calChip(ev, day)));
    cell.dataset.day = day;
    cell.addEventListener('click', safe((e) => { if (!e.target.closest('.cal-chip') && !calDismissPopup()) calDayDraft(day); }));
    return cell;
  }));
  const hours = side ? null : Array.from({ length: 24 }, (_, h) => el('div', { class: 'cal-hour-label' }, h ? calHm(h * 60) : ''));
  const grid = row('cal-time', hours, days.map((day) => {
    const col = el('div', { class: 'cal-col' + (calWeekday(day) > 4 ? ' weekend' : '') }, Array.from({ length: 24 }, () => el('div', { class: 'cal-hour-line' })));
    col.dataset.day = day;
    calLayout(calOn(day).filter((ev) => !calLong(ev)).map((ev) => ({ ev, s: Math.max(ev.s, day * 1440), e: Math.min(ev.e, (day + 1) * 1440) })))
      .forEach((seg) => col.append(calBlock(seg, day)));
    calGridInput(col, day);
    return col;
  }));
  return [head, allday, el('div', { class: 'cal-scroll' }, grid)];
}

/** Пересекающиеся события делят ширину дня на колонки. */
function calLayout(items) {
  items.sort((a, b) => a.s - b.s || b.e - a.e);
  let group = [], ends = [], limit = 0;
  const close = () => { group.forEach((it) => { it.cols = ends.length; }); group = []; ends = []; };
  for (const it of items) {
    if (it.s >= limit) close();
    let col = ends.findIndex((end) => end <= it.s);
    if (col < 0) col = ends.length;
    const shownEnd = Math.max(it.e, it.s + CAL.snap * 2);
    ends[col] = shownEnd;
    limit = Math.max(limit, shownEnd);
    it.col = col;
    group.push(it);
  }
  close();
  return items;
}

const calOffset = (minutes) => 'calc(var(--cal-hour) * ' + (minutes / 60).toFixed(4) + ')';
function calPlace(node, from, length) {
  node.style.top = calOffset(from);
  node.style.height = calOffset(Math.max(length, CAL.snap * 2));
}

function calBlock(seg, day) {
  const { ev } = seg, from = seg.s - day * 1440;
  const range = (s, e) => calHm(s % 1440) + ' – ' + calHm(e % 1440);
  const label = el('div', { class: 'cal-event-time' }, range(ev.s, ev.e));
  const grip = seg.e === ev.e ? el('div', { class: 'cal-resize' }) : null;
  const node = el('div', { class: 'cal-event', title: ev.title }, el('div', { class: 'cal-event-title' }, ev.title), label, grip);
  calPlace(node, from, seg.e - seg.s);
  node.style.left = 'calc(' + (seg.col * 100 / seg.cols) + '% + 1px)';
  node.style.width = 'calc(' + (100 / seg.cols) + '% - 3px)';
  node.style.background = calColor(ev);
  let next = null, resizing = false, scrolled = 0;
  const reset = () => { calPlace(node, from, seg.e - seg.s); node.style.transform = ''; label.textContent = range(ev.s, ev.e); };
  calPressDrag(node, {
    start: (e) => { next = null; resizing = e.target === grip; scrolled = node.closest('.cal-scroll').scrollTop; },
    move: (e, dx, dy) => {
      let shift = Math.round((dy + node.closest('.cal-scroll').scrollTop - scrolled) / calendar.hour * 60 / CAL.snap) * CAL.snap;
      if (resizing) {
        const end = calClamp(ev.e + shift, ev.s + CAL.snap, (day + 1) * 1440);
        next = [ev.s, end];
        calPlace(node, from, end - seg.s);
      } else {
        shift = calClamp(shift, -from, 1440 - Math.min(from + CAL.snap, 1440) - (seg.e === ev.e ? seg.e - seg.s - CAL.snap : 0));
        const own = node.parentElement, col = calUnder(e, '.cal-page-current .cal-col', true) || own;
        const delta = (Number(col.dataset.day) - day) * 1440 + shift;
        next = [ev.s + delta, ev.e + delta];
        calPlace(node, from + shift, seg.e - seg.s);
        node.style.transform = 'translateX(' + (col.getBoundingClientRect().left - own.getBoundingClientRect().left) + 'px)';
      }
      label.textContent = range(...next);
    },
    end: () => (next && (next[0] !== ev.s || next[1] !== ev.e) ? calMove(ev, ...next) : reset()),
    cancel: reset,
  });
  node.addEventListener('click', safe((e) => { if (!node.dataset.moved) calPopup(ev, e); }));
  return node;
}

/** Событие в строке «весь день» и в месяце; перетаскивается на другой день. */
function calChip(ev, day) {
  const timed = !calLong(ev);
  const chip = el('div', { class: 'cal-chip' + (timed ? ' timed' : ''), title: ev.title },
    timed ? el('span', { class: 'cal-chip-time' }, ev.time) : null, el('span', { class: 'cal-chip-title' }, ev.title));
  chip.style.setProperty('--cal-color', calColor(ev));
  let target = null;
  const mark = (cell) => { target?.classList.remove('drop'); target = cell; cell?.classList.add('drop'); };
  const reset = () => { mark(null); chip.style.transform = ''; };
  calPressDrag(chip, {
    move: (e, dx, dy) => { chip.style.transform = 'translate(' + dx + 'px,' + dy + 'px)'; mark(calUnder(e, '.cal-page-current :is(.cal-cell, .cal-allday-cell)')); },
    end: () => {
      const delta = target ? (Number(target.dataset.day) - day) * 1440 : 0;
      reset();
      if (delta) return calMove(ev, ev.s + delta, ev.e + delta);
    },
    cancel: reset,
  });
  chip.addEventListener('click', safe((e) => { if (!chip.dataset.moved) calPopup(ev, e); }));
  return chip;
}

function calUnder(e, selector, onlyX) {
  return [...document.querySelectorAll(selector)].find((node) => {
    const r = node.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX < r.right && (onlyX || (e.clientY >= r.top && e.clientY < r.bottom));
  });
}

/** Перетаскивание: мышью сразу, пальцем после долгого нажатия (иначе это прокрутка). */
function calPressDrag(node, { accept, instant, start, move, end, cancel }) {
  let press = null;
  const begin = (e) => { press.on = true; calendar.busy++; node.classList.add('dragging'); node.setPointerCapture(press.id); start?.(e); };
  node.addEventListener('pointerdown', (e) => {
    if (e.button || !e.isPrimary || press || (accept && !accept(e))) return;
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, on: false, moved: false };
    if (e.pointerType !== 'touch' || instant) begin(e);
    else press.timer = setTimeout(() => { if (!node.isConnected) { press = null; return; } navigator.vibrate?.(12); begin(e); }, CAL.pressMs);
  });
  node.addEventListener('pointermove', (e) => {
    if (press?.id !== e.pointerId) return;
    const dx = e.clientX - press.x, dy = e.clientY - press.y, far = Math.hypot(dx, dy);
    if (!press.on) { if (far > 8) { clearTimeout(press.timer); press = null; } return; }
    if (!press.moved && far < 5) return;
    press.moved = true;
    move(e, dx, dy);
  });
  const finish = safe(async (e) => {
    if (press?.id !== e.pointerId) return;
    const { on, moved, timer } = press;
    press = null;
    clearTimeout(timer);
    if (!on) return;
    calendar.busy--;
    node.classList.remove('dragging');
    if (moved) { node.dataset.moved = '1'; setTimeout(() => { delete node.dataset.moved; }, 300); }
    if (e.type === 'pointercancel') cancel?.();
    else await end?.(e);
    if (calendar.stale) calRender();
  });
  node.addEventListener('pointerup', finish);
  node.addEventListener('pointercancel', finish);
  node.addEventListener('touchmove', (e) => { if (press?.on && e.cancelable) e.preventDefault(); }, { passive: false });
  node.addEventListener('contextmenu', (e) => e.preventDefault());
}

const calMinutesAt = (col, y) => { const r = col.getBoundingClientRect(); return calClamp((y - r.top) / r.height * 1440, 0, 1440); };
const calSnap = (min) => Math.round(min / CAL.snap) * CAL.snap;

/** Нажатие по пустой сетке ставит час, протягивание — любой интервал. */
function calGridInput(col, day) {
  let anchor = 0, drawn = false;
  const hourAt = (y) => { const from = Math.min(Math.floor(calMinutesAt(col, y) / 30) * 30, 1440 - CAL.defaultMin); return [from, from + CAL.defaultMin]; };
  calPressDrag(col, {
    accept: (e) => !e.target.closest('.cal-event, .cal-selection'),
    start: (e) => {
      anchor = Math.min(calSnap(calMinutesAt(col, e.clientY)), 1440 - CAL.snap);
      drawn = e.pointerType === 'touch'; // долгое нажатие пальцем уже ставит выделение
      if (drawn) calSetDraft(day, ...hourAt(e.clientY));
    },
    move: (e) => {
      const at = calSnap(calMinutesAt(col, e.clientY)), from = Math.min(anchor, at), to = Math.max(anchor + (at < anchor ? 0 : CAL.snap), at);
      if (!drawn) { drawn = true; calSetDraft(day, from, to); }
      Object.assign(calendar.draft, { from, to });
      calDraw();
    },
    end: () => { if (drawn) calQuick(); },
    cancel: calClearDraft,
  });
  col.addEventListener('click', (e) => {
    if (col.dataset.moved || e.target.closest('.cal-event, .cal-selection') || calDismissPopup()) return;
    calSetDraft(day, ...hourAt(e.clientY));
    calQuick();
  });
}

function calDraw() {
  const d = calendar.draft;
  if (!d) return;
  if (!d.allday) {
    d.node.style.top = calOffset(d.from);
    d.node.style.height = calOffset(d.to - d.from);
    d.node.firstChild.textContent = calHm(d.from) + ' – ' + calHm(d.to % 1440);
  }
  calQuickUpdate();
}

function calAttachDraft() {
  const d = calendar.draft;
  if (!d) return;
  const selector = d.allday ? ':is(.cal-cell, .cal-allday-cell)' : '.cal-col';
  const home = document.querySelector('.cal-page-current ' + selector + '[data-day="' + d.day + '"]');
  if (!home) return calClearDraft();
  home.append(d.node);
}

function calClearDraft() {
  calendar.draft?.node.remove();
  calendar.draft = null;
  $('calendar-quick')?.remove();
  $('view-calendar').classList.remove('creating');
}

function calSetDraft(day, from, to, allday = false) {
  calClearDraft();
  calendar.selected = day;
  const node = el('div', { class: 'cal-selection' + (allday ? ' whole' : '') }, el('div', { class: 'cal-selection-label' }));
  calendar.draft = { day, from, to, allday, node };
  if (!allday) calDraftHandles(node);
  calAttachDraft();
  calDraw();
}

function calDayDraft(day) {
  calSetDraft(day, 0, 1440, true);
  calQuick();
}

/** Ручки меняют начало и конец, сама рамка переносится по времени и дням. */
function calDraftHandles(node) {
  for (const edge of ['top', 'bottom']) {
    const handle = el('div', { class: 'cal-handle ' + edge });
    handle.addEventListener('pointerdown', (e) => e.stopPropagation());
    calPressDrag(handle, { instant: true, move: (e) => {
      const d = calendar.draft, at = calSnap(calMinutesAt(node.parentElement, e.clientY));
      if (edge === 'top') d.from = calClamp(at, 0, d.to - CAL.snap);
      else d.to = calClamp(at, d.from + CAL.snap, 1440);
      calDraw();
    } });
    node.append(handle);
  }
  let origin = 0, target = null;
  calPressDrag(node, {
    instant: true,
    start: () => { origin = calendar.draft.from; target = null; },
    move: (e, dx, dy) => {
      const d = calendar.draft, length = d.to - d.from;
      d.from = calClamp(origin + calSnap(dy / calendar.hour * 60), 0, 1440 - length);
      d.to = d.from + length;
      target = calUnder(e, '.cal-page-current .cal-col', true) || node.parentElement;
      node.style.transform = 'translateX(' + (target.getBoundingClientRect().left - node.parentElement.getBoundingClientRect().left) + 'px)';
      calDraw();
    },
    end: () => {
      if (!target) return;
      node.style.transform = '';
      calendar.draft.day = calendar.selected = Number(target.dataset.day);
      calAttachDraft();
      calDraw();
    },
  });
}

function calNowLine() {
  document.querySelectorAll('.cal-now').forEach((n) => n.remove());
  const now = new Date();
  const col = document.querySelector('.cal-page-current .cal-col[data-day="' + calToday() + '"]');
  if (!col) return;
  const line = el('div', { class: 'cal-now' });
  line.style.top = calOffset(now.getHours() * 60 + now.getMinutes());
  col.append(line);
}
