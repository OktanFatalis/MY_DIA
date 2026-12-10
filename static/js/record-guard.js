// Защита записи: экран не гаснет, данные не запираются и страница не перезагружается, пока запись не сохранена.
const guard = { holds: 0, lockLater: false, awake: null, ping: 0 };

const recordingNow = () => guard.holds > 0;

async function keepScreen(on) {
  window.MyDiaAndroid?.recording?.(on);
  // В браузере ноутбука — свой запрет гасить экран; после сворачивания его надо брать заново.
  if (window.MyDiaAndroid || !navigator.wakeLock) return;
  if (!on) { await guard.awake?.release().catch(() => {}); guard.awake = null; return; }
  guard.awake = await navigator.wakeLock.request('screen').catch(() => null);
}

/** Выполняет run под защитой. saves: после него запись уже на диске и отложенное запирание можно выполнить. */
async function guarded(run, saves = false) {
  if (!guard.holds++) {
    guard.lockLater = false;
    // Долгая тихая запись — не простой: иначе нода заперла бы данные раньше, чем запись сохранится.
    guard.ping = setInterval(() => api('/api/speech').catch(() => {}), 60000);
  }
  try {
    return await run();
  } finally {
    if (!--guard.holds) {
      clearInterval(guard.ping);
      if (guard.lockLater && saves) safe(lockNow)();
    }
  }
}

document.addEventListener('visibilitychange', () => { if (!document.hidden && voice.active) keepScreen(true); });
