// Небольшой безопасный Markdown: весь текст попадает в DOM только как текст, без innerHTML.
const INLINE = /(`[^`]+`)|(!?\[\[[^\]\n]+\]\])|(!?\[[^\]\n]*\]\([^)\n]+\))|(\*\*[^*\n]+\*\*)|(\*[^*\s][^*\n]*\*)|(https?:\/\/[^\s<>()]+)/g;

const rawUrl = (path) => '/api/raw?' + query({ path });

function embed(target, label, noteDir) {
  let path = target;
  try { path = decodeURIComponent(target); } catch { /* оставляем как есть */ }
  const place = geoTarget(path);
  if (place) return geoCard({ ...place, label: label && label !== target ? label : '' });
  const known = files.entries.filter((e) => !e.dir);
  let found = known.find((e) => e.path === noteDir + '/' + path) || known.find((e) => e.path === path)
    || known.find((e) => e.path.endsWith('/' + path));
  // Файл только что загружен и ещё не попал в дерево: чат-папка и заметки — значит он есть.
  if (!found && /^(chats|notes)\/.+\.\w+$/.test(path)) found = { path };
  if (!found) return el('span', { class: 'hint' }, '[нет файла: ' + path + ']');
  // Фото, отправленное без сжатия, — файлом с эскизом, как в Telegram.
  if (label === 'оригинал' && /\.(png|jpe?g|gif|webp|avif|heic)$/i.test(found.path)) return originalCard(found);
  if (/\.(png|jpe?g|gif|webp|avif)$/i.test(found.path)) return el('img', { src: rawUrl(found.path), alt: label, loading: 'lazy' });
  if (VIDEO_EXT.test(found.path)) return videoCard(found.path);
  if (/\.(webm|ogg|mp3|m4a|wav|flac|aac|opus)$/i.test(found.path)) return createPlayer(found.path);
  if (/\.pdf$/i.test(found.path)) return pdfCard(found.path);
  if (/\.canvas$/i.test(found.path)) return boardCard(found.path);
  if (/\.geojson$/i.test(found.path)) return trackCard(found.path);
  const name = !label || label === target ? nameOf(found.path) : label;
  return el('a', { class: 'file-chip', href: rawUrl(found.path), download: nameOf(found.path) }, icon('paperclip'), el('span', {}, name));
}

function inline(text, dir) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    out.push(text.slice(last, m.index));
    last = m.index + m[0].length;
    const [all, code, wiki, link, bold, italic, url] = m;
    if (code) out.push(el('code', {}, code.slice(1, -1)));
    else if (wiki) {
      const bang = wiki.startsWith('!');
      const [target, label] = wiki.slice(bang ? 3 : 2, -2).split('|');
      if (bang) out.push(embed(target, label || target, dir));
      else out.push(el('a', { href: '#', class: 'wikilink', onclick: (e) => { e.preventDefault(); safe(openLink)(target.split('#')[0]); } }, label || target));
    } else if (link) {
      const [, bang, label, target] = link.match(/^(!?)\[(.*)\]\((.*)\)$/);
      if (/^(https?:|mailto:)/i.test(target)) out.push(el('a', { href: target, target: '_blank', rel: 'noopener noreferrer' }, label || target));
      else if (bang) out.push(embed(target, label, dir));
      else out.push(el('a', { href: '#', onclick: (e) => { e.preventDefault(); safe(openLink)(target); } }, label || target));
    } else if (bold) out.push(el('strong', {}, inline(bold.slice(2, -2), dir)));
    else if (italic) out.push(el('em', {}, inline(italic.slice(1, -1), dir)));
    else if (url) out.push(el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, url));
    else out.push(all);
  }
  out.push(text.slice(last));
  return out;
}

function renderMarkdown(source, dir = 'notes') {
  const root = document.createDocumentFragment();
  let lines = source.replace(/\r/g, '').split('\n');
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) {
      root.append(el('pre', { class: 'frontmatter' }, lines.slice(1, end).join('\n')));
      lines = lines.slice(end + 1);
    }
  }
  const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const special = /^(```|#{1,6}\s|>|\s*([-*+]|\d+[.)])\s|\||(-{3,}|\*{3,})\s*$)/;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim() || line.startsWith('<!--')) i++;
    else if (line.startsWith('```')) {
      const body = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) body.push(lines[i]);
      i++;
      root.append(el('pre', {}, el('code', {}, body.join('\n'))));
    } else if ((m = line.match(/^(#{1,6})\s+(.*)/))) {
      root.append(el('h' + m[1].length, {}, inline(m[2], dir)));
      i++;
    } else if (/^(-{3,}|\*{3,})\s*$/.test(line)) { root.append(el('hr')); i++; }
    else if (line.startsWith('>')) {
      const body = [];
      while (i < lines.length && lines[i].startsWith('>')) body.push(lines[i++].replace(/^>\s?/, ''));
      root.append(el('blockquote', {}, body.map((b) => el('div', {}, inline(b, dir)))));
    } else if ((m = line.match(/^\s*([-*+]|\d+[.)])\s/))) {
      const list = el(/\d/.test(m[1]) ? 'ol' : 'ul');
      while (i < lines.length && (m = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)/))) {
        const text = m[3].replace(/^\[ \]/, '☐').replace(/^\[[xX]\]/, '☑');
        const item = el('li', {}, inline(text, dir));
        item.style.marginLeft = Math.min(m[1].length, 12) * 8 + 'px';
        list.append(item);
        i++;
      }
      root.append(list);
    } else if (line.startsWith('|') && /^\|?[\s:|-]+\|?$/.test(lines[i + 1] || '')) {
      const table = el('table', {}, el('tr', {}, cells(line).map((c) => el('th', {}, inline(c, dir)))));
      for (i += 2; i < lines.length && lines[i].startsWith('|'); i++) table.append(el('tr', {}, cells(lines[i]).map((c) => el('td', {}, inline(c, dir)))));
      root.append(table);
    } else {
      const p = el('p');
      do {
        if (p.childNodes.length) p.append(el('br'));
        p.append(...inline(lines[i++], dir));
      } while (i < lines.length && lines[i].trim() && !special.test(lines[i]));
      root.append(p);
    }
  }
  return root;
}
