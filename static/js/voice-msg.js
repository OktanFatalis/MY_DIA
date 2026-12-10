// Голосовое сообщение, как в Telegram: запись остаётся звуком в ленте, расшифровка — под ним (раскрывается кнопкой).
// Можно отправить записью или только текстом. Пузырь появляется сразу, пока запись уходит на ноду.

/** Кнопка микрофона: запись, затем «голосовым» или «текстом». */
const voiceMessage = () => guarded(voiceRecording, true);

async function voiceRecording() {
  const result = await record({ keep: true, title: 'Голосовое сообщение', choose: true });
  if (!result) return;
  if (result.mode === 'text') return putDictated(result);
  setExpanded(false);
  await sendVoice(result);
}

/** Пузырь с плеером из памяти устройства: слушать можно, ещё не дожидаясь загрузки. */
function voicePending(url, text) {
  const body = el('div', { class: 'markdown' }, el('p', {}, createPlayer('', { url })), text ? el('p', {}, text) : '');
  voiceLayout(body);
  const bubble = el('div', { class: 'message user has-media pending-send voice-pending' }, body);
  placeTime(bubble, body, new Date().toISOString().slice(0, 10) + ' ' + new Date().toTimeString().slice(0, 5));
  return bubble;
}

async function sendVoice(result) {
  const room = isRoom(chat.path) ? roomDir(chat.path) + '/files' : '';
  const local = URL.createObjectURL(result.blob);
  const bubble = voicePending(local, result.text);
  $('chat-messages').querySelector('.room-empty, .greeting')?.remove();
  $('chat-messages').append(bubble);
  scrollDown();
  try {
    let saved;
    try {
      saved = await api('/api/audio?' + query({ ...result.query, ...(room ? { dir: room } : { bare: true }) }), { method: 'PUT', body: result.blob });
    } catch (e) {
      // Нода недоступна: запись не теряем.
      el('a', { href: local, download: 'zapis.' + result.query.ext }).click();
      throw e;
    }
    if (result.text || result.words?.length) await api('/api/transcript', { json: { note: '', audio: saved.audio, text: result.text, words: result.words } });
    await loadTree();
    const message = '![[' + saved.audio + ']]' + (result.text ? '\n\n' + result.text : '');
    if (result.error) toast(result.error, true);
    const aiChat = !(isRoom(chat.path) && roomKind(chat.path) === 'notes');
    if (aiChat && !chat.busy && $('model-select').value) {
      // Вопрос голосом: уходит модели так же, как набранный.
      bubble.remove();
      const typed = $('chat-input').value.trim();
      $('chat-input').value = [typed, message].filter(Boolean).join('\n\n');
      $('composer').requestSubmit();
    } else if (isRoom(chat.path)) {
      const node = await postText(message, bubble);
      trackDelivery(node, chat.path, [saved.audio]);
    } else {
      bubble.remove();
      toast('Запись сохранена в заметки: ' + nameOf(saved.audio));
    }
  } catch (e) {
    bubble.remove();
    toast(e.message, true);
  }
}
