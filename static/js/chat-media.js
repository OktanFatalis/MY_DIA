// Общие медиа чата, как в профиле Telegram: фото, файлы, ссылки, голосовые, заметки.
const MEDIA_TABS = [['photo', 'Фото'], ['file', 'Файлы'], ['link', 'Ссылки'], ['voice', 'Голос'], ['note', 'Заметки']];
const media = { tab: 'photo' };

const hostOf = (url) => { try { return new URL(url).host; } catch { return url; } };
const shortTime = (meta) => (meta || '').split(' · ')[0];
/** «2026-12-08 18:09» → «08.12». */
const shortDay = (meta) => { const t = shortTime(meta); return t.length >= 10 ? t.slice(8, 10) + '.' + t.slice(5, 7) : t; };

/** Прокрутка к сообщению и короткая подсветка. */
function jumpToMessage(index) {
  $('chat-info')?.close();
  const node = $('chat-messages').querySelector('[data-index="' + index + '"]');
  if (!node) return toast('Сообщение не найдено', true);
  node.scrollIntoView({ behavior: 'smooth', block: 'center' });
  node.classList.remove('flash');
  void node.offsetWidth;
  node.classList.add('flash');
}

function mediaItem(it, all) {
  const go = () => jumpToMessage(it.index);
  const when = el('small', { class: 'media-when' }, shortDay(it.meta));
  if (it.kind === 'photo') {
    const photos = all.filter((x) => x.kind === 'photo');
    return el('button', { type: 'button', class: 'media-photo', title: it.text || it.target, onclick: () => openLightbox(photos.map((p) => ({ src: rawUrl(p.target), path: p.target, caption: p.text, index: p.index, meta: p.meta })), photos.indexOf(it)) },
      el('img', { src: rawUrl(it.target), alt: it.text || 'Фото', loading: 'lazy' }));
  }
  if (it.kind === 'link') {
    return tgRow({ icon: 'link', title: hostOf(it.target), sub: it.target, cls: 'media-row', right: el('span', { class: 'media-right' }, when, iconButton('chat', 'К сообщению', go)),
      onclick: () => window.open(it.target, '_blank', 'noopener') });
  }
  if (it.kind === 'voice') {
    return el('div', { class: 'tg-row media-row' }, el('span', { class: 'tg-row-icon' }, icon('wave')),
      el('span', { class: 'tg-row-text' }, el('span', { class: 'tg-row-title' }, titleOf(it.target)), el('audio', { controls: true, preload: 'none', src: rawUrl(it.target) })),
      el('span', { class: 'media-right' }, when, iconButton('chat', 'К сообщению', go)));
  }
  const path = it.kind === 'note' && !/\.\w+$/.test(it.target) ? it.target + '.md' : it.target;
  const open = () => { $('chat-info')?.close(); return /\.(md|txt|canvas|pdf)$/i.test(path) ? openFile(path) : window.open(rawUrl(path), '_blank'); };
  return tgRow({ icon: it.kind === 'note' ? 'text' : 'file', title: titleOf(path), sub: it.text || path, cls: 'media-row', onclick: open,
    right: el('span', { class: 'media-right' }, when, iconButton('chat', 'К сообщению', go)) });
}

/** Вкладки общих медиа в контейнере (профиль чата). */
async function sharedMedia(box) {
  const tabs = el('div', { class: 'tg-tabs', id: 'chat-media-tabs' }, MEDIA_TABS.map(([id, label]) =>
    el('button', { type: 'button', class: 'tg-tab' + (id === media.tab ? ' on' : ''), id: 'chat-media-tab-' + id, onclick: () => { media.tab = id; sharedMedia(box); } }, label)));
  const body = el('div', { class: 'tg-media-body' }, el('p', { class: 'tg-hint' }, 'Загрузка…'));
  box.replaceChildren(tabs, body);
  const res = await api('/api/rooms/find?' + query({ path: chat.path, kind: media.tab }));
  const items = res.items;
  body.replaceChildren(items.length ? el('div', { class: media.tab === 'photo' ? 'media-grid' : 'media-list', id: 'chat-media-results' }, items.map((it) => mediaItem(it, items)))
    : el('p', { class: 'tg-hint media-empty' }, { photo: 'Фото пока нет', file: 'Файлов пока нет', link: 'Ссылок пока нет', voice: 'Голосовых пока нет', note: 'Заметок пока нет' }[media.tab]));
}
