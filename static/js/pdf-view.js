// Просмотр PDF (pdf.js, лежит в static/vendor/pdfjs): сплошная прокрутка, масштаб, выделяемый текст, миниатюры.
const PDF = { lib: null, sheet: null };
const pdfLib = () => (PDF.lib ||= import('/vendor/pdfjs/pdf.min.mjs').then((m) => { m.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs'; return m; }));

/** Адрес (строка) или байты. Шрифты и кодировки берутся с ноды: работает без интернета, в том числе корейский и китайский. */
async function pdfOpen(source) {
  const lib = await pdfLib();
  const from = typeof source === 'string' ? { url: source } : { data: source.slice() };
  return lib.getDocument({ ...from, cMapUrl: '/vendor/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/vendor/pdfjs/standard_fonts/', isEvalSupported: false }).promise;
}

const dpr = () => Math.min(window.devicePixelRatio || 1, 2.5);

/** Первая страница в canvas шириной width (CSS-пикселей). */
async function pdfPaint(doc, number, canvas, width) {
  const page = await doc.getPage(number);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: width / base.width });
  canvas.width = Math.floor(viewport.width * dpr());
  canvas.height = Math.floor(viewport.height * dpr());
  canvas.style.aspectRatio = viewport.width + ' / ' + viewport.height;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport, transform: [dpr(), 0, 0, dpr(), 0, 0] }).promise;
}

/** Маленькая картинка первой страницы (JPEG) — для превью в сейфе. */
async function pdfThumb(doc, width = 320) {
  const canvas = el('canvas');
  await pdfPaint(doc, 1, canvas, width);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.72));
}

