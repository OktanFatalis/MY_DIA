// Одна панель над выделенным текстом: буфер обмена, перевод, исправление, переписывание и вставка.
const selectionUi = { timer: null };

/** Где на экране находится символ в поле ввода: копия поля с тем же текстом. */
function caretRect(area, at) {
  const style = getComputedStyle(area), box = area.getBoundingClientRect();
  const mirror = el('div', { class: 'caret-mirror' });
  for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingLeft', 'paddingRight', 'borderTopWidth', 'borderLeftWidth', 'boxSizing', 'textIndent']) mirror.style[p] = style[p];
  Object.assign(mirror.style, { position: 'fixed', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', top: box.top + 'px', left: box.left + 'px', width: area.clientWidth + 'px' });
  const mark = el('span', {}, area.value.slice(at, at + 1) || '.');
  mirror.append(area.value.slice(0, at), mark);
  document.body.append(mirror);
  const r = mark.getBoundingClientRect();
  mirror.remove();
  const y = Math.max(box.top, Math.min(box.bottom - r.height, r.top - area.scrollTop));
  return new DOMRect(r.left, y, r.width, r.height);
}

/** Что сейчас выделено и откуда. kind 'other' — любое другое место: там только буфер обмена. */
function selectionTarget() {
  const active = document.activeElement, field = fieldOf(active);
  if (field && field.selectionEnd > field.selectionStart) {
    const from = field.selectionStart, to = field.selectionEnd, text = field.value.slice(from, to);
    if (!text.trim()) return null;
    const kind = field.id === 'editor' ? 'editor' : field.id === 'chat-input' ? 'input' : 'other';
    // Позицию внутри однострочного поля не измеряем: панель встаёт у самого поля.
    const at = (i) => () => (field.tagName === 'TEXTAREA' ? caretRect(field, i) : field.getBoundingClientRect());
    return { kind, field, path: files.path, from, to, text, readOnly: field.readOnly, rect: at(from), end: at(to) };
  }
  const picked = getSelection();
  if (!picked.rangeCount || picked.isCollapsed || !picked.toString().trim()) return null;
  const range = picked.getRangeAt(0), node = range.commonAncestorContainer;
  const element = node.nodeType === 1 ? node : node.parentElement;
  const home = element?.closest('#preview, #chat-messages');
  const note = home?.id === 'preview';
  const rects = range.getClientRects();
  return { kind: !home ? 'other' : note ? 'preview' : 'message', field: null, element, path: files.path, text: picked.toString(), readOnly: note && files.path?.startsWith('archive/'), rect: () => rects[0] || range.getBoundingClientRect(), end: () => rects[rects.length - 1] || range.getBoundingClientRect() };
}

function hasSelection(node) {
  const field = fieldOf(node);
  return field ? field.selectionEnd > field.selectionStart : !!getSelection().toString().trim();
}

/** Действия модели над выделенным — для панели и для меню правой кнопки. */
function selectionActions(target = selectionTarget()) {
  if (!target || target.kind === 'other') return [];
  const open = (tab) => async () => { await loadStatus(); openTextTool(target, tab); };
  return [['translate', 'Перевести', 'sel-translate', open('translate')], ['check', 'Исправить ошибки', 'sel-fix', open('fix')], ['spark', 'ИИ', 'sel-more', open('rewrite')]];
}

function hideSelectionBar() { $('selection-bar')?.remove(); }

function showSelectionBar() {
  const target = selectionTarget(), menu = $('insert-menu');
  hideSelectionBar();
  if (!target || voice.active || (menu && menu.picked)) return;
  // В браузере у обычных полей есть своё меню; в приложении оно скрыто, и панель нужна везде.
  if (target.kind === 'other' && !ownTextMenu()) return;
  const dialog = (target.field || target.element)?.closest('dialog[open]');
  if (document.querySelector('dialog[open]') && !dialog) return;
  menu?.close();
  const button = (name, label, id, run) => el('button', { type: 'button', id, title: label, onclick: safe(() => { hideSelectionBar(); return run(); }) }, icon(name), el('span', {}, label));
  const insert = (target.kind === 'editor' || target.kind === 'preview') && noteWritable()
    ? button('plus', 'Добавить', 'sel-insert', () => actionMenu($('insert-button'), noteActions())) : null;
  const tools = selectionActions(target).map((a) => button(...a));
  // Копирование здесь нужно, только если системное меню скрыто или выделение мышью.
  const buffer = ownTextMenu() || !matchMedia('(pointer: coarse)').matches ? clipRow(clipActions(target.field), hideSelectionBar) : null;
  if (!buffer && !tools.length) return;
  const bar = el('div', { id: 'selection-bar', onpointerdown: (e) => e.preventDefault() }, buffer, tools.length ? el('div', { class: 'tool-row' }, tools, insert) : null);
  (dialog || document.body).append(bar);
  // Если системное меню есть, оно стоит над выделением — тогда свою панель ставим под ним.
  const below = !ownTextMenu() && matchMedia('(pointer: coarse)').matches;
  const r = below ? target.end() : target.rect();
  let top = below ? r.bottom + 26 : r.top - bar.offsetHeight - 10;
  if (top < 6) top = target.end().bottom + 30;
  if (top + bar.offsetHeight > innerHeight - 6) top = Math.max(6, target.rect().top - bar.offsetHeight - 56);
  bar.style.top = top + 'px';
  bar.style.left = Math.max(6, Math.min(innerWidth - bar.offsetWidth - 6, r.left + r.width / 2 - bar.offsetWidth / 2)) + 'px';
}

function initSelection() {
  const later = (wait = 280) => { clearTimeout(selectionUi.timer); selectionUi.timer = setTimeout(showSelectionBar, wait); };
  // Пока кнопка мыши нажата, выделение ещё тянут — панель не мешает.
  let down = false;
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#selection-bar')) { down = e.pointerType === 'mouse'; hideSelectionBar(); } }, true);
  document.addEventListener('pointerup', (e) => { down = false; if (e.button !== 2 && !e.target.closest('#selection-bar')) later(120); }, true);
  document.addEventListener('selectionchange', () => { if (!down) later(); });
  document.addEventListener('select', () => { if (!down) later(); }, true);
  document.addEventListener('focusout', () => later(60));
  document.addEventListener('scroll', () => { if ($('selection-bar')) { hideSelectionBar(); later(350); } }, true);
  // В приложении долгое нажатие по пустому месту любого поля даёт «Вставить»: системного меню там нет.
  const plain = (e) => ownTextMenu() && !!fieldOf(e.target) && !e.target.closest('#editor');
  onHold(document.body, plain, (x, y, e) => { const field = fieldOf(e.target); actionMenu(pointAnchor(x, y, field.closest('dialog')), [], field); });
}
