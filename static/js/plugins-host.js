// Плагины: то, что нужно только загруженным плагинам — команды (Ctrl+P), значки, Markdown-обработчики.

let previewTimer;
function refreshPreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => { if (files.path && !files.editing) setMode(false); });
}

function addTo(list, plugin, item) {
  list.push(item);
  plugin.register(() => { list.splice(list.indexOf(item), 1); refreshPreview(); });
  refreshPreview();
}

/** Сюда обращается класс Plugin из прослойки; всё добавленное снимается при выгрузке. */
const PluginHost = {
  addCommand(plugin, command) {
    const id = plugin.manifest.id + ':' + command.id;
    const full = Object.assign(command, { id, name: plugin.manifest.name + ': ' + command.name });
    plugins.commands.set(id, { command: full, plugin });
    plugin.register(() => plugins.commands.delete(id));
    return full;
  },
  removeCommand: (id) => plugins.commands.delete(id),
  addRibbon(plugin, name, title, fn) {
    const button = iconButton('puzzle', title, Obsidian.guard(plugin, fn), { class: 'plugin-ribbon-button' });
    Obsidian.setIcon(button, name);
    $('plugin-ribbon').append(button);
    plugin.register(() => button.remove());
    return button;
  },
  addStatus(plugin) {
    const item = el('span', { class: 'plugin-status-item', 'data-plugin': plugin.manifest.id });
    $('plugin-status').append(item);
    plugin.register(() => item.remove());
    return item;
  },
  addSettingTab(plugin, tab) {
    plugins.tabs.set(plugin.manifest.id, tab);
    plugin.register(() => plugins.tabs.delete(plugin.manifest.id));
  },
  addCodeProcessor(plugin, language, handler) {
    addTo(plugins.code, plugin, { language, handler: Obsidian.guard(plugin, handler), plugin });
    return handler;
  },
  addPostProcessor(plugin, handler) {
    addTo(plugins.post, plugin, { handler: Obsidian.guard(plugin, handler) });
    return handler;
  },
};

/** Блоки кода в том же порядке, в каком их выводит md.js (язык он не сохраняет). */
function codeFences(source) {
  let lines = source.replace(/\r/g, '').split('\n');
  const end = lines[0] === '---' ? lines.indexOf('---', 1) : -1;
  const skip = end > 0 ? end + 1 : 0;
  const out = [];
  for (let i = skip; i < lines.length; i++) {
    if (!lines[i].startsWith('\x60\x60\x60')) continue;
    const fence = { language: lines[i].slice(3).trim().split(/\s+/)[0], start: i, body: [] };
    for (i++; i < lines.length && !lines[i].startsWith('\x60\x60\x60'); i++) fence.body.push(lines[i]);
    fence.end = i;
    out.push(fence);
  }
  return out;
}

function wrapMarkdown() {
  const base = renderMarkdown;
  renderMarkdown = (source, dir = 'notes') => {
    const content = base(source, dir);
    if (!plugins.code.length && !plugins.post.length) return content;
    const box = el('div', { class: 'plugin-rendered' }, content);
    const own = files.path && dirOf(files.path) === dir && $('editor').value === source;
    const context = (fence) => ({
      sourcePath: own ? Obsidian.toVirtual(files.path) : '', docId: '', frontmatter: null,
      addChild: (child) => child.load(),
      getSectionInfo: () => (fence ? { text: source, lineStart: fence.start, lineEnd: fence.end } : null),
    });
    const blocks = box.querySelectorAll(':scope > pre:not(.frontmatter)');
    codeFences(source).forEach((fence, i) => {
      const pre = blocks[i];
      if (!pre) return;
      if (fence.language) pre.firstChild.className = 'language-' + fence.language;
      const found = plugins.code.find((p) => p.language === fence.language);
      if (!found) return;
      const target = el('div', { class: 'plugin-block block-language-' + fence.language.replace(/\s/g, '') });
      pre.replaceWith(target);
      found.handler(fence.body.join('\n'), target, context(fence));
    });
    for (const { handler } of plugins.post) handler(box, context(null));
    return box;
  };
}

const activeNote = () => Obsidian.app.workspace.getActiveViewOfType(Obsidian.MarkdownView);
const needsEditor = (c) => c.editorCallback || c.editorCheckCallback;

function commandAvailable({ command, plugin }) {
  const view = activeNote();
  if (needsEditor(command) && (!view || $('editor').readOnly)) return false;
  try {
    if (command.editorCheckCallback) return command.editorCheckCallback(true, view.editor, view) !== false;
    if (command.checkCallback && !needsEditor(command)) return command.checkCallback(true) !== false;
  } catch (e) { console.error(plugin.manifest.id, e); return false; }
  return true;
}

function runCommand({ command, plugin }) {
  const view = activeNote();
  if (needsEditor(command) && !files.editing) setMode(true);
  Obsidian.guard(plugin, () => {
    if (command.editorCheckCallback) return command.editorCheckCallback(false, view.editor, view);
    if (command.editorCallback) return command.editorCallback(view.editor, view);
    if (command.checkCallback) return command.checkCallback(false);
    return command.callback?.();
  })();
}

function openPalette() {
  if ($('plugin-palette')) return;
  const available = [...plugins.commands.values()].filter(commandAvailable);
  let shown = [], active = 0;
  const input = el('input', { class: 'input', id: 'plugin-palette-input', type: 'search', placeholder: 'Команда', autocomplete: 'off' });
  const list = el('div', { id: 'plugin-palette-list' });
  const dialog = el('dialog', { id: 'plugin-palette' }, input, list);
  const close = () => { dialog.close(); dialog.remove(); };
  const pick = (entry) => { close(); if (entry) runCommand(entry); };
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    shown = available.filter((e) => e.command.name.toLowerCase().includes(q));
    active = Math.max(0, Math.min(active, shown.length - 1));
    list.replaceChildren(...shown.map((e, i) => el('button', { type: 'button', class: 'item plugin-command' + (i === active ? ' active' : ''), 'data-command': e.command.id, onclick: () => pick(e) }, e.command.name)));
    list.children[active]?.scrollIntoView({ block: 'nearest' });
  };
  input.addEventListener('input', () => { active = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') pick(shown[active]);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { active += e.key === 'ArrowDown' ? 1 : -1; draw(); }
    else return;
    e.preventDefault();
  });
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });
  document.body.append(dialog);
  draw();
  dialog.showModal();
  input.focus();
}

function pluginKeys(e) {
  if (!plugins.loaded.size || document.querySelector('dialog[open], #lock-screen')) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.shiftKey && !e.altKey && e.code === 'KeyP') { e.preventDefault(); openPalette(); return; }
  for (const entry of plugins.commands.values()) {
    const hit = entry.command.hotkeys?.some((h) => {
      const m = h.modifiers || [];
      return m.length && h.key.toLowerCase() === e.key.toLowerCase() && mod === (m.includes('Mod') || m.includes('Ctrl') || m.includes('Meta'))
        && e.shiftKey === m.includes('Shift') && e.altKey === m.includes('Alt');
    });
    if (hit && commandAvailable(entry)) { e.preventDefault(); runCommand(entry); return; }
  }
}

function openPluginSettings(id, name) {
  const tab = plugins.tabs.get(id);
  const modal = new Obsidian.Modal(Obsidian.app);
  modal.containerEl.id = 'plugin-settings-dialog';
  modal.setTitle(name);
  modal.contentEl.append(tab.containerEl);
  modal.onOpen = Obsidian.guard(plugins.loaded.get(id)?.instance, () => tab.display());
  modal.onClose = () => tab.hide();
  modal.open();
}
