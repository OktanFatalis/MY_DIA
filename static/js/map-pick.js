// Окно «Место на карте»: поиск, нажатие по карте или ввод координат; результат вставляется в заметку.
const LAST_VIEW = 'mydia-map-last';

function pickPlace() {
  return new Promise((resolve) => {
    let chosen = null, pin = null, map = null, timer = 0;
    const input = (id, placeholder, props = {}) => el('input', { class: 'input', id, placeholder, autocomplete: 'off', ...props });
    const coords = input('place-coords', 'Широта, долгота или ссылка с картой');
    const label = input('place-label', 'Название (необязательно)', { maxLength: 80 });
    const search = input('place-search', 'Найти место или адрес', { type: 'search', enterKeyHint: 'search' });
    const results = el('div', { class: 'map-results' });
    const ok = el('button', { type: 'button', class: 'btn-primary', id: 'place-ok', disabled: true, onclick: () => { chosen = { ...pin, label: label.value }; view.close(); } }, icon('check'), 'Вставить');
    const host = el('div', { class: 'map-full' });

    const set = (place, { fly = true, text = true } = {}) => {
      pin = { lat: place.lat, lon: place.lon };
      map.clearMarkers('pin');
      map.addMarker({ kind: 'pin', lat: pin.lat, lon: pin.lon });
      if (text) coords.value = fmtCoords(pin.lat, pin.lon);
      ok.disabled = false;
      if (fly) map.flyTo(pin.lat, pin.lon, Math.max(map.view.zoom, 15));
    };
    const find = async () => {
      const q = search.value.trim();
      if (!q) return results.replaceChildren();
      const direct = parseCoords(q);
      if (direct) { results.replaceChildren(); return set(direct); }
      results.replaceChildren(el('div', { class: 'hint' }, 'Ищу…'));
      try {
        const list = await api('/api/geocode?' + query({ q }));
        results.replaceChildren(...(list.length ? list.map((r) => el('button', { type: 'button', class: 'map-result', onclick: () => {
          results.replaceChildren();
          label.value = cleanLabel(r.name.split(',')[0]);
          set(r);
        } }, icon('pin'), el('span', {}, r.name))) : [el('div', { class: 'hint' }, 'Ничего не найдено')]));
      } catch (e) { results.replaceChildren(el('div', { class: 'warn' }, e.message)); }
    };
    search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(find, 450); });
    search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); find(); } });
    coords.addEventListener('input', () => { const p = parseCoords(coords.value); if (p) set(p, { text: false }); else ok.disabled = !pin; });
    coords.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !ok.disabled) { e.preventDefault(); ok.click(); } });

    const controls = el('div', { class: 'map-controls' },
      mapButton('plus', 'Приблизить', () => map.zoomAt(map.zoomTarget() + 1), 'map-zoom-in'),
      mapButton('minus', 'Отдалить', () => map.zoomAt(map.zoomTarget() - 1), 'map-zoom-out'),
      mapButton('locate', 'Где я', async () => { const p = await currentPosition(); set(p, { fly: false }); map.flyTo(p.lat, p.lon, 17); }, 'place-here'));
    const body = el('div', { class: 'map-sheet-body' }, host, el('div', { class: 'map-search glass' }, el('div', { class: 'map-search-row' }, icon('search'), search), results), controls,
      el('div', { class: 'map-info map-pick glass' }, coords, label, el('div', { class: 'row' }, ok)));
    const view = sheet('place-modal', 'pin', 'Место на карте', body, () => {
      clearTimeout(timer);
      if (map) { const c = fromMerc(map.view.x, map.view.y); localStorage.setItem(LAST_VIEW, JSON.stringify({ ...c, zoom: map.view.zoom })); map.destroy(); }
      resolve(chosen);
    });
    mapConfig().then(() => {
      let last = {};
      try { last = JSON.parse(localStorage.getItem(LAST_VIEW)) || {}; } catch { /* первый запуск */ }
      map = new GeoMap(host, { lat: last.lat ?? 55.75, lon: last.lon ?? 37.62, zoom: last.zoom ?? 4 });
      map.onTap = (g) => set(g, { fly: false });
    }).catch((e) => host.append(el('div', { class: 'hint' }, e.message)));
    search.focus();
  });
}
