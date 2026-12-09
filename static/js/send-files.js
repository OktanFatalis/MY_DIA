// Отправка, как в Telegram: фото сжимаются (можно отправить оригиналом), «Файл» — всегда оригинал, аудиофайл — с расшифровкой.
const AUDIO_EXT = /\.(mp3|m4a|ogg|oga|opus|wav|flac|webm|aac)$/i;

function hiddenPicker(id, accept, onFiles) {
  const old = $(id);
  if (old) return old;
  const input = el('input', { type: 'file', id, accept, multiple: true, hidden: true });
  input.addEventListener('change', safe(async () => { const list = [...input.files]; input.value = ''; if (list.length) await onFiles(list); }));
  $('composer').append(input);
  return input;
}

/** Окно отправки фото: миниатюры, подпись и «Сжать изображения». */
async function sendPhotos(list) {
  const photos = list.filter((f) => f.type.startsWith('image/') || f.type.startsWith('video/'));
  if (!photos.length) return toast('Это не фото и не видео', true);
  const maxMb = (state.status?.chat_max_file_mb || 200) * 1e6;
  if (photos.some((f) => f.size > maxMb)) return toast('Файл больше ' + maxMb / 1e6 + ' МБ', true);
  const limit = isRoom(chat.path) ? (state.status?.chat_max_files || 10) : (state.status?.max_images || 4);
  if (photos.length > limit) toast('За раз — не больше ' + limit + ', остальные отправьте следующим сообщением', true);
  const chosen = photos.slice(0, limit);
  const urls = chosen.map((f) => URL.createObjectURL(f));
  const caption = el('textarea', { class: 'tg-textarea', id: 'send-caption', rows: 2, placeholder: 'Подпись', value: $('chat-input').value });
  const squeeze = tgCheck('send-compress', true);
  const size = chosen.reduce((s, f) => s + f.size, 0);
  const ok = await tgAlert({ id: 'send-photos', title: chosen.length === 1 ? 'Отправить фото' : 'Отправить ' + chosen.length + ' фото', ok: 'Отправить', focus: caption,
    body: [el('div', { class: 'send-grid' + (chosen.length === 1 ? ' one' : '') }, urls.map((src, i) => (chosen[i].type.startsWith('video/') ? el('video', { src: src + '#t=0.1', preload: 'metadata', muted: true }) : el('img', { src, alt: '' })))),
      el('label', { class: 'tg-row-label' }, tgRow({ icon: 'image', title: chosen.some((f) => f.type.startsWith('video/')) ? 'Сжать' : 'Сжать изображения', sub: 'Выключите, чтобы отправить в оригинале (' + (size / 1e6).toFixed(1) + ' МБ)' + (chosen.some((f) => f.type.startsWith('video/')) ? '. Сжатие видео идёт со скоростью ролика' : ''), right: squeeze })), caption],
    submit: () => true });
  urls.forEach((u) => URL.revokeObjectURL(u));
  if (ok) await queuePhotos(chosen, squeeze.checked, caption.value);
}

/** Фото в сообщение и отправка: сжатые (формат из настроек, по умолчанию AV1) или оригиналы — файлом с эскизом. */
async function queuePhotos(list, compress, caption) {
  for (const file of list) {
    if (file.type.startsWith('video/')) { checkRoom(); attach.items.push({ blob: file, name: cleanName(file.name), url: URL.createObjectURL(file), path: null, video: true, squeeze: compress, original: !compress }); }
    else if (compress) await addImage(file);
    else attach.items.push({ blob: file, name: cleanName(file.name), url: URL.createObjectURL(file), path: null, original: true, ext: '' });
  }
  paintAttached();
  $('chat-input').value = caption;
  $('composer').requestSubmit();
}

/** Снимки из меню «+»: в ленте сразу, читаются и сжимаются при отправке. */
async function queueLazy(chosen, compress, caption) {
  for (const it of chosen) attach.items.push({ lazy: it.load, blob: { size: 0 }, name: cleanName(it.name || 'фото.jpg'), url: it.thumb, path: null, squeeze: compress, original: !compress });
  paintAttached();
  $('chat-input').value = caption;
  $('composer').requestSubmit();
}

/** «Файл» — оригинал без изменений, любой тип (в чате-папке). */
async function sendOriginals(list) {
  for (const file of list) addDocument(file);
}

/** Аудиофайл: загружается в чат, расшифровывается и становится сообщением с записью и текстом. */
async function sendAudioFiles(list) {
  for (const file of list) {
    if (!AUDIO_EXT.test(file.name) && !file.type.startsWith('audio/')) { toast(file.name + ': это не аудио', true); continue; }
    const max = (state.status?.chat_max_file_mb || 200) * 1e6;
    if (file.size > max) { toast(file.name + ': больше ' + max / 1e6 + ' МБ', true); continue; }
    toast('Загружаю «' + file.name + '»…');
    const path = await uploadFile(file, file.name, 'Аудио');
    let heard = { text: '', words: [] };
    try {
      toast('Расшифровываю «' + file.name + '»…');
      heard = await recognizeFile(path);
      await api('/api/transcript', { json: { note: '', audio: path, text: heard.text, words: heard.words } });
    } catch (e) { toast('Расшифровка не удалась: ' + e.message, true); }
    const message = '🎵 ' + file.name + '\n![[' + path + ']]' + (heard.text ? '\n\n' + heard.text : '');
    if (isRoom(chat.path) && roomKind(chat.path) === 'notes') await postText(message);
    else { const input = $('chat-input'); input.value = (input.value.trim() ? input.value.trimEnd() + '\n\n' : '') + message; grow(); }
  }
  await loadTree();
}

const pickPhotos = () => hiddenPicker('photo-input', 'image/*,video/*', sendPhotos).click();
const pickOriginals = () => hiddenPicker('original-input', '', sendOriginals).click();
const pickAudio = () => hiddenPicker('audio-input', 'audio/*,.mp3,.m4a,.ogg,.opus,.wav,.flac,.aac', sendAudioFiles).click();
