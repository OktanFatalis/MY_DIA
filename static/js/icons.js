// Значки (контурные, 24×24).
const ICONS = {
  pin: 'M12 21s-6.500-5.700-6.500-11a6.500 6.500 0 0 1 13 0c0 5.300-6.500 11-6.500 11zM12 7.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5z',
  locate: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v3M12 19v3M2 12h3M19 12h3', minus: 'M5 12h14',
  route: 'M6 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 18h7a3.500 3.500 0 0 0 0-7H9a3.500 3.500 0 0 1 0-7h7',
  terminal: 'M3 5h18v14H3zM7 9l3 3-3 3M13 15h4',
  chat: 'M4 5h16v11H10l-5 4v-4H4z', file: 'M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 16h5',
  folder: 'M3 6h6l2 2h10v11H3z', calendar: 'M4 6h16v15H4zM4 10h16M8 3v4M16 3v4',
  today: 'M4 6h16v15H4zM4 10h16M8 3v4M16 3v4M9 15l2 2 4-4', board: 'M3 4h18v14H3zM8 22l4-4 4 4M7 8h5v4H7zM15 11h3v3h-3z',
  graph: 'M6 7a2 2 0 1 0 0-.1M18 6a2 2 0 1 0 0-.1M12 18a2 2 0 1 0 0-.1M8 7h8M7 9l4 7M17 8l-4 8',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3', unlock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8-1',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4', search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l4 4',
  plus: 'M12 5v14M5 12h14', send: 'M12 19V5M6 11l6-6 6 6', mic: 'M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0zM6 11a6 6 0 0 0 12 0M12 17v4',
  wave: 'M4 10v4M8 7v10M12 4v16M16 8v8M20 10v4', stop: 'M7 7h10v10H7z', close: 'M6 6l12 12M18 6L6 18',
  expand: 'M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5', shrink: 'M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5',
  database: 'M5 6c0-4 14-4 14 0s-14 4-14 0v12c0 4 14 4 14 0V6M5 12c0 4 14 4 14 0', menu: 'M4 6h16M4 12h16M4 18h16',
  edit: 'M4 20l4-1L19 8l-3-3L5 16zM14 7l3 3', eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 14h8l1-14M10 11v6M14 11v6', move: 'M5 12h14M13 6l6 6-6 6',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1', cut: 'M6 4a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM6 15a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM8.2 7.8L20 18M8.2 16.2L20 6',
  paste: 'M9 4h6v3H9zM9 5H6v16h12V5h-3', selectAll: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M8 10h8M8 14h8', save: 'M6 3h12v18l-6-4-6 4z', upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
  download: 'M12 4v12M7 11l5 5 5-5M4 20h16', folderPlus: 'M3 6h6l2 2h10v11H3zM12 11v5M9.5 13.5h5',
  share: 'M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.6 13.5l6.8 4M15.4 6.5l-6.8 4', forward: 'M14 5l7 7-7 7M21 12H9a6 6 0 0 0-6 6v1',
  left: 'M15 5l-7 7 7 7', right: 'M9 5l7 7-7 7', up: 'M6 15l6-6 6 6', down: 'M6 9l6 6 6-6', pointer: 'M6 3l12 10h-7l-2 7z', note: 'M4 4h16v11l-5 5H4zM15 20v-5h5',
  text: 'M5 6V4h14v2M12 4v16M9 20h6', square: 'M4 5h16v14H4z', pen: 'M3 21c3-1 4-5 7-6s3 3 6 1 2-6 5-8',
  link: 'M9 15l6-6M11 6l2-2a4 4 0 0 1 6 6l-2 2M13 18l-2 2a4 4 0 0 1-6-6l2-2', fit: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M9 9h6v6H9z',
  palette: 'M12 3a9 9 0 1 0 0 18c2 0 1-3 2-4s7 1 7-5a9 9 0 0 0-9-9zM8 9h.1M12 7h.1M16 9h.1M7 13h.1',
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM14 20h.1M20 14h.1', scan: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M4 12h16',
  sync: 'M20 7a8 8 0 0 0-14 1M4 4v5h5M4 17a8 8 0 0 0 14-1M20 20v-5h-5', play: 'M8 5l11 7-11 7z', pause: 'M8 5v14M16 5v14',
  cloud: 'M7 18a4 4 0 0 1 0-8 6 6 0 0 1 11 1 3.5 3.5 0 0 1-1 7z', cpu: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
  theme: 'M12 3a9 9 0 1 0 9 9 7 7 0 0 1-9-9z', key: 'M8 11a4 4 0 1 0 0 .1M11 13l9 7M16 17l2-2', check: 'M5 12l5 5L20 7',
  list: 'M9 6h11M9 12h11M9 18h11M4 6h.1M4 12h.1M4 18h.1', heading: 'M6 4v16M18 4v16M6 12h12', bold: 'M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z',
  task: 'M4 4h16v16H4zM8 12l3 3 5-6',
  spark: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2zM19 15l1 3 2 1-2 1-1 2', enrich: 'M5 6c0-4 12-4 12 0v5M5 6c0 4 12 4 12 0M5 6v12c0 2 3 3 6 3M5 12c0 2 3 3 7 3M18 15v6M15 18h6',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.500 9h.1',
  camera: 'M4 8h3l2-3h6l2 3h3v11H4zM12 10a3.500 3.500 0 1 0 0 7 3.500 3.500 0 0 0 0-7z',
  phone: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2',
  server: 'M4 4h16v7H4zM4 13h16v7H4zM8 7.500h.1M8 16.500h.1M12 7.500h4M12 16.500h4',
  laptop: 'M5 5h14v11H5zM2 19h20', power: 'M12 3v9M7 6.500a8 8 0 1 0 10 0',
  kanban: 'M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v13h-4z', down: 'M6 9l6 6 6-6',
  zoomOut: 'M5 12h14',
  gear: 'M10.3 3h3.4l.5 2.3 2 1.2 2.3-.7 1.7 2.9-1.8 1.6v2.4l1.8 1.6-1.7 2.9-2.3-.7-2 1.2-.5 2.3h-3.4l-.5-2.3-2-1.2-2.3.7-1.7-2.9 1.8-1.6v-2.4L3.8 8.700l1.7-2.9 2.3.7 2-1.2zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  paperclip: 'M20 11l-8.500 8.500a5 5 0 0 1-7-7L13 4a3.300 3.300 0 0 1 4.700 4.700l-8.500 8.500a1.700 1.700 0 0 1-2.400-2.400L14.500 7',
  sort: 'M7 5v14M4 16l3 3 3-3M14 6h6M14 11h5M14 16h3', box: 'M3 5h18v4H3zM5 9v10h14V9M10 13h4',
  translate: 'M4 6h9M8.500 4v2M11 6c-1 4-4 7-7 8M6 9c1 2.500 3 4.500 6 5.500M12 20l4-10 4 10M13.500 16.500h5',
  wifi: 'M3 9a13 13 0 0 1 18 0M6 12.500a8.500 8.500 0 0 1 12 0M9 16a4.200 4.200 0 0 1 6 0M12 19.500h.01',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  rotate: 'M20 12a8 8 0 1 1-2.300-5.600M20 3v4h-4', warning: 'M12 4l9 16H3zM12 10v4M12 17h.1',
  bulb: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 11c.6.5.9 1.2.9 2h5.2c0-.8.3-1.500.9-2A6 6 0 0 0 12 3z', brain: 'M12 4v16M12 4a4 4 0 0 0-6 4 4 4 0 0 0 0 8 4 4 0 0 0 6 4 4 4 0 0 0 6-4 4 4 0 0 0 0-8 4 4 0 0 0-6-4', quote: 'M5 5v14M10 8h9M10 12h9M10 16h6', code: 'M9 7l-5 5 5 5M15 7l5 5-5 5',
};

