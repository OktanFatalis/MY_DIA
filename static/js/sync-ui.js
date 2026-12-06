// Сопряжение нод: показать или отсканировать QR, ссылка и синхронизация.
function reportText(r) {
  return 'Отправлено ' + r.pushed + ' · получено ' + r.pulled + ' · удалено ' + r.deleted
    + (r.conflicts.length ? ' · конфликты: ' + r.conflicts.join(', ') : '') + (r.errors.length ? ' · ошибки: ' + r.errors.slice(0, 3).join('; ') : '');
}

async function connectPeer(link) {
  const out = $('sync-report');
  if (out) out.textContent = 'Подключаюсь…';
  try {
    const res = await api('/api/pair', { json: { action: 'connect', link } });
    await showSettings();
    $('sync-report').textContent = reportText(res.report);
  } catch (e) {
    if (out) out.textContent = e.message;
    throw e;
  }
}

async function runSync(force = false, mobile = false) {
  const out = $('sync-report');
  out.textContent = 'Синхронизирую…';
  try {
    out.textContent = reportText(await api('/api/sync', { json: { force, mobile } }));
  } catch (e) {
    out.textContent = e.message;
    if (e.status === 409 && e.message.includes('удалить') && await askConfirm({ title: 'Продолжить синхронизацию?', text: e.message, ok: 'Продолжить' })) await runSync(true, mobile);
    else if (e.status === 409 && e.message.includes('мобильная') && await askConfirm({ title: 'Мобильная сеть', text: 'Разрешён только Wi-Fi. Всё равно синхронизировать сейчас, один раз?', ok: 'Синхронизировать', icon: 'wifi' })) await runSync(force, true);
  }
}

/** Кадр или картинка → яркости → нода ищет QR. */
async function decodeFrame(source, width, height) {
  const scale = Math.min(1, 900 / Math.max(width, height));
  const canvas = el('canvas', { width: Math.round(width * scale), height: Math.round(height * scale) });
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const gray = new Uint8Array(canvas.width * canvas.height);
  for (let i = 0; i < gray.length; i++) gray[i] = (rgba[i * 4] * 3 + rgba[i * 4 + 1] * 6 + rgba[i * 4 + 2]) / 10;
  return (await api('/api/pair/scan?' + query({ w: canvas.width, h: canvas.height }), { method: 'POST', body: gray })).link;
}

async function scanQr() {
  // Само <video> не показываем: Android рисует поверх него свой плеер. Кадры выводим на холст.
  const video = el('video', { autoplay: true, muted: true, playsInline: true, class: 'scan-source' });
  const view = el('canvas', { id: 'scan-view', width: 480, height: 480 });
  const frame = el('div', { class: 'scan-box' }, view, el('div', { class: 'scan-frame' }), video);
  const paint = () => {
    if (!open) return;
    const side = Math.min(video.videoWidth, video.videoHeight);
    if (side) view.getContext('2d').drawImage(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, 0, 0, 480, 480);
    requestAnimationFrame(paint);
  };
  const note = el('p', { class: 'hint' }, 'Наведите камеру на QR');
  const picture = el('input', { type: 'file', accept: 'image/*', hidden: true });
  let stream = null, open = true;
  const dialog = el('dialog', { id: 'scanner' }, frame, note, el('div', { class: 'row' },
    textButton('file', 'Из картинки', () => picture.click()), el('span', { class: 'spacer' }), textButton('close', 'Закрыть', () => dialog.close())), picture);
  dialog.addEventListener('close', () => { open = false; stream?.getTracks().forEach((t) => t.stop()); dialog.remove(); });
  const found = async (link) => { dialog.close(); await connectPeer(link); };
  picture.addEventListener('change', safe(async () => {
    const image = await createImageBitmap(picture.files[0]);
    const link = await decodeFrame(image, image.width, image.height);
    if (!link) throw new Error('QR на картинке не найден');
    await found(link);
  }));
  document.body.append(dialog);
  dialog.showModal();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  } catch (e) {
    note.textContent = 'Камера недоступна: ' + e.message;
    frame.hidden = true;
    return;
  }
  if (!open) return stream.getTracks().forEach((t) => t.stop());
  video.srcObject = stream;
  await video.play().catch(() => {});
  paint();
  while (open) {
    await new Promise((r) => setTimeout(r, 350));
    if (!open || !video.videoWidth) continue;
    const link = await decodeFrame(video, video.videoWidth, video.videoHeight);
    if (link && open) return found(link);
  }
}

async function syncCard() {
  const s = await api('/api/pair');
  const paste = el('input', { class: 'input grow', id: 'pair-link', placeholder: 'Вставить ссылку mydia://…', autocomplete: 'off' });
  const shared = !s.sharing ? null : el('div', { id: 'pair-share' },
    s.link ? [el('img', { class: 'qr', id: 'pair-qr', alt: 'QR для подключения', src: '/api/pair/qr?t=' + Date.now() }),
      el('div', { class: 'link-text', id: 'pair-text' }, s.link),
      el('div', { class: 'row' }, textButton('copy', 'Копировать ссылку', async () => { await navigator.clipboard.writeText(s.link); toast('Скопировано'); }, { id: 'pair-copy' }),
        textButton('close', 'Выключить доступ', async () => { await api('/api/pair', { json: { action: 'stop' } }); await showSettings(); }, { id: 'pair-stop', class: 'btn danger' }))]
      : el('div', { class: 'warn' }, 'Нет подключения к сети'),
    el('div', { class: 'hint' }, 'Только домашняя сеть или VPN: канал без шифрования.'));
  return section('sync-card', 'sync', 'Синхронизация',
    el('div', { class: 'row' },
      textButton('qr', 'Показать QR', async () => { await api('/api/pair', { json: { action: 'share' } }); await showSettings(); }, { id: 'pair-show', class: 'btn-primary' }),
      textButton('scan', 'Сканировать QR', scanQr, { id: 'pair-scan' })),
    el('div', { class: 'row' }, paste, textButton('link', 'Подключить', () => connectPeer(paste.value), { id: 'pair-connect' })),
    shared,
    s.peer ? el('div', { class: 'row' }, el('span', { class: 'grow' }, 'Подключено: ' + s.peer), textButton('sync', 'Синхронизировать', () => runSync(), { id: 'sync-button', class: 'btn-primary' }),
      iconButton('trash', 'Отключить', async () => { await api('/api/pair', { json: { action: 'forget' } }); await showSettings(); })) : null,
    el('p', { class: 'hint', id: 'sync-report' }));
}
