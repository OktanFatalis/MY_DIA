// Фото на весь экран, как в Telegram: вырастает из пузыря и уходит в него обратно; листать стрелками и свайпом,
// двойное нажатие — крупнее, свайп вниз — закрыть. Внизу: скачать, поделиться, переслать, к сообщению, удалить.
const lightbox = { items: [], at: 0, zoom: false };
const EASE = 'cubic-bezier(.2,.8,.2,1)';

/** Прямоугольник фото в ленте, если оно сейчас видно. */
function thumbRect(it) {
  const n = it?.node;
  if (!n?.isConnected) return null;
  const r = n.getBoundingClientRect();
  return r.bottom > 0 && r.top < innerHeight && r.width ? r : null;
}

/** Фото «летит» из from в своё место (или обратно); back — в обратную сторону. */
function lbFly(img, from, back) {
  const to = img.getBoundingClientRect();
  if (!from || !to.width) return Promise.resolve();
  const s = from.width / to.width;
  const shift = 'translate(' + (from.left + from.width / 2 - to.left - to.width / 2) + 'px,' + (from.top + from.height / 2 - to.top - to.height / 2) + 'px) scale(' + s + ')';
  const frames = back ? [{ transform: 'none' }, { transform: shift }] : [{ transform: shift, borderRadius: '12px' }, { transform: 'none', borderRadius: '0' }];
  return img.animate(frames, { duration: back ? 220 : 280, easing: EASE, fill: 'forwards' }).finished.catch(() => {});
}

async function closeLightbox() {
  const box = $('lightbox');
  if (!box || box.closing) return !!box;
  box.closing = true;
  document.removeEventListener('keydown', lightboxKeys);
  const img = $('lightbox-image');
  const from = thumbRect(lightbox.items[lightbox.at]);
  box.classList.add('leaving');
  await (from && !lightbox.zoom ? lbFly(img, from, true) : img.animate([{ opacity: 1 }, { opacity: 0, transform: 'scale(.92)' }], { duration: 160, fill: 'forwards' }).finished);
  box.remove();
  return true;
}

function lightboxKeys(e) {
  if (e.key === 'Escape') closeLightbox();
  else if (e.key === 'ArrowLeft') showLightbox(lightbox.at - 1);
  else if (e.key === 'ArrowRight') showLightbox(lightbox.at + 1);
}

function showLightbox(i) {
  if (i < 0 || i >= lightbox.items.length) return;
  lightbox.at = i;
  lightbox.zoom = false;
  const it = lightbox.items[i];
  const img = $('lightbox-image');
  img.classList.remove('zoomed');
  img.style.transform = '';
  img.src = it.src;
  img.alt = it.caption || 'Фото';
  $('lightbox-count').textContent = lightbox.items.length > 1 ? (i + 1) + ' из ' + lightbox.items.length : '';
  $('lightbox-caption').textContent = it.caption || '';
  $('lightbox-when').textContent = shortTime(it.meta);
  $('lightbox-prev').hidden = i === 0;
  $('lightbox-next').hidden = i === lightbox.items.length - 1;
  const inChat = it.index !== undefined;
  for (const id of ['lightbox-goto', 'lightbox-forward', 'lightbox-delete']) $(id).hidden = !inChat;
}

const lbItem = () => lightbox.items[lightbox.at];
const lbAct = (name, label, id, run) => el('button', { type: 'button', class: 'lightbox-act', id, title: label, onclick: safe(run) }, icon(name), el('small', {}, label));

async function shareCurrent() {
  const it = lbItem();
  if (window.MyDiaAndroid?.shareFile) return MyDiaAndroid.shareFile(it.path);
  const blob = await (await fetch(it.src)).blob();
  const file = new File([blob], nameOf(it.path) || 'фото.jpg', { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) return navigator.share({ files: [file] }).catch(() => {});
  await clip.write(location.origin + it.src);
  toast('Ссылка скопирована');
}

/** Удалить фото: одно в сообщении — всё сообщение, в альбоме или с подписью — только это фото. */
async function deleteCurrent() {
  const it = lbItem();
  const node = it.message || $('chat-messages').querySelector('.message[data-index="' + it.index + '"]');
  if (!node) throw new Error('Откройте чат с этим фото');
  const rest = (node.rawText || '').replace(new RegExp('!\\[\\[' + it.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\|[^\\]]*)?\\]\\]\\n?'), '').trim();
  const ok = await tgAlert({ id: 'lightbox-delete-ask', title: 'Удалить фото?', ok: 'Удалить', danger: true, body: [el('p', { class: 'tg-hint' }, rest ? 'Фото уберётся из сообщения на всех устройствах.' : 'Сообщение с фото удалится на всех устройствах, файл уйдёт в корзину.')], submit: () => true });
  if (!ok) return;
  const item = { index: Number(node.dataset.index), meta: node.dataset.meta || '' };
  await api('/api/chat/messages', { json: rest ? { path: chat.path, action: 'edit', items: [item], text: rest } : { path: chat.path, action: 'delete', items: [item] } });
  $('lightbox')?.remove();
  await reopenChat();
  toast('Фото удалено');
}

