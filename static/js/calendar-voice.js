// Микрофон в календаре: надиктованная команда уходит последней выбранной модели, и она меняет расписание.
async function calCommand(text, context) {
  await loadStatus();
  fillModels();
  const picked = provider();
  if (!picked) return toast('Выберите языковую модель в чате', true);
  $('calendar-assistant')?.remove();
  const body = el('div', { id: 'calendar-assistant-body' }, el('p', { class: 'hint' }, shortName(picked) + ' выполняет…'), el('progress', { class: 'flow' }));
  const box = el('div', { id: 'calendar-assistant' },
    el('div', { class: 'assistant-head' }, icon('mic'), el('p', {}, text), iconButton('close', 'Закрыть', () => box.remove(), { id: 'calendar-assistant-close' })), body);
  document.body.append(box);
  const about = context.path ? '(Речь о событии «' + context.title + '», путь ' + context.path + ') ' : '';
  try {
    const done = await api('/api/calendar/ask', { json: { message: about + text, provider: picked.id, ...modelChoice(picked), date: context.date, time: context.time || '', end: context.end || '' } });
    body.replaceChildren(el('p', {}, done.reply), ...done.actions.map((a) => el('p', { class: 'done' }, '✓ ' + a.replace(/ \[.*\]$/, ''))),
      el('div', { class: 'row' }, textButton('mic', 'Ещё команда', () => calVoice(context), { id: 'calendar-assistant-again' })));
  } catch (e) {
    body.replaceChildren(el('div', { class: 'warn' }, e.message), el('div', { class: 'row' }, textButton('sync', 'Повторить', () => calCommand(text, context), { id: 'calendar-assistant-retry' })));
  }
  await calChanged(context.path);
}

/** Обычная панель голосового ввода (язык и модель распознавания — как в прошлый раз). */
async function calVoice(context) {
  $('calendar-assistant')?.remove();
  const result = await record({ keep: false, title: 'Что изменить в календаре?' });
  if (!result) return;
  if (!result.text) return toast(result.error || 'Речь не распознана', !!result.error);
  await calCommand(result.text, context);
}
