// Буфер обмена и пункты «копировать, вырезать, вставить» в наших меню.
// В приложении на телефоне системное меню выделения скрыто (см. MainActivity), поэтому всё это — здесь.
const ownTextMenu = () => !!window.MyDiaAndroid?.paste;

const clip = {
  async write(text) {
    if (window.MyDiaAndroid?.copy) window.MyDiaAndroid.copy(text);
    else await navigator.clipboard.writeText(text);
  },
  async read() {
    if (window.MyDiaAndroid?.paste) return window.MyDiaAndroid.paste();
    try { return await navigator.clipboard.readText(); } catch { throw new Error('Браузер не разрешил вставку — нажмите Ctrl+V или разрешите доступ к буферу'); }
  },
};

const fieldOf = (node) => node?.closest?.('textarea, input:is([type=text], [type=search], [type=url], [type=password], [type=email], [type=tel], :not([type]))') || null;

/** Заменяет участок поля так, чтобы работала отмена (Ctrl+Z). */
function writeField(field, from, to, text) {
  field.focus();
  field.setSelectionRange(from, to);
  if (document.execCommand(text ? 'insertText' : 'delete', false, text)) return;
  field.setRangeText(text, from, to, 'end');
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Пункты буфера для поля ввода или выделенного на странице. Положение запоминается сразу: фокус может уйти. */
function clipActions(field) {
  const from = field?.selectionStart ?? 0, to = field?.selectionEnd ?? 0;
  const secret = field?.type === 'password', locked = field && (field.readOnly || field.disabled);
  const text = field ? field.value.slice(from, to) : getSelection().toString();
  const list = [];
  if (text && !secret) list.push(['copy', 'Копировать', 'clip-copy', async () => { await clip.write(text); toast('Скопировано'); }]);
  if (text && !secret && field && !locked) list.push(['cut', 'Вырезать', 'clip-cut', async () => { await clip.write(text); writeField(field, from, to, ''); }]);
  if (field && !locked) list.push(['paste', 'Вставить', 'clip-paste', async () => {
    const next = await clip.read();
    if (!next) return toast('Буфер обмена пуст');
    writeField(field, from, to, next);
  }]);
  if (field?.value && to - from < field.value.length) list.push(['selectAll', 'Всё', 'clip-all', () => { field.focus(); field.select(); }]);
  return list;
}

/** Строка кнопок буфера для меню и панели выделения. */
const clipRow = (list, after) => (list.length ? el('div', { class: 'clip-row' }, list.map(([name, label, id, run]) =>
  el('button', { type: 'button', id, class: 'clip-button', onclick: safe(() => { after?.(); return run(); }) }, icon(name), el('span', {}, label)))) : null);
