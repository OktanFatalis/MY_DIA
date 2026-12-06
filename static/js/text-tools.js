// Обработка текста моделью: перевод, исправление ошибок и переписывание выделенного.
const FIX_LEVELS = [[25, 'только опечатки и орфография'], [50, 'орфография, пунктуация, грамматика'], [75, 'плюс неуклюжие обороты'], [100, 'смелая редактура всего текста']];
const textTool = { abort: null };
const stored = (key, fallback) => { try { return JSON.parse(localStorage.getItem('mydia-' + key)) ?? fallback; } catch { return fallback; } };
const keep = (key, value) => localStorage.setItem('mydia-' + key, JSON.stringify(value));
const languages = () => stored('languages', ['Английский', 'Корейский']);

/** Модель и её настройки — те, что выбраны для обработки текста. */
function toolModel() {
  const list = state.status.providers;
  const saved = localStorage.getItem('mydia-assist-model') || localStorage.getItem('mydia-model') || state.status.default_provider;
  const p = list.find((x) => x.id === saved) || list[0];
  const pick = (key, values) => { const v = stored('tt-' + key, ''); return values?.includes(v) ? v : ''; };
  return { p, model: pick('model', p?.models), effort: pick('effort', p?.efforts), think: stored('tt-think', false) };
}

function modelSettings() {
  const box = el('details', { id: 'tt-model', open: innerHeight > 760 });
  const draw = () => {
    const { p, model, effort, think } = toolModel();
    if (!p) return box.replaceChildren(el('summary', {}, 'Нет моделей'));
    const select = (id, values, value, onchange) => {
      const node = el('select', { class: 'input grow', id, onchange: () => { onchange(node.value); draw(); } }, values.map(([v, label]) => el('option', { value: v }, label)));
      node.value = value;
      return node;
    };
    const row = (label, node) => el('div', { class: 'row' }, el('span', { class: 'field-label' }, label), node);
    const check = el('input', { type: 'checkbox', id: 'tt-think', checked: think });
    check.addEventListener('change', () => keep('tt-think', check.checked));
    const place = placeOf(p);
    box.replaceChildren(el('summary', {}, el('span', { class: 'place-icon ' + place.group }, icon(place.icon)), 'Модель: ' + shortName(p) + ' · ' + place.where),
      row('Модель', select('tt-provider', state.status.providers.map((x) => [x.id, shortName(x) + ' — ' + placeOf(x).where]), p.id, (v) => localStorage.setItem('mydia-assist-model', v))),
      ...(p.models?.length ? [row('Версия Claude', select('tt-version', p.models.map((v) => [v === 'default' ? '' : v, CC_NAMES[v] || v]), model === 'default' ? '' : model, (v) => keep('tt-model', v))),
        row('Рассуждения', select('tt-effort', ['', ...p.efforts].map((v) => [v, CC_NAMES[v]]), effort, (v) => keep('tt-effort', v)))] : []),
      el('label', { class: 'base-label' }, check, el('span', {}, 'Долгие рассуждения')));
  };
  draw();
  return box;
}

/** Найденное в просмотре ищем в исходнике: заменить можно, только если место одно. */
function locate(source, text) {
  const at = source.indexOf(text);
  return at >= 0 && source.indexOf(text, at + 1) < 0 ? [at, at + text.length] : null;
}

/** Вставляет результат туда, откуда взят текст. */
async function applyResult(target, result, replace) {
  if (target.kind === 'message') {
    const area = $('chat-input');
    area.value = (area.value.trim() + ' ' + result).trim();
    return grow();
  }
  if (target.kind === 'input') {
    const area = $('chat-input');
    if (replace && area.value.slice(target.from, target.to) !== target.text) throw new Error('Текст изменился — выделите заново');
    area.setRangeText(replace ? result : ' ' + result, replace ? target.from : target.to, target.to, 'end');
    return grow();
  }
  if (files.path !== target.path) await openFile(target.path);
  const area = $('editor'), wasEditing = files.editing;
  const range = target.kind === 'preview' ? locate(area.value, target.text) : [target.from, target.to];
  if (replace && (!range || area.value.slice(...range) !== target.text)) throw new Error('Не получилось точно найти это место в заметке — откройте режим редактирования или нажмите «Вставить ниже»');
  const end = range ? range[1] : area.value.length;
  if (replace) area.setRangeText(result, range[0], range[1], 'select');
  else area.setRangeText((target.continuing ? ' ' : '\n\n') + result, end, end, 'end');
  markDirty();
  if (!wasEditing) { await flushSave(); setMode(false); }
}

