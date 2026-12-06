// Панель форматирования и меню «/» в редакторе.
const isoDate = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

const BLOCKS = [
  ['heading', 'Заголовок', '## ', ''], ['list', 'Список', '- ', ''], ['task', 'Задача', '- [ ] ', ''],
  ['quote', 'Цитата', '> ', ''], ['bold', 'Жирный', '**', '**'], ['code', 'Код', '```\n', '\n```'],
  ['link', 'Ссылка на заметку', '[[', ']]'], ['square', 'Таблица', '| Колонка | Колонка |\n|---|---|\n| ', ' |  |'],
  ['today', 'Сегодняшняя дата', () => isoDate(new Date()), ''], ['file', 'Разделитель', '\n---\n', ''],
];
const slash = { at: -1, active: 0, items: [] };

function insertBlock([, , before, after]) {
  const area = $('editor');
  if (area.readOnly) return;
  const head = typeof before === 'function' ? before() : before;
  const { selectionStart: from, selectionEnd: to } = area;
  const picked = area.value.slice(from, to);
  area.setRangeText(head + picked + after, from, to, 'end');
  area.selectionStart = area.selectionEnd = from + head.length + picked.length;
  area.focus();
  markDirty();
}

function closeSlash() {
  slash.at = -1;
  $('slash-menu').hidden = true;
}

function pickSlash(block) {
  const area = $('editor');
  area.setRangeText('', slash.at, area.selectionStart, 'end');
  closeSlash();
  insertBlock(block);
}

function drawSlash() {
  const area = $('editor');
  const typed = area.value.slice(slash.at + 1, area.selectionStart).toLowerCase();
  slash.items = BLOCKS.filter((b) => b[1].toLowerCase().includes(typed));
  if (area.selectionStart <= slash.at || !slash.items.length || typed.includes('\n')) return closeSlash();
  slash.active = Math.min(slash.active, slash.items.length - 1);
  const menu = $('slash-menu');
  menu.replaceChildren(...slash.items.map((b, i) => el('button', { type: 'button', class: i === slash.active ? 'active' : '', onpointerdown: (e) => { e.preventDefault(); pickSlash(b); } }, icon(b[0]), b[1])));
  // Строку курсора оцениваем по числу переносов выше него.
  const box = area.getBoundingClientRect();
  const line = area.value.slice(0, slash.at).split('\n').length;
  menu.style.left = Math.max(8, box.left + parseFloat(getComputedStyle(area).paddingLeft)) + 'px';
  menu.style.top = Math.min(innerHeight - 300, box.top + 16 + line * 28 - area.scrollTop + 4) + 'px';
  menu.hidden = false;
}

function initEditor() {
  $('format-bar').replaceChildren(...BLOCKS.map((b) => iconButton(b[0], b[1], () => insertBlock(b))));
  const area = $('editor');
  area.addEventListener('input', (e) => {
    const at = area.selectionStart - 1;
    if (e.data === '/' && (at === 0 || /\s/.test(area.value[at - 1]))) { slash.at = at; slash.active = 0; }
    if (slash.at >= 0) drawSlash();
  });
  area.addEventListener('keydown', (e) => {
    if (slash.at < 0) return;
    if (e.key === 'Escape') closeSlash();
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      slash.active = (slash.active + (e.key === 'ArrowDown' ? 1 : -1) + slash.items.length) % slash.items.length;
      drawSlash();
    } else if (e.key === 'Enter' || e.key === 'Tab') pickSlash(slash.items[slash.active]);
    else return;
    e.preventDefault();
  });
  area.addEventListener('blur', closeSlash);
}
