// Камера на весь экран и «полёт» снимка: из видоискателя в поле ввода, оттуда — в сообщение.
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Копия картинки плавно перелетает из одного прямоугольника в другой. */
async function flyImage(url, from, to, radius = 12) {
  if (calm() || !from?.width || !to?.width) return;
  const ghost = el('img', { src: url, class: 'fly-image', alt: '' });
  const frame = (r, round) => ({ left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', borderRadius: round + 'px' });
  Object.assign(ghost.style, frame(from, 18));
  // Внутри открытого диалога копия должна лежать в нём же, иначе окажется под ним.
  (document.querySelector('dialog[open]') || document.body).append(ghost);
  await ghost.animate([frame(from, 18), { ...frame(to, radius), boxShadow: '0 6px 20px #0004' }], { duration: 520, easing: 'cubic-bezier(.22, .9, .24, 1)', fill: 'forwards' }).finished.catch(() => {});
  ghost.remove();
}

/** Место, где картинка вписана в рамку целиком (без полей по краям). */
function fitted(node, width, height) {
  const r = node.getBoundingClientRect(), k = Math.min(r.width / width, r.height / height);
  return new DOMRect(r.left + (r.width - width * k) / 2, r.top + (r.height - height * k) / 2, width * k, height * k);
}

async function landOnThumb(url, from) {
  const thumb = $('attach-strip').querySelector('.attach-thumb:last-child img');
  if (!thumb) return;
  const to = thumb.getBoundingClientRect();
  thumb.style.visibility = 'hidden';
  await flyImage(url, from, to);
  thumb.style.visibility = '';
}

/** Картинки только что отправленного сообщения прилетают из поля ввода. */
function flyToMessage(sent, message) {
  const targets = [...message.querySelectorAll('img')];
  sent.forEach(async ({ url, from }, i) => {
    const img = targets[i];
    if (!img) return;
    img.style.visibility = 'hidden';
    await img.decode().catch(() => {});
    scrollDown();
    await flyImage(url, from, img.getBoundingClientRect(), 8);
    img.style.visibility = '';
  });
}

/** onShot(холст со снимком); по умолчанию снимок идёт во вложения чата. */
async function openCamera(onShot) {
  if (!navigator.mediaDevices) throw new Error('Камера доступна только по https или на localhost');
  // Само <video> не показываем (Android рисует поверх него свой плеер) — кадры выводим на холст.
  const video = el('video', { autoplay: true, muted: true, playsInline: true, class: 'scan-source' });
  const view = el('canvas', { id: 'camera-view' });
  const flash = el('div', { id: 'camera-flash' });
  let stream = null, open = true, frozen = false, facing = 'environment';
  const stopStream = () => stream?.getTracks().forEach((t) => t.stop());
  const start = async () => {
    stopStream();
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1920 } } });
    if (!open) return stopStream();
    video.srcObject = stream;
    await video.play().catch(() => {});
  };
  const paint = () => {
    if (!open) return;
    if (video.videoWidth && !frozen) {
      if (view.width !== video.videoWidth) { view.width = video.videoWidth; view.height = video.videoHeight; }
      view.getContext('2d').drawImage(video, 0, 0);
    }
    requestAnimationFrame(paint);
  };
  const shoot = safe(async () => {
    if (!video.videoWidth || frozen) return;
    frozen = true;
    navigator.vibrate?.(20);
    flash.animate([{ opacity: 0.95 }, { opacity: 0 }], { duration: 380, easing: 'ease-out' });
    const url = view.toDataURL('image/jpeg', 0.85);
    const from = fitted(view, view.width, view.height);
    try {
      // Короткая пауза на стоп-кадре, чтобы было видно, что снято.
      await new Promise((r) => setTimeout(r, calm() ? 0 : 260));
      if (onShot) { await onShot(view); dialog.close(); return; }
      await addImage(view);
      dialog.close();
      await landOnThumb(url, from);
    } catch (e) { frozen = false; throw e; }
  });
  const dialog = el('dialog', { id: 'camera' }, view, video, flash, el('div', { class: 'camera-actions' },
    iconButton('close', 'Закрыть', () => dialog.close(), { id: 'camera-close' }),
    el('button', { type: 'button', id: 'camera-shot', title: 'Снять', 'aria-label': 'Снять', onclick: shoot }),
    iconButton('sync', 'Другая камера', () => { facing = facing === 'user' ? 'environment' : 'user'; return start(); }, { id: 'camera-flip' })));
  dialog.addEventListener('close', () => { open = false; stopStream(); dialog.remove(); });
  document.body.append(dialog);
  dialog.showModal();
  try { await start(); paint(); } catch (e) { dialog.close(); throw new Error('Камера недоступна: ' + e.message); }
}
