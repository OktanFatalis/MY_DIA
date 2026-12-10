// Выделение сообщений, как в Telegram: долгое нажатие (или правая кнопка мыши) выбирает пузырь,
// дальше нажатия добавляют и снимают; сверху — панель: копировать, изменить, скачать, переслать, удалить.
const msgPick = { set: new Set() };

const pickedNodes = () => [...$('chat-messages').querySelectorAll('.message.picked')];
const pickItem = (n) => ({ index: Number(n.dataset.index), meta: n.dataset.meta || '' });
const stripEmbeds = (text) => (text || '').replace(/!\[\[[^\]]+\]\]/g, '').replace(/\n{3,}/g, '\n\n').trim();
/** Файлы сообщения: пути фото и файлов из ![[…]]. */
const mediaOf = (n) => [...(n.rawText || '').matchAll(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)].map((m) => m[1]).filter((p) => !p.startsWith('geo:'));

function stopPick() {
  msgPick.manual = false;
  pickedNodes().forEach((n) => n.classList.remove('picked'));
  document.body.classList.remove('msg-picking');
  $('pick-bar')?.remove();
}

function toggleMsgPick(node) {
  getSelection().removeAllRanges();
  node.classList.toggle('picked');
  navigator.vibrate?.(8);
  if (!pickedNodes().length && !msgPick.manual) return stopPick();
  document.body.classList.add('msg-picking');
  paintPickBar();
}

/** Кнопка в шапке: режим выбора без долгого нажатия — дальше нажатия выбирают сообщения. */
function startPickMode() {
  if (!$('chat-messages').querySelector('.message[data-index]')) return toast('Пока нечего выбирать', true);
  msgPick.manual = true;
  document.body.classList.add('msg-picking');
  paintPickBar();
  toast('Нажимайте сообщения, чтобы выбрать');
}

function paintPickBar() {
  const list = pickedNodes();
  if (!list.length) {
    const empty = $('pick-bar') || el('div', { id: 'pick-bar' });
    empty.replaceChildren(iconButton('close', 'Отмена', stopPick, { id: 'pick-close' }), el('span', { id: 'pick-count' }, 'Выберите сообщения'));
    if (!empty.isConnected) $('view-chat').querySelector('.view-header').append(empty);
    return;
  }
  const one = list.length === 1 ? list[0] : null;
  const files = list.flatMap(mediaOf);
  const canEdit = one && one.dataset.role === 'user' && roomKind(chat.path) === 'notes';
  const bar = $('pick-bar') || el('div', { id: 'pick-bar' });
  bar.replaceChildren(iconButton('close', 'Снять выделение', stopPick, { id: 'pick-close' }), el('span', { id: 'pick-count' }, String(list.length)), el('span', { class: 'spacer' }),
    iconButton('copy', 'Копировать', safe(copyPicked), { id: 'pick-copy' }),
    canEdit ? iconButton('edit', 'Изменить', safe(() => editMessage(one)), { id: 'pick-edit' }) : '',
    files.length ? iconButton('download', 'Скачать', safe(() => saveFiles(files)), { id: 'pick-download' }) : '',
    isRoom(chat.path) || chat.path ? iconButton('forward', 'Переслать', safe(() => forwardMessages(list.map(pickItem))), { id: 'pick-forward' }) : '',
    iconButton('trash', 'Удалить', safe(() => deleteMessages(list.map(pickItem))), { id: 'pick-delete', class: 'danger' }));
  if (!bar.isConnected) $('view-chat').querySelector('.view-header').append(bar);
}

