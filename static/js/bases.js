// Выбор баз для поиска: свои и базы другой ноды (настраивается шестерёнкой в чате).
/** selected: свои базы (null — все, [] — ни одной); peer: выбранные базы другой ноды. */
const bases = { selected: JSON.parse(localStorage.getItem('mydia-bases') || 'null'), peer: JSON.parse(localStorage.getItem('mydia-peer-bases') || '[]'), list: [] };
const baseName = (scope) => (scope === 'calendar' ? 'Календарь' : BASE_NAMES[scope] || scope.replace(/^bases\//, ''));
/** Выбран ли один только календарь. */
const onlyCalendar = () => bases.selected?.length === 1 && bases.selected[0] === 'calendar' && !bases.peer.length;

/** Выбранные базы; пустой список — все. */
const chosenBases = () => bases.selected || [];
const searchScope = () => ({ bases: chosenBases(), local_off: bases.selected?.length === 0, peer_bases: bases.peer });

/** own: отмеченные свои базы; all — сколько их всего. */
function saveBases(own, all, peer = bases.peer) {
  bases.selected = own && !(all && own.length >= all) ? own : null;
  bases.peer = peer;
  localStorage.setItem('mydia-bases', JSON.stringify(bases.selected));
  localStorage.setItem('mydia-peer-bases', JSON.stringify(peer));
  window.paintGear?.();
}

async function createBase() {
  const name = await askText({ title: 'Новая база знаний', placeholder: 'Например, Корейский интернет', ok: 'Создать', icon: 'database' });
  if (!name) return;
  const { id } = await api('/api/bases', { json: { name: name.trim() } });
  if (bases.selected) saveBases([...bases.selected, id]);
  toast('База создана');
  await loadTree();
}

/** Добавить файлы или zip в выбранную базу. */
function addToBase(scope) {
  const input = el('input', { type: 'file', multiple: true, hidden: true });
  input.addEventListener('change', safe(async () => {
    const list = [...input.files];
    input.remove();
    if (!list.length) return;
    toast('Добавляю в «' + baseName(scope) + '»…');
    if (list.length === 1 && /\.zip$/i.test(list[0].name)) {
      await api('/api/import/zip?' + query({ name: list[0].name, into: scope }), { method: 'PUT', body: list[0] });
    } else {
      for (const f of list) await api('/api/upload?' + query({ path: scope + '/' + f.name }), { method: 'PUT', body: f });
    }
    toast('Добавлено, идёт индексация');
    await loadTree();
  }));
  document.body.append(input);
  input.click();
}

function setSearch(on) {
  $('use-search').setAttribute('aria-pressed', on);
  $('use-search').classList.toggle('active', on);
  window.paintGear?.();
}
