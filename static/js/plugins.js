// Плагины в формате Obsidian: загрузка и карточка настроек. С первым плагином подгружаются
// plugins-vault.js, plugins-ui.js (прослойка API, основа — obsidian-shim.js) и plugins-host.js.
ICONS.puzzle = 'M4 8h5a2.5 2.5 0 1 1 5 0h5v5a2.5 2.5 0 1 0 0 5v2H4z';
ICONS.command = 'M9 9h6v6H9zM9 9H7a2 2 0 1 1 2-2zM15 9V7a2 2 0 1 1 2 2zM15 15h2a2 2 0 1 1-2 2zM9 15v2a2 2 0 1 1-2-2z';

const PLUGIN_WARNING = 'Плагин — это программа с полным доступом к странице: он может читать, менять и удалять заметки, видеть всё, что вы вводите (в том числе пароли), и обращаться к ноде от вашего имени. Включайте только плагины, которым доверяете.';
const noPlugins = () => sessionStorage.getItem('mydia-noplugins') === '1';
const plugins = { used: false, runtime: null, factories: new Map(), loaded: new Map(), errors: new Map(), commands: new Map(), tabs: new Map(), code: [], post: [] };
window.MyDiaPlugins = { define: (id, factory) => plugins.factories.set(id, factory) };

/** true, если в этой вкладке выполнялся код хотя бы одного плагина (выключение его не выгружает из памяти). */
const pluginsActive = () => plugins.used;

function addScript(src) {
  return new Promise((resolve, reject) => {
    let broken = null;
    const watch = (e) => { if (e.filename?.includes(src)) broken = e.message; };
    const done = (error) => { window.removeEventListener('error', watch); script.remove(); if (error) reject(new Error(error)); else resolve(); };
    const script = el('script', { src, onload: () => done(broken), onerror: () => done('не удалось загрузить ' + src) });
    window.addEventListener('error', watch);
    document.head.append(script);
  });
}

/** Прослойка, значки в боковой панели и перехватчики — только когда есть что загружать. */
function pluginRuntime() {
  plugins.runtime ||= (async () => {
    await addScript('/js/plugins-vault.js');
    await addScript('/js/plugins-ui.js');
    await addScript('/js/plugins-host.js');
    Obsidian.installDom();
    await loadTree();
    Obsidian.watchApp();
    window.app = Obsidian.app;
    wrapMarkdown();
    const ribbon = el('div', { id: 'plugin-ribbon', hidden: true }, iconButton('command', 'Команды (Ctrl+P)', openPalette, { id: 'plugin-palette-button' }));
    $('rail').after(ribbon);
    $('sidebar').append(el('div', { id: 'plugin-status' }));
    document.addEventListener('keydown', pluginKeys);
  })().catch((e) => { plugins.runtime = null; throw e; });
  return plugins.runtime;
}

const showRibbon = () => { if ($('plugin-ribbon')) $('plugin-ribbon').hidden = !plugins.loaded.size; };

async function loadPlugin({ id, manifest, styles }) {
  if (noPlugins() || plugins.loaded.has(id)) return;
  const record = {};
  plugins.loaded.set(id, record);
  plugins.errors.delete(id);
  try {
    await pluginRuntime();
    plugins.used = true;
    plugins.factories.delete(id);
    await addScript('/api/plugins/' + id + '/main.js?v=' + Date.now());
    const factory = plugins.factories.get(id);
    if (!factory) throw new Error('main.js не выполнился');
    const module = { exports: {} };
    factory(Obsidian.require, module, module.exports);
    const Main = module.exports?.default || module.exports;
    if (!(Main?.prototype instanceof Obsidian.Plugin)) throw new Error('main.js не экспортирует класс Plugin');
    if (styles) {
      record.style = el('link', { rel: 'stylesheet', class: 'plugin-style', href: '/api/plugins/' + id + '/styles.css?v=' + Date.now() });
      document.head.append(record.style);
    }
    record.instance = new Main(Obsidian.app, { ...manifest, dir: id });
    await record.instance.load();
    // Пока шёл onload, плагин могли выключить.
    if (plugins.loaded.get(id) !== record) record.instance.unload();
    showRibbon();
  } catch (e) {
    console.error(e);
    unloadPlugin(id);
    plugins.errors.set(id, e?.message || String(e));
    toast('Плагин ' + manifest.name + ': ' + (e?.message || e), true);
  }
}