/** items: [{ src, path, caption, index, meta, node, message }]; from — фото, из которого открыли. */
function openLightbox(items, at = 0) {
  $('lightbox')?.remove();
  lightbox.items = items;
  const img = el('img', { id: 'lightbox-image', draggable: false });
  const stage = el('div', { id: 'lightbox-stage' }, img);
  const goTo = () => { const it = lbItem(); $('lightbox')?.remove(); $('chat-info')?.close(); jumpToMessage(it.index); };
  const box = el('div', { id: 'lightbox', role: 'dialog', 'aria-label': 'Просмотр фото' },
    el('div', { class: 'lightbox-top' }, iconButton('left', 'Закрыть', closeLightbox, { id: 'lightbox-close' }),
      el('div', { class: 'lightbox-title' }, el('strong', { id: 'lightbox-count' }), el('small', { id: 'lightbox-when' }))),
    stage, iconButton('left', 'Предыдущее', () => showLightbox(lightbox.at - 1), { id: 'lightbox-prev', class: 'lightbox-arrow' }),
    iconButton('right', 'Следующее', () => showLightbox(lightbox.at + 1), { id: 'lightbox-next', class: 'lightbox-arrow' }),
    el('div', { class: 'lightbox-bottom' }, el('div', { id: 'lightbox-caption' }),
      el('div', { class: 'lightbox-acts' }, lbAct('download', 'Скачать', 'lightbox-download', () => saveFiles([lbItem().path])), lbAct('share', 'Поделиться', 'lightbox-share', shareCurrent),
        lbAct('forward', 'Переслать', 'lightbox-forward', async () => { const it = lbItem(); await forwardMessages([{ index: it.index, meta: it.meta }]); }),
        lbAct('chat', 'В чате', 'lightbox-goto', goTo), lbAct('trash', 'Удалить', 'lightbox-delete', deleteCurrent))));
  // Нажатие мимо фото закрывает; одиночное по фото — прячет панели; двойное — увеличивает.
  stage.addEventListener('click', (e) => { if (e.target === stage) closeLightbox(); else box.classList.toggle('bare'); });
  img.addEventListener('dblclick', () => { lightbox.zoom = !lightbox.zoom; img.classList.toggle('zoomed', lightbox.zoom); });
  let start = null;
  stage.addEventListener('pointerdown', (e) => { if (!lightbox.zoom) start = { x: e.clientX, y: e.clientY }; });
  stage.addEventListener('pointermove', (e) => {
    if (!start) return;
    const dy = Math.max(0, e.clientY - start.y);
    img.style.transform = 'translate(' + (e.clientX - start.x) + 'px,' + dy + 'px) scale(' + (1 - Math.min(dy, 300) / 1200) + ')';
    box.style.setProperty('--fade', String(1 - Math.min(dy, 300) / 400));
  });
  stage.addEventListener('pointerup', (e) => {
    if (!start) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    start = null;
    box.style.removeProperty('--fade');
    if (dy > 110 && Math.abs(dx) < dy) return closeLightbox();
    img.style.transform = '';
    if (dx < -60) showLightbox(lightbox.at + 1);
    else if (dx > 60) showLightbox(lightbox.at - 1);
  });
  document.body.append(box);
  document.addEventListener('keydown', lightboxKeys);
  showLightbox(at);
  const from = thumbRect(items[at]);
  img.style.visibility = 'hidden';
  (img.decode ? img.decode() : Promise.resolve()).catch(() => {}).then(() => { img.style.visibility = ''; return lbFly(img, from, false); }).then(() => img.getAnimations().forEach((a) => a.cancel()));
}

/** Фото чата для просмотра: и сжатые (в альбомах), и оригиналы (карточки файлов). */
function chatPhotos() {
  return [...$('chat-messages').querySelectorAll('.markdown .album img, .markdown .file-card.original')].map((n) => {
    const message = n.closest('.message[data-index]');
    const path = n.dataset.path || new URL(n.src, location.href).searchParams.get('path') || '';
    const caption = message ? stripEmbeds(message.rawText).split('\n')[0].slice(0, 200) : '';
    return { src: rawUrl(path), path, caption, node: n, message, index: message ? Number(message.dataset.index) : undefined, meta: message?.dataset.meta || '' };
  });
}

/** Нажатие на фото в сообщениях открывает его на весь экран со всеми фото чата. */
function initLightbox() {
  $('chat-messages').addEventListener('click', (e) => {
    const hit = e.target.closest('.markdown .album img, .markdown .file-card.original');
    if (!hit || document.body.classList.contains('msg-picking')) return;
    e.preventDefault();
    const all = chatPhotos();
    openLightbox(all, Math.max(0, all.findIndex((x) => x.node === hit)));
  });
}