/** Просмотрщик: панель сверху и страницы в прокручиваемой области. */
function pdfViewer(doc, { title = '', href = '', fileName = 'document.pdf', onClose } = {}) {
  const view = { zoom: 1, sizes: [], holders: [], visible: new Set(), token: 0, layer: new Map() };
  const scroller = el('div', { class: 'pdf-scroll', tabIndex: 0 });
  const pages = el('div', { class: 'pdf-pages' });
  scroller.append(pages);
  const current = el('input', { class: 'pdf-page-input', type: 'number', min: 1, max: doc.numPages, value: 1, 'aria-label': 'Страница' });
  const level = el('span', { class: 'pdf-level' }, '100%');
  const width = () => Math.max(120, (scroller.clientWidth - 24) * view.zoom);
  const height = (i) => { const s = view.sizes[i] || view.sizes[0]; return s ? width() * s.height / s.width : width() * 1.41; };

  const layout = () => {
    view.holders.forEach((holder, i) => { holder.style.width = width() + 'px'; holder.style.height = height(i) + 'px'; });
    level.textContent = Math.round(view.zoom * 100) + '%';
  };

  async function render(i) {
    if (view.layer.has(i)) return;
    const holder = view.holders[i], mark = ++view.token;
    view.layer.set(i, mark);
    const canvas = el('canvas', { class: 'pdf-canvas' }), text = el('div', { class: 'pdf-text' });
    try {
      const page = await doc.getPage(i + 1);
      const viewport = page.getViewport({ scale: width() / page.getViewport({ scale: 1 }).width });
      canvas.width = Math.floor(viewport.width * dpr());
      canvas.height = Math.floor(viewport.height * dpr());
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      text.style.setProperty('--scale-factor', viewport.scale);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport, transform: [dpr(), 0, 0, dpr(), 0, 0], background: '#fff' }).promise;
      if (view.layer.get(i) !== mark) return;
      holder.replaceChildren(canvas, text);
      const lib = await pdfLib();
      await new lib.TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport }).render();
    } catch (e) {
      if (view.layer.get(i) === mark) view.layer.delete(i);
      if (e?.name !== 'RenderingCancelledException') console.warn('PDF', e);
    }
  }

  const drop = (i) => { view.layer.delete(i); view.holders[i]?.replaceChildren(el('span', { class: 'pdf-wait' }, String(i + 1))); };
  const refresh = () => { view.layer.clear(); view.holders.forEach((_, i) => view.visible.has(i) ? render(i) : drop(i)); };

  const watcher = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const i = Number(e.target.dataset.page);
      if (e.isIntersecting) { view.visible.add(i); render(i); } else { view.visible.delete(i); if (view.layer.has(i)) drop(i); }
    }
  }, { root: scroller, rootMargin: '900px 0px' });

  for (let i = 0; i < doc.numPages; i++) {
    const holder = el('div', { class: 'pdf-holder', 'data-page': i }, el('span', { class: 'pdf-wait' }, String(i + 1)));
    view.holders.push(holder);
    pages.append(holder);
    watcher.observe(holder);
  }
  // Размеры страниц узнаём по ходу: у документов бывают страницы разной формы.
  (async () => {
    for (let i = 0; i < doc.numPages; i++) {
      const size = (await doc.getPage(i + 1)).getViewport({ scale: 1 });
      view.sizes[i] = { width: size.width, height: size.height };
      if (i === 0 || i % 12 === 0 || i === doc.numPages - 1) layout();
    }
    layout();
  })().catch(() => {});

  const setZoom = (zoom) => {
    const next = Math.max(0.4, Math.min(5, zoom));
    if (Math.abs(next - view.zoom) < 0.01) return;
    const ratio = scroller.scrollTop / Math.max(1, scroller.scrollHeight);
    view.zoom = next;
    layout();
    scroller.scrollTop = ratio * scroller.scrollHeight;
    clearTimeout(view.timer);
    view.timer = setTimeout(refresh, 120);
  };

  const go = (n) => {
    const i = Math.max(0, Math.min(doc.numPages - 1, n - 1));
    scroller.scrollTo({ top: view.holders[i].offsetTop - 8, behavior: 'smooth' });
  };
  current.addEventListener('change', () => go(Number(current.value)));
  scroller.addEventListener('scroll', () => {
    const edge = scroller.scrollTop + scroller.clientHeight * 0.35;
    const at = view.holders.findIndex((h) => h.offsetTop + h.offsetHeight > edge);
    if (at >= 0 && document.activeElement !== current) current.value = at + 1;
  }, { passive: true });
  scroller.addEventListener('wheel', (e) => { if (e.ctrlKey) { e.preventDefault(); setZoom(view.zoom * Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) / 300)); } }, { passive: false });
  scroller.addEventListener('keydown', (e) => {
    if (e.key === '+' || e.key === '=') setZoom(view.zoom * 1.2); else if (e.key === '-') setZoom(view.zoom / 1.2); else if (e.key === '0') setZoom(1); else return;
    e.preventDefault();
  });
  // Щипок двумя пальцами: пока тянут — страницы масштабируются картинкой, настоящий масштаб ставится по отпускании.
  let pinch = null;
  const span = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  scroller.addEventListener('touchstart', (e) => { if (e.touches.length === 2) pinch = { start: span(e.touches), ratio: 1 }; }, { passive: true });
  scroller.addEventListener('touchmove', (e) => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    pinch.ratio = Math.max(0.4 / view.zoom, Math.min(5 / view.zoom, span(e.touches) / pinch.start));
    pages.style.transform = 'scale(' + pinch.ratio + ')';
    pages.style.transformOrigin = '50% 0';
  }, { passive: false });
  scroller.addEventListener('touchend', () => {
    if (!pinch) return;
    const ratio = pinch.ratio;
    pinch = null;
    pages.style.transform = '';
    setZoom(view.zoom * ratio);
  });
  new ResizeObserver(() => { layout(); clearTimeout(view.timer); view.timer = setTimeout(refresh, 150); }).observe(scroller);

  const button = (name, label, run, id) => iconButton(name, label, run, { id });
  const bar = el('div', { class: 'pdf-bar' },
    title ? el('strong', { class: 'pdf-title', title }, title) : null, el('span', { class: 'spacer' }),
    el('span', { class: 'pdf-pager' }, current, el('span', {}, '/ ' + doc.numPages)),
    button('zoomOut', 'Уменьшить', () => setZoom(view.zoom / 1.2), 'pdf-zoom-out'), level,
    button('plus', 'Увеличить', () => setZoom(view.zoom * 1.2), 'pdf-zoom-in'),
    button('expand', 'По ширине', () => setZoom(1), 'pdf-fit'),
    href ? el('a', { class: 'icon-button', id: 'pdf-download', href, download: fileName, title: 'Скачать' }, icon('download')) : null,
    onClose ? button('close', 'Закрыть', onClose, 'pdf-close') : null);
  const node = el('div', { class: 'pdf-viewer' }, bar, scroller);
  node.destroy = () => { watcher.disconnect(); doc.destroy(); };
  requestAnimationFrame(layout);
  return node;
}

