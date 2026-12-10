// Чат с локальной или облачной моделью. Ответ приходит потоком, его можно остановить.
const chat = { path: null, busy: false, abort: null };
const provider = () => state.status.providers.find((p) => p.id === $('model-select').value);
/** Название чата без даты в начале имени файла. */
const chatName = (path) => (isRoom(path) ? chatInfo(path)?.title || nameOf(roomDir(path)) : titleOf(path).slice(20) || titleOf(path));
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

function messageNode(role, text, meta, sources = [], index) {
  const body = el('div', { class: 'markdown' }, renderMarkdown(text, 'notes'));
  bubbleLayout(body);
  const mark = (node) => {
    if (index !== undefined) Object.assign(node.dataset, { index, meta: meta || '', role });
    node.rawText = text;
    return node;
  };
  if (role === 'user') {
    const bubble = el('div', { class: 'message user' + (body.querySelector('.album') ? ' has-media' : '') }, body);
    placeTime(bubble, body, meta);
    return mark(bubble);
  }
  if (index !== undefined) return mark(el('div', { class: 'message assistant' }, body, ...answerFooter(text, meta, sources)));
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
  // Кнопка «развернуть» — только когда текста много, как в Telegram.
  $('composer').classList.toggle('long', area.scrollHeight > 110);
  // Длинное сообщение разворачивает поле на весь экран; если свернули вручную — не мешаем, пока поле не опустеет.
  if (!area.value) chat.noAuto = false;
  if (area.value.length > (state.status?.expand_chars || 280) && !chat.noAuto && !$('composer').classList.contains('expanded')) setExpanded(true);
  window.paintAction?.();
}

function setExpanded(on) {
  $('composer').classList.toggle('expanded', on);
  setIcon($('expand-button'), on ? 'shrink' : 'expand');
}

function newChat() {
  if (chat.busy) return toast('Сначала остановите ответ');
  chat.path = null;
  chat.home = false;
  document.body.classList.remove('chats-home');
  stopChatFind();
  stopPick();
  document.body.classList.remove('drawer');
  $('chat-title').textContent = 'Новый чат';
  $('summarize-button').hidden = true;
  $('chat-pick-button').hidden = true;
  paintRoomHeader();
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
  stopChatFind();
  stopPick();
  $('chat-pick-button').hidden = false;
  chat.home = false;
  document.body.classList.remove('chats-home');
  const hidden = hiddenSet(path);
  $('chat-messages').replaceChildren(...withDates(messages.map((m, i) => ({ ...m, i })).filter((m) => !hidden.has(msgKey(m))), (m) => messageNode(m.role, m.text, m.meta, [], m.i)));
  if (!messages.length) $('chat-messages').append(el('div', { class: 'greeting room-empty' }, el('h2', {}, chatName(path)),
    el('p', { class: 'hint' }, roomKind(path) === 'notes' ? 'Кидайте сюда текст, фото, файлы, заметки и ссылки. Потом нажмите «Обработать ИИ».' : 'Напишите сообщение — ответит выбранная модель.')));
  scrollDown();
  await loadChats();
  paintRoomHeader();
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
  const process = chat.process;
  chat.process = false;
  if (!process && roomKind(chat.path) === 'notes') return postNote(typed);
  if (!$('model-select').value) return toast('Выберите модель', true);
  setBusy(true);
  chat.abort = new AbortController();
  // Откуда полетят картинки в сообщение.
  const thumbs = [...$('attach-strip').querySelectorAll('img')].map((img) => ({ url: img.src, from: img.getBoundingClientRect() }));
  // Как в Telegram: сообщение с вложениями появляется сразу, а загрузка идёт на нём.
  const pendingItems = attach.items.splice(0);
  paintAttached();
  const pending = pendingItems.length ? pendingBubble(typed, pendingItems) : null;
  if (pending) {
    if (!chat.path) $('chat-messages').replaceChildren();
    $('chat-messages').append(pending);
    $('chat-input').value = '';
    grow();
    scrollDown();
    flyToMessage(thumbs, pending);
  }
  let attached;
  try { attached = { items: pendingItems, ...(await uploadAll(pendingItems, pending)) }; } catch (e) { pending?.remove(); giveBack(pendingItems); if (pending) $('chat-input').value = typed; setBusy(false); return toast(e.message, true); }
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
  // В новом чате лента очищается строкой выше — тогда временного пузыря в ней уже нет.
  if (pending?.isConnected) pending.replaceWith(mine); else $('chat-messages').append(mine);
  $('chat-messages').append(answer);
  $('chat-input').value = '';
  setExpanded(false);
  grow();
  scrollDown();
  if (!pending) flyToMessage(thumbs, mine);
  const view = streamView(body);
  const picked = provider();
  try {
    const done = await stream('/api/chat', { path: chat.path, message, provider: picked.id, ...modelChoice(picked), ...(await accessFields(picked)), use_search: process ? false : useSearch(), ...searchScope(), think: thinking(), process }, (e) => {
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
      pending?.remove();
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
  safe(syncIndexes)();
}

/** Сообщение без ответа модели: дописывается в чат и появляется в ленте (с плашкой дня, если день сменился). */
async function postText(message, pending) {
  const done = await api('/api/rooms/note', { json: { path: chat.path, text: message } });
  $('chat-messages').querySelector('.room-empty')?.remove();
  const node = messageNode('user', message, done.meta, [], done.index);
  const nodes = [dateBefore(done.meta), node].filter(Boolean);
  if (pending?.isConnected) pending.replaceWith(...nodes); else $('chat-messages').append(...nodes);
  scrollDown();
  loadChats();
  return node;
}

/** Голосовая запись в чате-папке. */
const postVoice = (audio, text) => postText('🎙 Голосовая запись\n![[' + audio + ']]' + (text ? '\n\n' + text : ''));

/** Запись в «заметочный» чат: без ответа модели. */
async function postNote(typed) {
  // Как в Telegram: сообщение сразу в ленте, загрузка видна на нём — на своё устройство, потом на каждую ноду.
  const items = attach.items.splice(0);
  paintAttached();
  $('chat-input').value = '';
  grow();
  const bubble = items.length ? pendingBubble(typed, items) : null;
  if (bubble) { $('chat-messages').querySelector('.room-empty')?.remove(); $('chat-messages').append(bubble); scrollDown(); }
  try {
    const { links, paths } = await uploadAll(items, bubble);
    const node = await postText([typed, links.join('\n')].filter(Boolean).join('\n\n'), bubble);
    if (paths.length) trackDelivery(node, chat.path, paths);
  } catch (e) {
    bubble?.remove();
    giveBack(items);
    if (!$('chat-input').value) { $('chat-input').value = typed; grow(); }
    toast(e.message, true);
  }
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
  $('expand-button').addEventListener('click', () => { chat.noAuto = $('composer').classList.contains('expanded'); setExpanded(!$('composer').classList.contains('expanded')); $('chat-input').focus(); });
  initStick();
  initAttach();
  initChatMenu();
  initChatList();
  initRooms();
  initLightbox();
  initMsgSelect();
  $('model-select').addEventListener('change', () => { localStorage.setItem('mydia-model', $('model-select').value); paintModelButton(); });
  $('new-chat-button').addEventListener('click', () => newChatMenu($('new-chat-button')));
  $('header-new-chat').addEventListener('click', newChat);
  $('summarize-button').addEventListener('click', safe(summarize));
  newChat();
}

views.chat = { show: async () => { await loadStatus(); fillModels(); await loadChats(); if (narrow() && !chat.path && !$('chat-input').value) showChatsHome(); window.MyDiaAndroid?.ready?.(); } };