// Значки разделов: [подложка, линии]. Подложка заливается мягким цветом у открытого раздела.
Object.assign(ICONS, {
  navChat: ['M12 3.5c-4.9 0-8.8 3.5-8.8 8 0 1.8.7 3.5 1.8 4.8L4 20.5l4.6-1.5c1 .4 2.2.5 3.4.5 4.9 0 8.8-3.5 8.8-8s-3.9-8-8.8-8z', 'M8.3 11.5h.01M12 11.5h.01M15.7 11.5h.01'],
  navNotes: ['M8 3h6.2L19 7.8V18a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3z', 'M14 3.3V6a2 2 0 0 0 2 2h2.7M9 12.5h6M9 16.3h3.5'],
  navCalendar: ['M7.5 5h9A4.5 4.5 0 0 1 21 9.500v7a4.500 4.500 0 0 1-4.500 4.500h-9A4.500 4.500 0 0 1 3 16.500v-7A4.500 4.500 0 0 1 7.500 5z', 'M8 3v4M16 3v4M3.2 10.300h17.600M15.500 15.800h.01'],
  navSettings: ['M10.4 3.2a3.2 3.2 0 0 1 3.2 0l5 2.9a3.2 3.2 0 0 1 1.6 2.8v6.2a3.2 3.2 0 0 1-1.6 2.8l-5 2.9a3.2 3.2 0 0 1-3.2 0l-5-2.900a3.200 3.200 0 0 1-1.600-2.800V8.900a3.200 3.200 0 0 1 1.600-2.800z', 'M12 8.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4z'],
});

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const shape = ICONS[name] || ICONS.file;
  [shape].flat().forEach((d, i, all) => {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    if (all.length > 1) path.setAttribute('class', i ? 'line' : 'soft');
    svg.append(path);
  });
  return svg;
}

/** Расставляет значки в разметке: <button data-icon="plus">. */
function paintIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((n) => {
    n.querySelector(':scope > .icon')?.remove();
    n.prepend(icon(n.dataset.icon));
  });
}

function setIcon(node, name) {
  node.dataset.icon = name;
  node.querySelector(':scope > .icon')?.remove();
  node.prepend(icon(name));
}
