// Масштаб сетки часов.
/** Как в Google Календаре: отдалить можно, пока на экране помещается не больше 23 часов. */
const calHourMin = (box) => Math.ceil(box.clientHeight / CAL.maxHours);

function calSetHour(hour) {
  calendar.hour = hour;
  $('view-calendar').style.setProperty('--cal-hour', hour + 'px');
}

/** Сохранённый масштаб мог быть мельче: окно стало выше. */
function calFitHour(box) {
  if (box.clientHeight && calendar.hour < calHourMin(box)) calSetHour(calHourMin(box));
}

function calZoom(px, clientY) {
  const box = $('calendar-track').querySelector('.cal-page-current .cal-scroll');
  if (!box) return;
  const hour = calClamp(Math.round(px), calHourMin(box), CAL.hourMax);
  if (hour === calendar.hour) return;
  const at = clientY === undefined ? box.clientHeight / 2 : clientY - box.getBoundingClientRect().top;
  const keep = (box.scrollTop + at) / calendar.hour;
  calSetHour(hour);
  localStorage.setItem('mydia-cal-hour', hour);
  box.scrollTop = calendar.scroll = keep * hour - at;
}