async function copyPicked() {
  const list = pickedNodes();
  const text = list.map((n) => stripEmbeds(n.rawText)).filter(Boolean).join('\n\n');
  const files = list.flatMap(mediaOf);
  // Одно фото без текста — копируем саму картинку (где буфер это умеет).
  if (!text && files.length === 1 && /\.(png|jpe?g|webp|avif|gif)$/i.test(files[0]) && window.ClipboardItem && navigator.clipboard?.write) {
    try {
      const bmp = await createImageBitmap(await (await fetch(rawUrl(files[0]))).blob());
      const canvas = el('canvas', { width: bmp.width, height: bmp.height });
      canvas.getContext('2d').drawImage(bmp, 0, 0);
      const png = await new Promise((r) => canvas.toBlob(r, 'image/png'));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      stopPick();
      return toast('Фото скопировано');
    } catch { /* ниже — ссылкой */ }
  }
  await clip.write(text || files.map((f) => '![[' + f + ']]').join('\n'));
  stopPick();
  toast(list.length > 1 ? 'Сообщения скопированы' : 'Текст скопирован');
}

/** Скачать: на телефоне — в галерею (Pictures/MY_DIA) или «Загрузки», в браузере — обычной загрузкой. */
async function saveFiles(paths) {
  for (const p of paths) {
    if (window.MyDiaAndroid?.saveFile) {
      const err = MyDiaAndroid.saveFile(p);
      if (err) throw new Error(nameOf(p) + ': ' + err);
    } else {
      const a = el('a', { href: rawUrl(p), download: nameOf(p), hidden: true });
      document.body.append(a);
      a.click();
      a.remove();
    }
  }
  stopPick();
  toast(window.MyDiaAndroid?.saveFile ? 'Сохранено: ' + (paths.length > 1 ? paths.length + ' файла' : nameOf(paths[0])) + ' — в галерее и «Загрузках»' : 'Скачиваю');
}

/** Изменить текст (подпись) сообщения; фото и файлы остаются. */
async function editMessage(node) {
  const files = mediaOf(node);
  const area = el('textarea', { class: 'tg-textarea', id: 'edit-message-text', rows: 4, value: stripEmbeds(node.rawText) });
  const text = await tgAlert({ id: 'edit-message', title: files.length ? 'Изменить подпись' : 'Изменить сообщение', ok: 'Сохранить', focus: area, body: [area],
    submit: () => [area.value.trim(), files.map((f) => '![[' + f + ']]').join('\n')].filter(Boolean).join('\n\n') || (() => { throw new Error('Пустое сообщение'); })() });
  if (!text) return;
  await api('/api/chat/messages', { json: { path: chat.path, action: 'edit', items: [pickItem(node)], text } });
  stopPick();
  await reopenChat();
}

/** Скрытые только на этом устройстве сообщения: ключ — подпись и начало текста. */
const hiddenKey = (path) => 'mydia-hidden:' + path;
const msgKey = (m) => m.meta + '|' + (m.text || '').slice(0, 80);
const hiddenSet = (path) => new Set(JSON.parse(localStorage.getItem(hiddenKey(path)) || '[]'));

async function deleteMessages(items) {
  const files = pickedNodes().flatMap(mediaOf).length;
  const everywhere = tgCheck('delete-everywhere', true);
  const keys = pickedNodes().map((n) => n.dataset.meta + '|' + (n.rawText || '').slice(0, 80));
  const ok = await tgAlert({ id: 'delete-messages', title: items.length > 1 ? 'Удалить ' + items.length + ' сообщения?' : 'Удалить сообщение?', ok: 'Удалить', danger: true,
    body: [el('label', { class: 'tg-row-label' }, tgRow({ icon: 'trash', title: 'Удалить на всех устройствах', sub: 'Выключите — сообщения исчезнут только на этом устройстве', right: everywhere })),
      el('p', { class: 'tg-hint' }, 'Удаление на всех устройствах касается тех, где хранится чат.' + (files ? ' Фото и файлы из папки чата уйдут в корзину.' : ''))], submit: () => true });
  if (!ok) return;
  if (!everywhere.checked) {
    const set = hiddenSet(chat.path);
    keys.forEach((k) => set.add(k));
    localStorage.setItem(hiddenKey(chat.path), JSON.stringify([...set]));
    stopPick();
    await reopenChat();
    return toast('Скрыто на этом устройстве');
  }
  await api('/api/chat/messages', { json: { path: chat.path, action: 'delete', items } });
  stopPick();
  await reopenChat();
  toast('Удалено');
}

