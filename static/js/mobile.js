// Телефон: список заметок на весь экран и системный жест «назад».

/** Ничего не открыто — вместо пустой страницы сразу дерево заметок (на узком экране, см. mobile.css). */
function syncHome() {
  document.body.classList.toggle('notes-home', state.view === 'files' && !files.path && $('graph').hidden);
}

/** Закрывает заметку, холст или граф и возвращает к списку. */
async function leaveToList() {
  await flushSave();
  if (state.view === 'boards') await flushBoard();
  if (!$('graph').hidden) hideGraph();
  closeFile();
  document.body.classList.remove('drawer');
  showView('files');
  renderTree();
}

/** Один шаг «назад»: сначала закрывается то, что поверх. false — мы уже в начале. */
function goBack() {
  if ($('lightbox')) { closeLightbox(); return true; }
  if ($('terminal-view') && !document.querySelector('dialog[open]')) { closeTerminal(); return true; }
  if (document.body.classList.contains('msg-picking')) { stopPick(); return true; }
  const dialog = [...document.querySelectorAll('dialog[open]')].pop();
  if (dialog) { if (dialog.id === 'login-dialog') return false; dialog.close(); return true; }
  if (!$('record-bar').hidden) { $('record-cancel').click(); return true; }
  if ($('pdf-sheet')) { closePdfSheet(); return true; }
  const over = document.querySelector('.popover') || $('mic-bubble');
  if (over) { over.close(); return true; }
  if ($('calendar-editor')) { $('calendar-editor').remove(); return true; }
  if ($('calendar-popup') || calendar.draft) { calClosePopup(); calClearDraft(); return true; }
  if (stopPicking()) return true;
  if (document.body.classList.contains('drawer')) { document.body.classList.remove('drawer'); return true; }
  if (state.view === 'chat' && $('composer').classList.contains('expanded')) { setExpanded(false); return true; }
  if (state.view === 'chat' && stopChatFind()) return true;
  // Телефон: из открытого чата — к списку чатов на весь экран, как в Telegram.
  if (state.view === 'chat' && narrow() && !chat.home && !chat.busy) { showChatsHome(); return true; }
  if (state.view === 'boards' || (state.view === 'files' && (files.path || !$('graph').hidden))) { safe(leaveToList)(); return true; }
  if (state.view === 'files' && clearNoteSearch()) return true;
  if (state.view === 'vault') {
    // Внутри открытого сейфа сначала возвращаемся к списку документов.
    const inner = $('doc-back') || $('doc-cancel') || $('vault-all');
    if (inner) inner.click(); else showView('files');
    return true;
  }
  if (state.view !== 'chat') { showView('chat'); return true; }
  if (chat.path && !chat.busy) { newChat(); return true; }
  return false;
}

const narrow = () => innerWidth <= 760;

/** Список чатов на весь экран (телефон). */
function showChatsHome() {
  stopChatFind();
  chat.home = true;
  document.body.classList.add('chats-home');
  document.body.classList.remove('drawer');
  renderChats();
}

function initMobile() {
  // Телефон: кнопка слева в шапке чата — «назад» к списку, а не выезжающая панель.
  const menu = document.querySelector('#view-chat .menu-button');
  menu.addEventListener('click', (e) => { if (narrow() && state.view === 'chat') { e.stopImmediatePropagation(); showChatsHome(); } }, true);
  setIcon(menu, narrow() ? 'left' : 'menu');
  // Новый чат с телефона — круглая кнопка в списке, как карандаш в Telegram.
  $('side-chat').append(iconButton('edit', 'Новый чат', () => newChatMenu($('chats-fab')), { id: 'chats-fab', class: 'icon-button primary' }));
  $('vault-button').addEventListener('click', () => showView('vault'));
  $('vault-back').addEventListener('click', () => goBack());
  // Повторное нажатие на «Заметки» закрывает открытую заметку и показывает список.
  $('nav-files').addEventListener('click', safe(async () => { if (state.view === 'files' && (files.path || !$('graph').hidden)) await leaveToList(); }), true);
  syncHome();
}
