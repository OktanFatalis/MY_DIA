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

function initMobile() {
  $('vault-button').addEventListener('click', () => showView('vault'));
  $('vault-back').addEventListener('click', () => goBack());
  // Повторное нажатие на «Заметки» закрывает открытую заметку и показывает список.
  $('nav-files').addEventListener('click', safe(async () => { if (state.view === 'files' && (files.path || !$('graph').hidden)) await leaveToList(); }), true);
  syncHome();
}