/** Переслать в другой чат: список чатов, как «Переслать» в Telegram. */
async function forwardMessages(items) {
  const others = chats.list.filter((c) => c.path !== chat.path);
  if (!others.length) return toast('Других чатов пока нет', true);
  let done = () => {};
  const chosen = new Promise((r) => { done = (p) => { r(p); $('forward-pick')?.close(); }; });
  const page = tgPage({ id: 'forward-pick', title: 'Переслать в…', body: [el('div', { class: 'tg-list' }, others.map((c) => { const row = tgRow({ title: c.title || chatName(c.path), sub: c.preview || '', onclick: () => done(c.path), id: 'forward-' + c.path }); row.prepend(avatarNode({ title: c.title || chatName(c.path), icon: c.icon, photo: c.photo, kind: c.kind }, 40)); return row; }))] });
  const to = await Promise.race([chosen, page.then(() => null)]);
  if (!to) return;
  await api('/api/chat/forward', { json: { from: chat.path, items, to } });
  stopPick();
  await loadChats();
  toast('Переслано в «' + (chatInfo(to)?.title || chatName(to)) + '»');
}

/** Только что отправленные сообщения ещё без номеров: берём их из чата, чтобы их можно было выделить. */
async function syncIndexes() {
  if (!chat.path || document.body.classList.contains('msg-picking')) return;
  const list = await api('/api/chat?' + query({ path: chat.path }));
  const hidden = hiddenSet(chat.path);
  const shown = list.map((m, i) => ({ ...m, i })).filter((m) => !hidden.has(msgKey(m)));
  const nodes = [...$('chat-messages').querySelectorAll('.message:not(.pending-send)')];
  if (nodes.length !== shown.length) return;
  nodes.forEach((n, k) => { Object.assign(n.dataset, { index: shown[k].i, meta: shown[k].meta || '', role: shown[k].role }); n.rawText = shown[k].text; });
}

/** Перерисовать чат после правки, сохранив место прокрутки. */
async function reopenChat() {
  const box = $('chat-messages'), top = box.scrollTop;
  await openChat(chat.path);
  box.scrollTop = top;
  await loadChats();
}

function initMsgSelect() {
  const box = $('chat-messages');
  // Нажатие рядом с пузырём, в его строке, тоже выбирает его: ищем сообщение по высоте касания.
  const rowAt = (e) => {
    if (e.target.closest('.message, .date-chip, .greeting, button, a')) return null;
    return [...box.querySelectorAll('.message[data-index]')].find((m) => { const r = m.getBoundingClientRect(); return e.clientY >= r.top - 4 && e.clientY <= r.bottom + 4; }) || null;
  };
  // На самом тексте долгое нажатие и правая кнопка — это выделение и «Копировать», а не выбор сообщения.
  const onText = (e) => !document.body.classList.contains('msg-picking') && !!e.target.closest('.message > :not(.message-time, .sources)')
    && !e.target.closest('.album, img, .player, .video-card, .file-card, .file-chip, .board-card, .pdf-card, .geo-card');
  const target = (e) => (e.target.closest('a:not(.file-card), button, audio, input, video[controls]') || onText(e) ? null : e.target.closest('.message[data-index]') || rowAt(e));
  onHold(box, (e) => !!target(e), (x, y, e) => { const n = target(e); if (n && !n.classList.contains('picked')) toggleMsgPick(n); }, 420);
  // На телефоне долгое нажатие приходит как contextmenu — выбираем сообщение по нему.
  box.addEventListener('contextmenu', (e) => {
    const n = target(e);
    if (!n) return;
    e.preventDefault();
    if (!n.classList.contains('picked')) toggleMsgPick(n);
  });
  $('chat-pick-button').addEventListener('click', startPickMode);
  // В режиме выделения нажатие выбирает, а не открывает.
  box.addEventListener('click', (e) => {
    if (!document.body.classList.contains('msg-picking')) return;
    const n = e.target.closest('.message[data-index]') || rowAt(e);
    e.preventDefault();
    e.stopPropagation();
    if (n) toggleMsgPick(n);
  }, true);
}
