// Окна в духе Telegram: страница (на телефоне — весь экран) с шапкой «← Заголовок ✓», секции со строками,
// и карточка-предупреждение с текстовыми кнопками справа.

/** Страница: шапка с «назад» и (если есть done) галочкой. Обещание: результат done или null. */
function tgPage({ id, title, body, done, doneIcon = 'check', doneTitle = 'Готово', actions = [] }) {
  return new Promise((resolve) => {
    $(id)?.remove();
    let result = null;
    const box = el('dialog', { id, class: 'tg-page' });
    const close = () => { if (box.open) box.close(); };
    const error = el('div', { class: 'tg-error', role: 'alert' });
    const ok = done ? iconButton(doneIcon, doneTitle, async () => {
      if (ok.disabled) return;
      ok.disabled = true;
      error.textContent = '';
      try { const value = await done(); if (value !== undefined) { result = value; close(); } } catch (x) { console.error(x); error.textContent = x.message; }
      ok.disabled = false;
    }, { class: 'tg-done', id: id + '-done' }) : null;
    box.append(el('header', { class: 'tg-head' }, iconButton('left', 'Назад', close, { class: 'tg-back', id: id + '-back' }), el('h3', {}, title), ...actions, ok),
      el('div', { class: 'tg-body' }, body, error));
    box.addEventListener('close', () => { box.remove(); resolve(result); });
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && ok) { e.preventDefault(); ok.click(); } });
    document.body.append(box);
    box.showModal();
    // Ничего не выделяем и не открываем клавиатуру сами: пользователь сам решит, что править.
    box.querySelector('.tg-back').focus();
  });
}

/** Карточка-предупреждение: заголовок, содержимое и текстовые кнопки справа. Обещание: результат submit или null. */
function tgAlert({ id, title, body, ok = 'Готово', cancel = 'Отмена', danger = false, submit, focus }) {
  return new Promise((resolve) => {
    $(id)?.remove();
    let result = null;
    const box = el('dialog', { id, class: 'tg-alert' });
    const close = () => { if (box.open) box.close(); };
    const error = el('div', { class: 'tg-error', role: 'alert' });
    const go = el('button', { type: 'submit', class: 'tg-text-button' + (danger ? ' danger' : ''), id: id + '-ok' }, ok);
    const form = el('form', {}, title ? el('h3', {}, title) : null, el('div', { class: 'tg-alert-body' }, body), error,
      el('div', { class: 'tg-alert-actions' }, cancel ? el('button', { type: 'button', class: 'tg-text-button', id: id + '-cancel', onclick: close }, cancel) : null, go));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (go.disabled) return;
      go.disabled = true;
      error.textContent = '';
      try { const value = submit ? await submit() : true; if (value !== undefined) { result = value; close(); } } catch (x) { console.error(x); error.textContent = x.message; }
      go.disabled = false;
    });
    box.append(form);
    box.addEventListener('close', () => { box.remove(); resolve(result); });
    box.addEventListener('click', (e) => { if (e.target === box) close(); });
    document.body.append(box);
    box.showModal();
    (focus || go).focus();
  });
}

/** Секция: цветной заголовок, строки, подсказка снизу. */
function tgSection(title, rows, hint, id) {
  return el('section', { class: 'tg-section', id }, title ? el('h4', {}, title) : null, ...[].concat(rows).filter(Boolean), hint ? el('p', { class: 'tg-hint' }, hint) : null);
}

/** Строка: значок, текст, подпись и что-то справа (галочка, переключатель, число). */
function tgRow({ icon: name, title, sub, right, onclick, id, color, cls = '' }) {
  const mark = name ? el('span', { class: 'tg-row-icon' + (color ? ' tinted' : '') }, icon(name)) : null;
  if (mark && color) mark.style.setProperty('--tint', color);
  const text = el('span', { class: 'tg-row-text' }, el('span', { class: 'tg-row-title' }, title), sub ? el('small', {}, sub) : null);
  const props = { class: 'tg-row ' + cls, id };
  return onclick ? el('button', { ...props, type: 'button', onclick: safe(onclick) }, mark, text, right) : el('div', props, mark, text, right);
}

/** Выбор одного варианта строками с кружком, как в настройках Telegram. */
function tgChoice(id, options, value, onChange) {
  let current = value;
  const wrap = el('div', { class: 'tg-choice', id });
  const paint = () => wrap.replaceChildren(...options.map(([v, title, name, sub]) => tgRow({ icon: name, title, sub, id: id + '-' + v, cls: v === current ? 'checked' : '',
    right: el('span', { class: 'tg-radio' + (v === current ? ' on' : '') }), onclick: () => { current = v; paint(); onChange?.(v); } })));
  paint();
  return { node: wrap, get: () => current };
}

/** Флажок справа в строке. */
function tgCheck(id, checked, disabled = false) {
  const box = el('input', { type: 'checkbox', class: 'tg-check', id, checked, disabled });
  return box;
}

/** Поле с подчёркиванием, как имя чата в Telegram. */
function tgInput(id, value, placeholder) {
  return el('input', { class: 'tg-input', id, value, placeholder, autocomplete: 'off', enterKeyHint: 'done' });
}
