// Вход и подключение по QR (сам сканер камеры — scanQr в sync-ui.js).

/** Отсканированное (или пришедшее ссылкой): подключиться к пространству. */
async function handleQr(link) {
  link = link.trim();
  const res = await api('/api/qr', { json: { link } });
  localStorage.setItem('mydia-swarm', 'set');
  localStorage.setItem('mydia-space-seen', '1');
  toast('Подключено: ' + res.joined + '. Пароль на этом устройстве больше не спрашивается');
  setTimeout(() => location.reload(), 1200);
}

const scanButton = (label, id, cls = 'btn') => textButton('scan', label, () => scanQr(), { id, class: cls });

/** «Настройки → Пространство»: показать QR для другого устройства, отсканировать, вернуть запрос пароля. */
function qrControls(info) {
  const share = el('div', { id: 'space-share', hidden: true }, el('img', { class: 'qr', id: 'space-qr', alt: 'QR пространства' }),
    el('p', { class: 'warn' }, 'Этот QR даёт полный доступ к пространству: показывайте его только своим устройствам.'));
  const show = textButton('qr', 'Показать QR для другого устройства', () => {
    share.hidden = !share.hidden;
    if (!share.hidden) $('space-qr').src = '/api/pair/qr?t=' + Date.now();
  }, { id: 'space-qr-show' });
  return [el('div', { class: 'row' }, scanButton('Сканировать QR', 'space-scan', 'btn-primary'), show), share,
    info.trusted ? el('div', { class: 'row' }, el('span', { class: 'grow hint' }, 'Это устройство открывается без пароля.'),
      textButton('lock', 'Спрашивать пароль', async () => { await spacesApi({ action: 'ask-password' }); await showSettings(); }, { id: 'space-ask-password' })) : null];
}
