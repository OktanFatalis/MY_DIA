// Календарь: листание. Стрелки — на целый период, свайп — на столько дней, на сколько протянули.
/** Соседние периоды рисуются по бокам, чтобы листание было видно под пальцем. */
function calBuildSides() {
  const track = $('calendar-track');
  if (track.querySelector('.cal-page-prev')) return;
  track.prepend(calPage(calNeighbour(-1), 'prev'));
  track.append(calPage(calNeighbour(1), 'next'));
  track.querySelectorAll('.cal-scroll').forEach((box) => { box.scrollTop = calendar.scroll || 0; });
}

/** Ездят только дни: колонка часов остаётся на месте. */
const calDrag = (px) => { const track = $('calendar-track'); track.classList.add('swiping'); track.style.setProperty('--swipe', px + 'px'); };
const calSpan = () => $('calendar-pager').clientWidth - (calendar.view === 30 ? 0 : document.querySelector('.cal-page-current .cal-gutter')?.offsetWidth || 0);

function calSlide(offset, done) {
  calendar.sliding = true;
  $('calendar-track').classList.add('animating');
  calDrag(offset);
  setTimeout(done, 270);
}

/** Месяц листается целиком, остальные виды — по дням. */
const calByDays = () => calendar.view !== 30;
const calDayWidth = () => calSpan() / calendar.view;

/** days — сдвиг в днях; без него — на весь период. */
function calShift(dir, days) {
  if (calendar.sliding) return;
  calClearDraft();
  calBuildSides();
  $('calendar-track').getBoundingClientRect(); // чтобы переход начался с исходного положения
  const part = days !== undefined && calByDays();
  const target = part ? calendar.anchor + dir * days : calNeighbour(dir);
  calSlide(-dir * (part ? days * calDayWidth() : calSpan()), safe(() => calGo(target)));
}

/** Сколько дней проехала полоса: ближайшая граница дня; заметный короткий рывок — один день. */
function calDragged(dx) {
  const width = calDayWidth(), days = Math.round(Math.abs(dx) / width);
  if (!days && Math.abs(dx) >= Math.min(36, width * 0.25)) return 1;
  return Math.min(days, calendar.view);
}

/** Свайп листает, щипок и Ctrl+колесо меняют масштаб сетки. */
function calGestures(pager) {
  let swipe = null, pinch = null, wheel = 0;
  const stop = () => { if (swipe?.on) calSlide(0, () => { calendar.sliding = false; calRender(); }); swipe = null; };
  pager.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return stop();
    // Мышью листают, потянув за числа дней: на самой сетке мышь создаёт событие.
    if ((e.pointerType === 'mouse' && (e.button || !e.target.closest('.cal-days'))) || calendar.sliding || e.target.closest('.cal-selection')) return;
    swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, on: false };
  });
  pager.addEventListener('pointermove', (e) => {
    if (swipe?.id !== e.pointerId || calendar.busy || pinch) return;
    const dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
    if (!swipe.on) {
      if (Math.abs(dx) < 14 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
      swipe.on = true;
      pager.setPointerCapture(e.pointerId);
      calClearDraft();
      calBuildSides();
    }
    calDrag(Math.max(-calSpan(), Math.min(calSpan(), dx)));
  });
  pager.addEventListener('pointerup', (e) => {
    if (swipe?.id !== e.pointerId || !swipe.on) { swipe = null; return; }
    const dx = e.clientX - swipe.x;
    const far = calByDays() ? calDragged(dx) : Math.abs(dx) >= Math.max(60, pager.clientWidth * 0.18);
    if (!far) return stop();
    swipe = null;
    // Отпущенная после протяжки мышь не должна «нажать» на число дня.
    const quiet = (c) => c.stopPropagation();
    pager.addEventListener('click', quiet, true);
    setTimeout(() => pager.removeEventListener('click', quiet, true));
    calShift(dx < 0 ? 1 : -1, calByDays() ? far : undefined);
  });
  pager.addEventListener('pointercancel', stop);
  const span = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  pager.addEventListener('touchstart', (e) => { if (e.touches.length === 2) { stop(); pinch = { span: span(e.touches), hour: calendar.hour }; } }, { passive: true });
  pager.addEventListener('touchmove', (e) => {
    if (!pinch || e.touches.length !== 2) return;
    if (e.cancelable) e.preventDefault();
    calZoom(pinch.hour * span(e.touches) / pinch.span, (e.touches[0].clientY + e.touches[1].clientY) / 2);
  }, { passive: false });
  ['touchend', 'touchcancel'].forEach((name) => pager.addEventListener(name, (e) => { if (e.touches.length < 2) pinch = null; }));
  pager.addEventListener('wheel', (e) => {
    if (e.ctrlKey && calByDays()) {
      e.preventDefault();
      return calZoom(calendar.hour * Math.exp(-calClamp(e.deltaY, -50, 50) / 400), e.clientY);
    }
    // Горизонтальная прокрутка тачпада или Shift+колесо — по одному дню.
    const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
    if (!calByDays() || e.ctrlKey || Math.abs(dx) < Math.abs(e.shiftKey ? 0 : e.deltaY)) return;
    e.preventDefault();
    if (calendar.sliding) return;
    wheel += dx;
    if (Math.abs(wheel) < 60) return;
    const dir = Math.sign(wheel);
    wheel = 0;
    calShift(dir, 1);
  }, { passive: false });
}
