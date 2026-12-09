// Поиск в открытом чате, как в Telegram: поле в шапке, подсветка совпадений, «↑ ↓ 3 из 12», список и календарь.
const finder = { on: false, hits: [], at: 0, q: '', timer: null };

/** Снимает подсветку совпадений. */
function clearMarks() {
  $('chat-messages').querySelectorAll('mark.find-mark').forEach((m) => m.replaceWith(document.createTextNode(m.textContent)));
  $('chat-messages').querySelectorAll('.message.hit').forEach((n) => n.classList.remove('hit'));
  $('chat-messages').normalize();
}

/** Подсвечивает слово во всех найденных сообщениях. */
function markHits() {
  clearMarks();
  const q = finder.q.toLowerCase();
  if (!q) return;
  for (const hit of finder.hits) {
    const node = $('chat-messages').querySelector('[data-index="' + hit.index + '"]');
    if (!node) continue;
    node.classList.add('hit');
    const walker = document.createTreeWalker(node.querySelector('.markdown') || node, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    for (const t of texts) {
      const lower = t.data.toLowerCase();
      let at = lower.indexOf(q);
      if (at < 0) continue;
      const frag = document.createDocumentFragment();
      let from = 0;
      while (at >= 0) {
        frag.append(t.data.slice(from, at), el('mark', { class: 'find-mark' }, t.data.slice(at, at + q.length)));
        from = at + q.length;
        at = lower.indexOf(q, from);
      }
      frag.append(t.data.slice(from));
      t.replaceWith(frag);
    }
  }
}

function paintFindNav() {
  const n = finder.hits.length;
  $('chat-find-count').textContent = !finder.q ? 'Введите слово' : n ? (finder.at + 1) + ' из ' + n : 'Ничего не найдено';
  $('chat-find-up').disabled = !n || finder.at >= n - 1;
  $('chat-find-down').disabled = !n || finder.at <= 0;
}

/** К совпадению номер i (0 — самое новое). */
function goHit(i) {
  if (!finder.hits.length) return paintFindNav();
  finder.at = Math.max(0, Math.min(finder.hits.length - 1, i));
  $('chat-messages').querySelectorAll('.message.hit-current').forEach((n) => n.classList.remove('hit-current'));
  const node = $('chat-messages').querySelector('[data-index="' + finder.hits[finder.at].index + '"]');
  node?.classList.add('hit-current');
  node?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  paintFindNav();
}

async function runFind() {
  finder.q = $('chat-find-input').value.trim();
  finder.hits = finder.q ? (await api('/api/rooms/find?' + query({ path: chat.path, kind: 'text', q: finder.q }))).items : [];
  markHits();
  goHit(0);
  if (!$('chat-find-list').hidden) paintFindList();
}

/** Список всех совпадений: дата и фрагмент, нажатие — к сообщению. */
function paintFindList() {
  const list = $('chat-find-list');
  list.replaceChildren(...finder.hits.map((h, i) => {
    const row = tgRow({ icon: 'chat', title: h.text, sub: shortTime(h.meta), cls: 'find-row' + (i === finder.at ? ' checked' : ''), onclick: () => { list.hidden = true; goHit(i); } });
    return row;
  }), finder.hits.length ? '' : el('p', { class: 'tg-hint' }, finder.q ? 'Ничего не найдено' : 'Введите слово для поиска'));
}

function startChatFind() {
  if (!chat.path) return toast('Сначала откройте чат', true);
  if (finder.on) return $('chat-find-input').focus();
  finder.on = true;
  document.body.classList.add('chat-finding');
  const input = el('input', { id: 'chat-find-input', type: 'search', placeholder: 'Поиск в чате', autocomplete: 'off', enterKeyHint: 'search' });
  input.addEventListener('input', () => { clearTimeout(finder.timer); finder.timer = setTimeout(safe(runFind), 220); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') stopChatFind();
    if (e.key === 'Enter') { e.preventDefault(); goHit(e.shiftKey ? finder.at - 1 : finder.at + 1); }
  });
  const bar = el('div', { id: 'chat-find-bar' }, iconButton('left', 'Закрыть поиск', stopChatFind, { id: 'chat-find-close' }), input,
    iconButton('today', 'Перейти к дате', () => openDatePicker(), { id: 'chat-find-date' }));
  const nav = el('div', { id: 'chat-find-nav' },
    iconButton('list', 'Список результатов', () => { const l = $('chat-find-list'); l.hidden = !l.hidden; if (!l.hidden) paintFindList(); }, { id: 'chat-find-list-button' }),
    el('span', { id: 'chat-find-count' }), iconButton('up', 'Раньше', () => goHit(finder.at + 1), { id: 'chat-find-up' }), iconButton('down', 'Позже', () => goHit(finder.at - 1), { id: 'chat-find-down' }));
  const list = el('div', { id: 'chat-find-list', class: 'tg-list', hidden: true });
  document.querySelector('#view-chat .view-header').append(bar);
  $('chat-messages').before(list);
  $('composer').before(nav);
  Object.assign(find, { hits: [], at: 0, q: '' });
  paintFindNav();
  input.focus();
}

function stopChatFind() {
  if (!finder.on) return false;
  finder.on = false;
  clearMarks();
  ['chat-find-bar', 'chat-find-nav', 'chat-find-list'].forEach((id) => $(id)?.remove());
  document.body.classList.remove('chat-finding');
  return true;
}
