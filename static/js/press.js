// Отклик на нажатие: кнопка пружинит, от круглых расходится мягкое свечение, телефон чуть вздрагивает.
const ROUND = '.action-button, .record-button, .icon-button.round, .power-button, #mic-bubble, #calendar-fab, .icon-button.primary, #camera-shot';

function pressFeedback(e) {
  const button = e.target.closest?.('button, .btn, .btn-primary');
  if (!button || button.disabled || e.button > 0) return;
  const round = button.matches(ROUND), nav = button.matches('.nav-item');
  if (round) navigator.vibrate?.(9);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  // Строки списков и меню не сжимаем: они широкие, им хватает подсветки.
  if (button.matches('.item, .menu-row, .model-pick, .cal-day, .cal-dnum')) return;
  const small = round ? 0.84 : nav ? 0.82 : 0.93;
  const target = nav ? button.querySelector('.icon') || button : button;
  target.animate([{ scale: 1 }, { scale: small, offset: 0.28 }, { scale: round || nav ? 1.08 : 1.015, offset: 0.65 }, { scale: 1 }], { duration: round || nav ? 420 : 260, easing: 'cubic-bezier(.3, .7, .35, 1)' });
  if (!round || button.id === 'camera-shot') return;
  const tint = button.matches('.primary, #mic-bubble, .power-button.on') ? '30, 150, 235' : '130, 140, 160';
  button.animate([{ boxShadow: '0 0 0 0 rgba(' + tint + ', .6)' }, { boxShadow: '0 0 0 17px rgba(' + tint + ', 0)' }], { duration: 560, easing: 'cubic-bezier(.2, .6, .4, 1)' });
}

document.addEventListener('pointerdown', pressFeedback, true);
