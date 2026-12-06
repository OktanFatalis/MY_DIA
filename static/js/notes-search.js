// Поиск над деревом заметок: по словам, по смыслу (векторы) или вопрос ИИ.
// [режим, название, значок, пояснение, подсказка в поле]
const SEARCH_MODES = [['words', 'По словам', 'search', 'Названия и текст заметок', 'Найти в заметках'],
  ['meaning', 'По смыслу', 'spark', 'Векторный поиск: найдёт и другими словами', 'Опишите, что ищете'],
  ['ai', 'Спросить ИИ', 'brain', 'Вопрос уйдёт в чат с поиском по базе', 'Спросите о своих заметках']];
const noteSearch = { mode: localStorage.getItem('mydia-note-search') || 'words', timer: null, seq: 0 };

function showResults(on) {
  $('note-results').hidden = !on;
  $('file-tree').hidden = on;
}

function resultRow(path, title, note) {
  return el('button', { type: 'button', class: 'item', title: path, onclick: safe(() => openFile(path)) },
    path.endsWith('.canvas') ? icon('board') : null, title, el('small', {}, note));
}

/** Вопрос уходит в новый чат с включённым поиском по базе. */
async function askAi(question) {
  if (chat.busy) throw new Error('Сначала остановите ответ в чате');
  showView('chat');
  newChat();
  setSearch(true);
  $('chat-input').value = question;
  grow();
  $('composer').requestSubmit();
}

async function runNoteSearch() {
  const q = $('note-query').value.trim(), seq = ++noteSearch.seq, box = $('note-results');
  showResults(!!q);
  if (!q) return box.replaceChildren();
  if (noteSearch.mode === 'ai') return box.replaceChildren(textButton('spark', 'Спросить ИИ', () => askAi(q), { id: 'note-ask', class: 'btn-primary' }),
    el('p', { class: 'hint' }, 'Ответ придёт в чате: модель сама найдёт нужные заметки.'));
  const low = q.toLowerCase();
  // Совпадения в названиях видны сразу, без ожидания ноды.
  const named = noteSearch.mode === 'words' ? files.entries.filter((e) => !e.dir && /\.(md|txt|canvas)$/.test(e.path) && titleOf(e.path).toLowerCase().includes(low)).slice(0, 20) : [];
  const rows = named.map((e) => resultRow(e.path, titleOf(e.path), dirOf(e.path)));
  box.replaceChildren(...rows, el('p', { class: 'hint' }, 'Ищу…'));
  let hits = [];
  try { hits = await api('/api/search?' + query({ q, mode: noteSearch.mode })); } catch (e) { if (seq === noteSearch.seq) box.replaceChildren(...rows, el('p', { class: 'warn' }, e.message)); return; }
  if (seq !== noteSearch.seq) return;
  const seen = new Set(named.map((e) => e.path));
  rows.push(...hits.filter((h) => !seen.has(h.path)).map((h) => resultRow(h.path, h.title, baseName(h.base) + ' · ' + h.text.slice(0, 120))));
  box.replaceChildren(...(rows.length ? rows : [el('p', { class: 'hint' }, 'Ничего не найдено')]));
}

function clearNoteSearch() {
  if (!$('note-query').value) return false;
  $('note-query').value = '';
  safe(runNoteSearch)();
  return true;
}

const searchMode = () => SEARCH_MODES.find((m) => m[0] === noteSearch.mode) || SEARCH_MODES[0];

function initNoteSearch() {
  const input = el('input', { class: 'input', id: 'note-query', type: 'search', autocomplete: 'off', enterKeyHint: 'search' });
  // Способ поиска спрятан в значок внутри поля.
  const mode = el('button', { type: 'button', class: 'icon-button', id: 'note-mode' });
  const paint = () => {
    const [, label, name, , placeholder] = searchMode();
    input.placeholder = placeholder;
    mode.title = 'Способ поиска: ' + label;
    mode.setAttribute('aria-label', mode.title);
    mode.replaceChildren(icon(name));
  };
  const choose = (id) => {
    noteSearch.mode = id;
    localStorage.setItem('mydia-note-search', id);
    $('note-mode-menu')?.close();
    paint();
    return runNoteSearch();
  };
  mode.addEventListener('click', () => popover('note-mode-menu', mode, SEARCH_MODES.map(([id, label, name, note]) =>
    el('button', { type: 'button', class: 'menu-row', id: 'note-mode-' + id, 'aria-pressed': String(id === noteSearch.mode), onclick: safe(() => choose(id)) },
      icon(name), el('span', { class: 'model-text' }, el('span', {}, label), el('small', {}, note)), id === noteSearch.mode ? icon('check') : null))));
  input.addEventListener('input', () => { clearTimeout(noteSearch.timer); noteSearch.timer = setTimeout(safe(runNoteSearch), noteSearch.mode === 'meaning' ? 450 : 200); });
  input.addEventListener('keydown', safe(async (e) => {
    if (e.key !== 'Enter' || e.isComposing || !input.value.trim()) return;
    e.preventDefault();
    if (noteSearch.mode === 'ai') return askAi(input.value.trim());
    return runNoteSearch();
  }));
  paint();
  $('notes-search').append(el('div', { class: 'note-field' }, input, mode));
}
