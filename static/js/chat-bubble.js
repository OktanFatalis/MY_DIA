// Раскладка пузыря, как в Telegram: фото без рамок во всю ширину (подряд — альбомом), время справа на последней строке.

/** Делит абзацы на текст и альбомы фото: картинки подряд (через перевод строки) — одна сетка. */
function bubbleLayout(body) {
  hoistBlocks(body);
  voiceLayout(body);
  for (const p of [...body.querySelectorAll(':scope > p')]) {
    if (!p.querySelector('img')) continue;
    const parts = [];
    let text = [], album = [];
    const flushText = () => {
      while (text.length && (text[0].nodeName === 'BR' || (text[0].nodeType === 3 && !text[0].textContent.trim()))) text.shift();
      while (text.length && (text.at(-1).nodeName === 'BR' || (text.at(-1).nodeType === 3 && !text.at(-1).textContent.trim()))) text.pop();
      if (text.length) parts.push(el('p', {}, text));
      text = [];
    };
    const flushAlbum = () => { if (album.length) parts.push(el('div', { class: 'album n' + Math.min(album.length, 4) + (album.length > 4 ? ' many' : '') }, album)); album = []; };
    for (const node of [...p.childNodes]) {
      if (node.nodeName === 'IMG') { flushText(); album.push(node); }
      else if (node.nodeName === 'BR' || (node.nodeType === 3 && !node.textContent.trim())) { if (!album.length) text.push(node); }
      else { flushAlbum(); text.push(node); }
    }
    flushText();
    flushAlbum();
    p.replaceWith(...parts);
  }
  const first = body.firstElementChild, last = body.lastElementChild;
  if (first?.classList.contains('album')) first.classList.add('top');
  if (last?.classList.contains('album')) last.classList.add('bottom');
  // Вертикальное одиночное фото — пузырь уже, как в Telegram.
  const single = body.querySelector('.album.n1 img');
  single?.addEventListener('load', () => single.closest('.message')?.classList.toggle('portrait', single.naturalHeight > single.naturalWidth * 1.15), { once: true });
}

/** Время в пузыре: справа на последней строке текста (место под него держит невидимая вставка) или плашкой на фото. */
function placeTime(bubble, body, meta) {
  if (!meta) return;
  const when = shortTime(meta).slice(11) || shortTime(meta);
  const last = body.lastElementChild;
  const onMedia = !last || last.matches('.album, .player, .voice-text, .video-card, .file-chip, .file-card, .board-card, .pdf-card, .geo-card, table, pre');
  const overPhoto = onMedia && !!last?.matches('.album');
  bubble.classList.toggle('time-on-media', overPhoto);
  if (last && !onMedia) {
    const target = last.matches('ul, ol') ? last.lastElementChild || last : last;
    target.append(el('span', { class: 'time-spacer' }));
  }
  bubble.append(el('span', { class: 'message-time' + (onMedia && !overPhoto ? ' below' : '') }, when));
}

/** Несжатое фото: карточка файла с эскизом, имя и размер; нажатие — на весь экран. */
function originalCard(entry) {
  const name = nameOf(entry.path), size = entry.size ? fmtSize(entry.size) : '';
  return el('a', { class: 'file-card original', href: rawUrl(entry.path), download: name, 'data-path': entry.path },
    el('span', { class: 'file-icon' }, el('img', { src: rawUrl(entry.path), alt: '', loading: 'lazy' })),
    el('span', { class: 'file-text' }, el('strong', {}, name), el('small', {}, [size, (name.split('.').pop() || '').toUpperCase()].filter(Boolean).join(' · '))));
}

/** Плеер или видео, одиноко стоящие в абзаце, становятся самостоятельными блоками пузыря. */
function hoistBlocks(body) {
  for (const p of [...body.querySelectorAll(':scope > p')]) {
    const blocks = [...p.children].filter((c) => c.matches('.player, .video-card'));
    if (blocks.length !== 1) continue;
    const rest = [...p.childNodes].filter((n) => n !== blocks[0] && !(n.nodeName === 'BR' || (n.nodeType === 3 && !n.textContent.trim())));
    if (!rest.length) p.replaceWith(blocks[0]);
  }
}

/** Голосовое, как в Telegram: плеер в одну строку, расшифровка раскрывается кнопкой справа. */
function voiceLayout(body) {
  const player = body.querySelector(':scope > .player, :scope > p > .player');
  if (!player || !player.querySelector('.player-row')) return;
  const host = player.parentElement;
  // Старая подпись «🎙 Голосовая запись» занимала место зря.
  if (host !== body) for (const n of [...host.childNodes]) if (n !== player && (n.nodeName === 'BR' || (n.nodeType === 3 && /^\s*(🎙\s*Голосовая запись)?\s*$/.test(n.textContent)))) n.remove();
  if (host !== body && host.childNodes.length === 1) host.replaceWith(player);
  player.classList.add('voice');
  const box = el('div', { class: 'voice-text' });
  for (let n = player.nextElementSibling; n && n.matches('p, ul, ol, blockquote') && !n.querySelector('.player, img, .video-card');) { const next = n.nextElementSibling; box.append(n); n = next; }
  player.after(box);
  const toggle = el('button', { type: 'button', class: 'voice-toggle', title: 'Расшифровка', 'aria-label': 'Расшифровка' }, icon('down'));
  toggle.addEventListener('click', safe(async () => {
    if (!box.childNodes.length && player.dataset.audio) {
      // Текста нет: распознаём запись прямо здесь.
      toggle.disabled = true;
      toast('Распознаю…');
      try {
        const heard = await recognizeFile(player.dataset.audio);
        if (!heard.text) return toast('Речь не распознана', true);
        await api('/api/transcript', { json: { note: '', audio: player.dataset.audio, text: heard.text, words: heard.words } });
        box.append(el('p', {}, heard.text));
      } finally { toggle.disabled = false; }
    }
    body.classList.toggle('voice-open');
  }));
  player.querySelector('.player-row').append(toggle);
}