/** Окно просмотра поверх раздела: из дерева, с холста, из заметки. */
async function openPdfSheet(path) {
  closePdfSheet();
  const sheet = el('div', { id: 'pdf-sheet' }, el('div', { class: 'pdf-loading' }, 'Открываю ' + nameOf(path) + '…'));
  PDF.sheet = sheet;
  $('main').append(sheet);
  try {
    const doc = await pdfOpen(rawUrl(path));
    if (PDF.sheet !== sheet) return doc.destroy();
    const viewer = pdfViewer(doc, { title: titleOf(path) || nameOf(path), href: rawUrl(path), fileName: nameOf(path), onClose: closePdfSheet });
    sheet.replaceChildren(viewer);
    sheet.viewer = viewer;
    viewer.querySelector('.pdf-scroll').focus({ preventScroll: true });
  } catch (e) {
    if (PDF.sheet !== sheet) return;
    sheet.replaceChildren(el('div', { class: 'pdf-loading' }, 'Не удалось открыть PDF: ' + e.message, el('div', { class: 'row' },
      el('a', { class: 'btn', href: rawUrl(path), download: nameOf(path) }, 'Скачать'), textButton('close', 'Закрыть', closePdfSheet, { id: 'pdf-close' }))));
  }
}

function closePdfSheet() {
  PDF.sheet?.viewer?.destroy();
  PDF.sheet?.remove();
  PDF.sheet = null;
}

/** Карточка с первой страницей: на холсте и внутри заметки. */
function pdfCard(path, { button = false } = {}) {
  const thumb = el('canvas', { class: 'pdf-thumb' });
  const meta = el('span', { class: 'pdf-meta' }, 'PDF');
  const open = () => safe(openPdfSheet)(path);
  const action = button ? el('button', { type: 'button', class: 'pdf-open btn-primary', onclick: open, onpointerdown: (e) => e.stopPropagation() }, icon('expand'), 'Открыть') : null;
  const card = el('div', { class: 'pdf-card' + (button ? '' : ' clickable'), tabIndex: button ? -1 : 0, title: button ? '' : 'Открыть' },
    el('div', { class: 'pdf-thumb-box' }, thumb), el('div', { class: 'pdf-caption' }, icon('file'), el('strong', {}, nameOf(path)), meta, action));
  if (!button) {
    card.addEventListener('click', open);
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
  }
  const watcher = new IntersectionObserver(async ([e]) => {
    if (!e.isIntersecting) return;
    watcher.disconnect();
    try {
      const doc = await pdfOpen(rawUrl(path));
      await pdfPaint(doc, 1, thumb, 420);
      meta.textContent = 'PDF · ' + doc.numPages + ' стр.';
      doc.destroy();
    } catch { meta.textContent = 'PDF'; }
  });
  watcher.observe(card);
  return card;
}