function unloadPlugin(id) {
  const record = plugins.loaded.get(id);
  if (!record) return;
  plugins.loaded.delete(id);
  record.instance?.unload();
  record.style?.remove();
  showRibbon();
}

async function togglePlugin(plugin, on) {
  if (on && !(await askConfirm({ title: 'Включить «' + plugin.manifest.name + '»?', text: PLUGIN_WARNING, ok: 'Включить' }))) return;
  await api('/api/plugins/toggle', { json: { id: plugin.id, enabled: on } });
  plugins.errors.delete(plugin.id);
  if (on) await loadPlugin(plugin);
  else unloadPlugin(plugin.id);
}

function pluginRow(p) {
  const { id, manifest } = p;
  const toggle = el('input', { type: 'checkbox', class: 'plugin-toggle', id: 'plugin-toggle-' + id, title: 'Включён', checked: p.enabled,
    onchange: safe(async () => { try { await togglePlugin(p, toggle.checked); } finally { await showSettings(); } }) });
  return el('div', { class: 'plugin-item', id: 'plugin-item-' + id },
    el('div', { class: 'row' },
      el('span', { class: 'grow plugin-name', title: manifest.description || '' }, manifest.name, el('small', { class: 'hint' }, [manifest.version, manifest.author].filter(Boolean).join(' · '))),
      plugins.tabs.has(id) && iconButton('settings', 'Настройки плагина', () => openPluginSettings(id, manifest.name), { id: 'plugin-settings-' + id }),
      iconButton('trash', 'В корзину', async () => {
        if (!(await askConfirm({ title: 'Удалить плагин?', text: '«' + manifest.name + '» окажется в корзине.', ok: 'В корзину', danger: true }))) return;
        await api('/api/plugins?' + query({ id }), { method: 'DELETE' });
        unloadPlugin(id);
        await showSettings();
      }, { class: 'danger', id: 'plugin-delete-' + id }),
      toggle),
    plugins.errors.has(id) && el('div', { class: 'warn plugin-error' }, plugins.errors.get(id)));
}

async function installed(result) {
  unloadPlugin(result.id);
  plugins.errors.delete(result.id);
  toast('Установлен: ' + result.name);
  await showSettings();
}

function installRow() {
  const zip = el('input', { type: 'file', id: 'plugin-zip-input', accept: '.zip', hidden: true });
  const many = el('input', { type: 'file', id: 'plugin-files-input', accept: '.js,.json,.css', multiple: true, hidden: true });
  zip.addEventListener('change', safe(async () => {
    const file = zip.files[0];
    zip.value = '';
    if (file) await installed(await api('/api/plugins/zip', { method: 'PUT', body: file }));
  }));
  many.addEventListener('change', safe(async () => {
    const picked = {};
    for (const file of many.files) if (['manifest.json', 'main.js', 'styles.css'].includes(file.name)) picked[file.name] = await file.text();
    many.value = '';
    await installed(await api('/api/plugins/install', { json: { files: picked } }));
  }));
  return el('div', { class: 'row', id: 'plugin-install' },
    textButton('upload', 'Zip', () => zip.click(), { id: 'plugin-install-zip', title: 'Установить из zip' }),
    textButton('file', 'Файлы', () => many.click(), { id: 'plugin-install-files', title: 'manifest.json, main.js, styles.css' }),
    zip, many);
}

async function pluginsCard() {
  const list = await api('/api/plugins');
  const safeMode = noPlugins() && el('div', { class: 'row', id: 'plugin-safe-mode' }, el('span', { class: 'grow warn' }, 'Режим без плагинов'),
    textButton('play', 'Вернуть плагины', async () => { await flushSave(); sessionStorage.removeItem('mydia-noplugins'); location.reload(); }, { id: 'plugin-safe-exit' }));
  return section('plugins-card', 'puzzle', 'Плагины', safeMode, list.map(pluginRow), installRow());
}

function initPlugins() {
  if (noPlugins()) return;
  (async () => {
    if ((await api('/api/lock')).locked) return;
    const enabled = (await api('/api/plugins')).filter((p) => p.enabled);
    await Promise.all(enabled.map(loadPlugin));
  })().catch((e) => console.error(e));
}
