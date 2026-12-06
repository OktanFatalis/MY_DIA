// Чат с локальной или облачной моделью. Ответ приходит потоком, его можно остановить.
const chat = { path: null, busy: false, abort: null };
const provider = () => state.status.providers.find((p) => p.id === $('model-select').value);
/** Название чата без даты в начале имени файла. */
const chatName = (path) => titleOf(path).slice(20) || titleOf(path);
const useSearch = () => $('use-search').getAttribute('aria-pressed') === 'true';
const thinking = () => $('think-button').getAttribute('aria-pressed') === 'true';

function fillModels() {
  const saved = $('model-select').value || localStorage.getItem('mydia-model') || state.status.default_provider;
  const list = state.status.providers;
  $('model-select').replaceChildren(...list.map((p) => el('option', { value: p.id }, p.name)));
  // Сопряжённая нода есть, но не отвечает — показываем это, а не молча прячем её модели.
  if (!state.status.peer_online) $('model-select').append(el('option', { value: '', disabled: true }, '↗ ноутбук не в сети'));
  if (list.some((p) => p.id === saved)) $('model-select').value = saved;
  paintModelButton();
}

function thoughtBlock() {
  const body = el('div', { class: 'thought-text' });
  return { node: el('details', { class: 'thought', hidden: true }, el('summary', {}, 'Рассуждения'), body), body };
}

