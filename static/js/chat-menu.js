// Низ чата: плюс (данные), шестерёнка (настройки) и большая кнопка «микрофон или отправка».

/** Пока писать нечего — микрофон; появился текст или вложение — на его месте отправка. */
function paintAction() {
  const has = !!($('chat-input').value.trim() || attach.items.length || chat.busy);
  $('send-button').hidden = !has;
  $('mic-button').hidden = has;
}

const menuRow = (id, name, label, value, open) => el('button', { type: 'button', id, class: 'menu-row', onclick: safe(open) },
  icon(name), el('span', { class: 'model-text' }, el('span', {}, label), el('small', {}, value)), icon('right'));

/** «Поиск по базе»: выключатель всего поиска, а «>» (или название) раскрывает список баз. */
function searchRow(note, on, open, toggle) {
  return el('div', { class: 'menu-split', id: 'menu-search-row' },
    el('button', { type: 'button', class: 'menu-row', id: 'menu-search', onclick: safe(open) },
      icon('database'), el('span', { class: 'model-text' }, el('span', {}, 'Поиск по базе'), el('small', {}, note))),
    el('button', { type: 'button', class: 'menu-switch', id: 'menu-search-toggle', role: 'switch', 'aria-checked': String(on), 'aria-label': 'Поиск по базе', onclick: safe(() => toggle(!on)) },
      el('span', { class: 'switch' + (on ? ' on' : '') })),
    iconButton('right', 'Выбрать базы', open, { id: 'menu-search-open' }));
}

/** Настройки чата: список пунктов, у каждого — свой вложенный список. */
function openChatSettings() {
  const body = el('div', { class: 'menu-body' });
  const menu = popover('chat-menu', $('chat-settings'), body);
  if (!menu) return;
  const sub = (title, fill) => {
    const rows = el('div', { class: 'menu-sub' });
    body.replaceChildren(el('button', { type: 'button', class: 'menu-back', id: 'menu-back', onclick: root }, icon('left'), el('span', {}, title)), rows);
    menu.place();
    return fill(rows, menu);
  };
  function root() {
    const on = useSearch();
    const count = (bases.selected ? bases.selected.length : 0) + bases.peer.length;
    const searching = !on ? 'выключен' : onlyCalendar() ? 'только календарь' : bases.selected || bases.peer.length ? 'выбрано баз: ' + (bases.selected ? count : 'все свои + ' + bases.peer.length) : 'во всех своих базах';
    body.replaceChildren(
      menuRow('menu-model', 'cpu', 'Языковая модель', modelLabel(), () => sub('Языковая модель', modelPanel)),
      menuRow('menu-speech', 'mic', 'Модель транскрибации', speechLabel(), () => sub('Модель транскрибации', speechPanel)),
      searchRow(searching, on, () => sub('Поиск по базе', searchPanel), (value) => { setSearch(value); toast(value ? 'Поиск по базе включён' : 'Поиск по базе выключен'); root(); }),
      switchRow('menu-think', 'Долгие рассуждения', 'Думает дольше, отвечает точнее', thinking(), (value) => { setThinking(value); root(); }));
    menu.place();
  }
  root();
  safe(async () => { await loadSpeechName(); if ($('menu-speech')) root(); })();
}

function setThinking(on) {
  $('think-button').setAttribute('aria-pressed', on);
  $('think-button').classList.toggle('active', on);
  toast(on ? 'Долгие рассуждения включены' : 'Быстрый ответ без рассуждений');
}

/** «+» у поля ввода — меню, как в Telegram: недавние снимки и кнопки вложений (attach-sheet.js). */
function openAddMenu() { openAttachSheet(); }

/** Долгое нажатие на «отправить» открывает над ней микрофон: проведите вверх к нему — и диктуйте дальше. */
function openMicBubble() {
  if ($('mic-bubble')) return $('mic-bubble');
  const send = $('send-button');
  const bubble = el('button', { type: 'button', id: 'mic-bubble', title: 'Диктовать дальше', 'aria-label': 'Диктовать дальше', onclick: safe(() => { bubble.close(); return dictate(); }) }, icon('mic'));
  const outside = (e) => { if (!bubble.contains(e.target) && !send.contains(e.target)) bubble.close(); };
  bubble.close = () => { bubble.remove(); document.removeEventListener('pointerdown', outside, true); };
  const r = send.getBoundingClientRect();
  bubble.style.left = (r.left + r.width / 2) + 'px';
  bubble.style.top = (r.top - 12) + 'px';
  document.body.append(bubble);
  document.addEventListener('pointerdown', outside, true);
  return bubble;
}

function initHoldSend() {
  const send = $('send-button');
  let timer = null, held = false, armed = false;
  send.addEventListener('pointerdown', (e) => {
    held = armed = false;
    if (chat.busy || e.button) return;
    send.setPointerCapture(e.pointerId);
    timer = setTimeout(() => { held = true; navigator.vibrate?.(15); openMicBubble(); }, 330);
  });
  send.addEventListener('pointermove', (e) => {
    if (!held || !$('mic-bubble')) return;
    armed = e.clientY < send.getBoundingClientRect().top - 4;
    $('mic-bubble').classList.toggle('armed', armed);
  });
  send.addEventListener('pointerup', () => {
    clearTimeout(timer);
    if (held && armed) { $('mic-bubble')?.close(); safe(dictate)(); }
  });
  send.addEventListener('pointercancel', () => clearTimeout(timer));
  // После долгого нажатия отпускание не должно отправлять сообщение.
  send.addEventListener('click', (e) => { if (held) { e.preventDefault(); held = false; } });
  send.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!chat.busy) openMicBubble(); });
}

function initChatMenu() {
  $('attach-button').addEventListener('click', openAddMenu);
  $('chat-settings').addEventListener('click', openChatSettings);
  $('chat-input').addEventListener('input', paintAction);
  initHoldSend();
  paintAction();
}