function openTextTool(target, tab = 'translate') {
  hideSelectionBar();
  const body = el('div', { id: 'tt-body' }), output = el('div', { id: 'tt-output', hidden: true }), actions = el('div', { class: 'row', id: 'tt-actions', hidden: true });
  const tabs = el('div', { class: 'segmented', id: 'tt-tabs' });
  let result = '';
  const run = async (action, extra = {}) => {
    const { p, model, effort, think } = toolModel();
    if (!p) throw new Error('Нет доступной модели');
    textTool.abort?.abort();
    const abort = textTool.abort = new AbortController();
    target.continuing = action === 'continue';
    result = '';
    output.hidden = actions.hidden = false;
    output.textContent = 'Думаю…';
    actions.replaceChildren(textButton('stop', 'Стоп', () => abort.abort(), { id: 'tt-stop' }));
    try {
      const done = await stream('/api/complete', { provider: p.id, model, effort, think, action, text: target.text, ...extra }, (e) => {
        if (e.t === 'delta') { result += e.text; output.textContent = result; output.scrollTop = output.scrollHeight; }
        else if (e.t === 'status') output.textContent = e.text;
      }, abort.signal);
      result = done.reply;
      output.textContent = result;
    } catch (e) {
      if (textTool.abort !== abort) return;
      if (e.name !== 'AbortError') { output.textContent = e.message; result = ''; }
    }
    if (textTool.abort !== abort) return;
    const apply = (replace) => async () => { if (!result) return; await applyResult(target, result, replace); dialog.close(); };
    actions.replaceChildren(...[textButton('copy', 'Копировать', async () => { await navigator.clipboard.writeText(result); toast('Скопировано'); }, { id: 'tt-copy' }),
      el('span', { class: 'spacer' }),
      target.readOnly ? null : textButton('plus', target.kind === 'message' ? 'В поле сообщения' : 'Вставить ниже', apply(false), { id: 'tt-insert' }),
      target.readOnly || target.kind === 'message' || target.continuing ? null : textButton('check', 'Заменить', apply(true), { class: 'btn-primary', id: 'tt-replace' })].filter(Boolean));
    actions.scrollIntoView({ block: 'nearest' });
  };
  const chip = (label, id, fn) => el('button', { type: 'button', class: 'chip', id, onclick: safe(fn) }, label);
  const panels = {
    translate: () => {
      const other = el('input', { class: 'input', id: 'tt-language', placeholder: 'Другой язык, например японский', maxLength: 40 });
      const add = safe(() => {
        const name = other.value.trim().replace(/^./, (c) => c.toUpperCase());
        if (!name) return;
        if (!languages().includes(name)) keep('languages', [...languages(), name]);
        draw('translate');
        return run('translate', { lang: name });
      });
      other.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
      return [el('div', { class: 'tt-chips' }, languages().map((name, i) => el('span', { class: 'language' },
        chip(name, 'tt-lang-' + i, () => run('translate', { lang: name })),
        i > 1 ? iconButton('close', 'Убрать язык ' + name, () => { keep('languages', languages().filter((l) => l !== name)); draw('translate'); }, { class: 'language-remove' }) : null)),
        chip('Русский', 'tt-lang-ru', () => run('translate', { lang: 'Русский' }))),
        el('div', { class: 'tt-chips' }, other, textButton('plus', 'Добавить', add, { id: 'tt-language-add' }))];
    },
    fix: () => {
      const percent = el('span', { id: 'tt-percent' }), hint = el('div', { class: 'hint', id: 'tt-level' });
      const range = el('input', { type: 'range', id: 'tt-strength', min: 0, max: 100, step: 5, value: stored('fix-strength', 50), 'aria-label': 'Степень исправления' });
      const own = el('textarea', { class: 'input', id: 'tt-prompt', rows: 2, placeholder: 'Свой промпт (необязательно): например «не трогай названия» или «сделай деловым»', value: stored('fix-prompt', '') });
      const paint = () => { percent.textContent = range.value + '%'; hint.textContent = FIX_LEVELS.find(([max]) => range.value <= max)[1]; };
      range.addEventListener('input', () => { keep('fix-strength', Number(range.value)); paint(); });
      own.addEventListener('input', () => keep('fix-prompt', own.value));
      paint();
      return [el('div', { class: 'row' }, el('span', {}, 'Степень'), range, percent), hint, own,
        el('div', { class: 'row' }, textButton('check', 'Исправить ошибки', () => run('fix', { strength: Number(range.value), instruction: own.value }), { class: 'btn-primary', id: 'tt-fix' }))];
    },
    rewrite: () => {
      const own = el('input', { class: 'input', id: 'tt-request', placeholder: 'Своя просьба к тексту' });
      const ask = safe(() => own.value.trim() && run('custom', { instruction: own.value }));
      own.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ask(); } });
      return [el('div', { class: 'tt-chips' }, chip('Улучшить', 'tt-improve', () => run('improve')), chip('Сократить', 'tt-shorter', () => run('shorter')), chip('Продолжить', 'tt-continue', () => run('continue'))),
        el('div', { class: 'tt-chips' }, own, textButton('spark', 'Выполнить', ask, { id: 'tt-request-run' }))];
    },
  };
  const draw = (name) => {
    tabs.replaceChildren(...[['translate', 'Перевести'], ['fix', 'Исправить'], ['rewrite', 'Переписать']].map(([id, label]) =>
      el('button', { type: 'button', class: id === name ? 'active' : '', id: 'tt-tab-' + id, onclick: () => draw(id) }, label)));
    body.replaceChildren(...panels[name]());
  };
  const dialog = readDialog('text-tool', target.whole ? 'Вся заметка' : 'Выделенный текст', el('div', { id: 'tt-original' }, target.text), tabs, body, modelSettings(), output, actions);
  dialog.addEventListener('close', () => { textTool.abort?.abort(); textTool.abort = null; });
  draw(tab);
}

/** Кнопка «Помощь ИИ» в заметке: выделенное, а без выделения — вся заметка. */
async function openNoteTool() {
  if (!files.path) return;
  if (kanban.board) leaveKanban();
  await loadStatus();
  const selected = selectionTarget();
  if (selected) return openTextTool(selected);
  const area = $('editor');
  if (!area.value.trim()) throw new Error('Заметка пустая');
  openTextTool({ kind: 'editor', path: files.path, from: 0, to: area.value.length, text: area.value, whole: true, readOnly: area.readOnly }, 'fix');
}