function tools(text, meta) {
  return el('div', { class: 'message-tools' },
    iconButton('copy', 'Копировать', async () => { await navigator.clipboard.writeText(text); toast('Скопировано'); }),
    iconButton('save', 'Сохранить в заметки', async () => {
      const name = await askText({ title: 'Сохранить в заметки', value: text.replace(/[#*`>\[\]]/g, '').trim().slice(0, 40), ok: 'Сохранить', icon: 'save' });
      if (name) await createNote('notes', name, text + '\n');
    }),
    el('span', { class: 'message-meta' }, meta || ''));
}

function messageNode(role, text, meta, sources = []) {
  const body = el('div', { class: 'markdown' }, renderMarkdown(text, 'notes'));
  if (role === 'user') return el('div', { class: 'message user' }, body);
  return el('div', { class: 'message assistant' }, body, ...answerFooter(text, meta, sources));
}

function answerFooter(text, meta, sources = []) {
  // Источники с другой ноды помечены значком и открываются только для чтения.
  const chip = (s) => {
    const far = s.startsWith('peer:'), path = far ? s.slice(5) : s;
    return el('button', { type: 'button', class: 'chip' + (far ? ' far' : ''), title: path, onclick: safe(() => (far ? viewPeerFile(path) : openFile(path))) },
      icon(far ? (onPhone() ? 'laptop' : 'phone') : 'file'), titleOf(path));
  };
  return [sources.length ? el('div', { class: 'sources' }, sources.map(chip)) : null,
    tools(text, meta)].filter(Boolean);
}

function grow() {
  const area = $('chat-input');
  area.style.height = 'auto';
  area.style.height = area.scrollHeight + 'px';
  window.paintAction?.();
}

function setExpanded(on) {
  $('composer').classList.toggle('expanded', on);
  setIcon($('expand-button'), on ? 'shrink' : 'expand');
}

function newChat() {
  if (chat.busy) return toast('Сначала остановите ответ');
  chat.path = null;
  document.body.classList.remove('drawer');
  $('chat-title').textContent = 'Новый чат';
  $('summarize-button').hidden = true;
  if ($('chat-archive-button')) renderChats();
  const suggest = (label, text) => el('button', { type: 'button', class: 'chip', onclick: () => { $('chat-input').value = text; grow(); $('chat-input').focus(); } }, label);
  $('chat-messages').replaceChildren(el('div', { class: 'greeting' }, el('h2', {}, 'Чем помочь?'), el('div', { class: 'suggestions' },
    suggest('Найти в записях', 'Что у меня записано про '), suggest('Сохранить мысль', 'Сохрани в заметки: '),
    suggest('Запланировать', 'Добавь в календарь: '), suggest('Итоги недели', 'Подведи итоги моих записей за эту неделю'))));
}

async function openChat(path) {
  if (chat.busy) return toast('Сначала остановите ответ');
  const messages = await api('/api/chat?' + query({ path }));
  chat.path = path;
  document.body.classList.remove('drawer');
  $('chat-title').textContent = chatName(path);
  $('summarize-button').hidden = false;
  $('chat-messages').replaceChildren(...messages.map((m) => messageNode(m.role, m.text, m.meta)));
  scrollDown();
  await loadChats();
}

function setBusy(on) {
  chat.busy = on;
  const button = $('send-button');
  setIcon(button, on ? 'stop' : 'send');
  button.title = on ? 'Стоп' : 'Отправить';
  button.classList.toggle('stopping', on);
  paintAction();
}

async function send(event) {
  event.preventDefault();
  if (chat.busy) { chat.abort.abort(); return; }
  const typed = $('chat-input').value.trim();
  if ((!typed && !attach.items.length) || voice.active) return;
  if (!$('model-select').value) return toast('Выберите модель', true);
  setBusy(true);
  chat.abort = new AbortController();
  // Откуда полетят картинки в сообщение.
  const thumbs = [...$('attach-strip').querySelectorAll('img')].map((img) => ({ url: img.src, from: img.getBoundingClientRect() }));
  let attached;
  try { attached = await takeAttached(); } catch (e) { setBusy(false); return toast(e.message, true); }
  const message = [typed, attached.links.join('\n')].filter(Boolean).join('\n\n');
  if (!chat.path) $('chat-messages').replaceChildren();
  const mine = messageNode('user', message);
  const thought = thoughtBlock();
  const body = el('div', { class: 'markdown' });
  const label = el('span', {}, 'Отправляю…');
  const seconds = el('span', { class: 'hint' });
  const waiting = el('div', { class: 'typing' }, el('i'), el('i'), el('i'), label, seconds);
  const answer = el('div', { class: 'message assistant' }, thought.node, body, waiting);
  const started = Date.now();
  const timer = setInterval(() => { seconds.textContent = Math.round((Date.now() - started) / 1000) + ' с'; }, 1000);
  $('chat-messages').append(mine, answer);
  $('chat-input').value = '';
  setExpanded(false);
  grow();
  scrollDown();
  flyToMessage(thumbs, mine);
  const view = streamView(body);
  const picked = provider();
  try {
    const done = await stream('/api/chat', { path: chat.path, message, provider: picked.id, ...modelChoice(picked), use_search: useSearch(), ...searchScope(), think: thinking() }, (e) => {
      if (e.t === 'delta') { waiting.hidden = true; view.push(e.text); }
      else if (e.t === 'think') { thought.node.hidden = false; thought.body.textContent += e.text; label.textContent = 'Думаю…'; follow(); }
      else if (e.t === 'status') { label.textContent = e.text; waiting.hidden = false; follow(); }
      else if (e.t === 'restart') view.reset();
    }, chat.abort.signal);
    chat.path = done.path;
    waiting.remove();
    // Ответ дописывается на месте: замена всего сообщения дёргала бы экран.
    await view.finish(done.reply);
    answer.append(...answerFooter(done.reply, done.meta, done.sources));
    glide();
    $('chat-title').textContent = chatName(done.path);
    $('summarize-button').hidden = false;
  } catch (e) {
    if (e.name === 'AbortError') {
      view.stop();
      waiting.remove();
      answer.append(el('div', { class: 'hint' }, 'Остановлено'), tools(view.text, ''));
      // Нода сохраняет начало ответа в чат — подхватываем его.
      await new Promise((r) => setTimeout(r, 1500));
      const list = await loadChats();
      if (!chat.path && list[0] && list[0].mtime > started - 2000) { chat.path = list[0].path; $('summarize-button').hidden = false; }
    } else {
      // Вопрос не теряем: возвращаем его в поле ввода.
      view.stop();
      mine.remove();
      answer.remove();
      $('chat-input').value = typed;
      giveBack(attached.items);
      grow();
      toast(e.message, true);
    }
  } finally {
    clearInterval(timer);
    setBusy(false);
  }
  await safe(loadChats)();
}

async function summarize() {
  const folder = await askText({ title: 'Конспект диалога', label: 'Папка в заметках', value: 'Конспекты', ok: 'Составить', icon: 'save' });
  if (!folder) return;
  $('summarize-button').disabled = true;
  toast('Составляю конспект…');
  try {
    const res = await api('/api/chat/summarize', { json: { path: chat.path, provider: $('model-select').value, folder } });
    await loadTree();
    await openFile(res.path);
  } finally {
    $('summarize-button').disabled = false;
  }
}

function initChat() {
  $('composer').addEventListener('submit', send);
  $('chat-input').addEventListener('input', grow);
  $('chat-input').addEventListener('keydown', (e) => {
    const typing = $('composer').classList.contains('expanded') || innerWidth <= 760;
    if (e.key === 'Enter' && !e.isComposing && (e.ctrlKey || (!e.shiftKey && !typing))) { e.preventDefault(); $('composer').requestSubmit(); }
  });
  $('expand-button').addEventListener('click', () => { setExpanded(!$('composer').classList.contains('expanded')); $('chat-input').focus(); });
  initStick();
  initAttach();
  initChatMenu();
  initChatList();
  $('model-select').addEventListener('change', () => { localStorage.setItem('mydia-model', $('model-select').value); paintModelButton(); });
  $('new-chat-button').addEventListener('click', newChat);
  $('header-new-chat').addEventListener('click', newChat);
  $('summarize-button').addEventListener('click', safe(summarize));
  newChat();
}

views.chat = { show: async () => { await loadStatus(); fillModels(); await loadChats(); } };
