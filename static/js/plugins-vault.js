// Obsidian API: хранилище (корень — notes/, архив — через archive/), рабочая область и редактор.
(() => {
  const O = window.Obsidian;
  const toReal = (path) => {
    const p = O.normalizePath(path);
    if (p === '/') return 'notes';
    return p === 'archive' || p.startsWith('archive/') ? p : 'notes/' + p;
  };
  const toVirtual = (real) => {
    if (real === 'notes') return '/';
    if (real.startsWith('notes/')) return real.slice(6);
    return real === 'archive' || real.startsWith('archive/') ? real : null;
  };

  class TAbstractFile {
    parent = null;
    constructor(path) { this.setPath(path); }
    setPath(path) {
      this.path = path;
      this.name = path === '/' ? '' : path.slice(path.lastIndexOf('/') + 1);
    }
  }
  class TFile extends TAbstractFile {
    stat = { ctime: 0, mtime: 0, size: 0 };
    setPath(path) {
      super.setPath(path);
      const dot = this.name.lastIndexOf('.');
      this.basename = dot > 0 ? this.name.slice(0, dot) : this.name;
      this.extension = dot > 0 ? this.name.slice(dot + 1) : '';
    }
  }
  class TFolder extends TAbstractFile {
    children = [];
    isRoot() { return this.path === '/'; }
  }

  let seen = null, map = new Map();
  /** Объекты файлов строятся по дереву приложения и сохраняются между обновлениями. */
  function tree() {
    if (seen === files.entries) return map;
    seen = files.entries;
    const old = map;
    map = new Map();
    const put = (path, dir) => {
      const prev = old.get(path);
      const node = prev && prev instanceof TFolder === dir ? prev : new (dir ? TFolder : TFile)(path);
      if (dir) node.children = [];
      map.set(path, node);
      return node;
    };
    const root = put('/', true);
    for (const e of [...seen].sort((a, b) => a.path.length - b.path.length)) {
      const path = toVirtual(e.path);
      if (path === null || path === '/') continue;
      const node = put(path, e.dir);
      if (!e.dir) node.stat = { ctime: e.mtime, mtime: e.mtime, size: e.size };
      const slash = path.lastIndexOf('/');
      node.parent = (slash < 0 ? root : map.get(path.slice(0, slash))) || root;
      node.parent.children.push(node);
    }
    return map;
  }
  /** После переименования объекты остаются теми же (плагины держат ссылки), меняется только путь. */
  function relocate(from, to) {
    for (const [path, node] of [...map]) {
      if (path !== from && !path.startsWith(from + '/')) continue;
      map.delete(path);
      node.setPath(to + path.slice(from.length));
      map.set(node.path, node);
    }
  }
  const lookup = (path) => tree().get(O.normalizePath(path)) || null;
  const fileAt = (real) => { const v = toVirtual(real); return v === null ? null : lookup(v); };

  const queues = new Map();
  const queued = (key, job) => {
    const next = (queues.get(key) || Promise.resolve()).catch(() => {}).then(job);
    queues.set(key, next);
    return next;
  };

  const readReal = async (real) => (files.path === real ? $('editor').value : (await api('/api/file?' + query({ path: real }))).content);
  const put = (path, content, mtime, create = false) => api('/api/file', { method: 'PUT', json: { path, content, mtime, create } });

  /** Изменение файла. Открытый в редакторе пишем в одной очереди с автосохранением. */
  function transform(real, change) {
    if (files.path !== real) {
      return queued(real, async () => {
        const old = await api('/api/file?' + query({ path: real }));
        const text = change(old.content);
        await put(real, text, old.mtime);
        return text;
      });
    }
    const job = files.saving.catch(() => {}).then(async () => {
      const before = $('editor').value;
      const text = change(before);
      const res = await put(real, text, files.mtime);
      // Если пока шла запись набрали текст, отметку не обновляем: будет честный конфликт, а не тихая потеря.
      if (files.path === real && $('editor').value === before) {
        $('editor').value = text;
        Object.assign(files, { mtime: res.mtime, dirty: false });
        if (!files.editing) setMode(false);
      }
      return text;
    });
    files.saving = job;
    return job;
  }

  class Vault extends O.Events {
    getName() { return state.status?.title || 'MY_DIA'; }
    getRoot() { return lookup('/'); }
    getAbstractFileByPath(path) { return lookup(path); }
    getFileByPath(path) { const f = lookup(path); return f instanceof TFile ? f : null; }
    getFolderByPath(path) { const f = lookup(path); return f instanceof TFolder ? f : null; }
    getAllLoadedFiles() { return [...tree().values()]; }
    getFiles() { return this.getAllLoadedFiles().filter((f) => f instanceof TFile); }
    getMarkdownFiles() { return this.getFiles().filter((f) => f.extension.toLowerCase() === 'md'); }
    read(file) { return readReal(toReal(file.path)); }
    cachedRead(file) { return this.read(file); }
    async readBinary(file) { return (await fetch(rawUrl(toReal(file.path)))).arrayBuffer(); }
    getResourcePath(file) { return rawUrl(toReal(file.path)); }
    async create(path, data) {
      await put(toReal(path), data, null, true);
      return lookup(path);
    }
    async createFolder(path) {
      if (lookup(path)) throw new Error('Folder already exists.');
      await api('/api/folder', { json: { path: toReal(path) } });
      return lookup(path);
    }
    async modify(file, data) { await transform(toReal(file.path), () => data); }
    async append(file, data) { await transform(toReal(file.path), (old) => old + data); }
    process(file, fn) { return transform(toReal(file.path), fn); }
    /** Удаление — всегда в корзину ноды (data/trash). */
    async delete(file) {
      const real = toReal(file.path);
      if (files.path === real || files.path?.startsWith(real + '/')) {
        clearTimeout(files.timer);
        files.dirty = false;
        await files.saving.catch(() => {});
        closeFile();
      }
      await api('/api/file?' + query({ path: real }), { method: 'DELETE' });
    }
    trash(file) { return this.delete(file); }
    async rename(file, path) {
      const real = toReal(file.path), to = toReal(path);
      const open = files.path === real, editing = files.editing;
      if (open) await flushSave();
      await api('/api/move', { json: { from: real, to } });
      if (open) { files.path = null; await openFile(to, editing); }
    }
    adapter = {
      exists: async (path) => !!lookup(path),
      read: (path) => readReal(toReal(path)),
      write: async (path, data) => { if (lookup(path)) await this.modify(lookup(path), data); else await this.create(path, data); },
      mkdir: async (path) => { if (!lookup(path)) await this.createFolder(path); },
    };
  }

  const area = () => $('editor');
  /** Editor из Obsidian поверх обычного <textarea id="editor">. */
  class Editor {
    _replace(text, from, to, mode) {
      if (!files.path || area().readOnly) throw new Error('нет файла, доступного для записи');
      area().setRangeText(text, from, to, mode);
      markDirty();
      if (!files.editing) setMode(false);
      O.app.workspace.trigger('editor-change', this, view);
    }
    getValue() { return area().value; }
    setValue(text) { this._replace(text, 0, area().value.length, 'start'); }
    lineCount() { return area().value.split('\n').length; }
    lastLine() { return this.lineCount() - 1; }
    getLine(n) { return area().value.split('\n')[n] ?? ''; }
    posToOffset({ line, ch }) {
      const lines = area().value.split('\n');
      const n = Math.max(0, Math.min(line, lines.length - 1));
      return lines.slice(0, n).reduce((sum, l) => sum + l.length + 1, 0) + Math.max(0, Math.min(ch, lines[n].length));
    }
    offsetToPos(offset) {
      const before = area().value.slice(0, offset).split('\n');
      return { line: before.length - 1, ch: before[before.length - 1].length };
    }
    getCursor(side) {
      const { selectionStart: a, selectionEnd: b, selectionDirection: d } = area();
      const back = d === 'backward';
      const at = side === 'from' ? a : side === 'to' ? b : side === 'anchor' ? (back ? b : a) : (back ? a : b);
      return this.offsetToPos(at);
    }
    setCursor(pos, ch = 0) { const p = typeof pos === 'number' ? { line: pos, ch } : pos; this.setSelection(p, p); }
    setSelection(anchor, head = anchor) {
      const a = this.posToOffset(anchor), b = this.posToOffset(head);
      area().setSelectionRange(Math.min(a, b), Math.max(a, b), a > b ? 'backward' : 'forward');
    }
    getSelection() { return area().value.slice(area().selectionStart, area().selectionEnd); }
    somethingSelected() { return area().selectionStart !== area().selectionEnd; }
    replaceSelection(text) { this._replace(text, area().selectionStart, area().selectionEnd, 'end'); }
    getRange(from, to) { return area().value.slice(this.posToOffset(from), this.posToOffset(to)); }
    replaceRange(text, from, to = from) { this._replace(text, this.posToOffset(from), this.posToOffset(to), 'preserve'); }
    setLine(n, text) { this.replaceRange(text, { line: n, ch: 0 }, { line: n, ch: this.getLine(n).length }); }
    focus() { area().focus(); }
    getDoc() { return this; }
    refresh() {}
  }
  const editor = new Editor();

  class MarkdownView {
    get editor() { return editor; }
    get file() { return files.path ? fileAt(files.path) : null; }
    get containerEl() { return $('view-files'); }
    get contentEl() { return $('view-files'); }
    getViewType() { return 'markdown'; }
    getMode() { return files.editing ? 'source' : 'preview'; }
    getViewData() { return area().value; }
  }
  const view = new MarkdownView();

  function resolveLink(link, source = '') {
    const target = O.normalizePath(link.split(/[#|]/)[0]).toLowerCase();
    const dir = source.includes('/') ? source.slice(0, source.lastIndexOf('/') + 1).toLowerCase() : '';
    const all = O.app.vault.getFiles();
    const same = (f, t) => f.path.toLowerCase() === t || f.path.toLowerCase() === t + '.md';
    return all.find((f) => same(f, dir + target)) || all.find((f) => same(f, target))
      || all.find((f) => f.basename.toLowerCase() === target || f.name.toLowerCase() === target) || null;
  }

  class Workspace extends O.Events {
    layoutReady = true;
    getActiveFile() { return view.file; }
    get activeEditor() { return files.path ? view : null; }
    getActiveViewOfType(type) { return state.view === 'files' && files.path && view instanceof type ? view : null; }
    async openLinkText(link, source = '') {
      const found = resolveLink(link, source);
      if (found) await openFile(toReal(found.path));
      else await openLink(link.split('#')[0]);
    }
    getLeaf() { return { openFile: (file) => openFile(toReal(file.path)), view }; }
    onLayoutReady(fn) { setTimeout(fn, 0); }
    updateOptions() {}
  }

  O.app = {
    vault: new Vault(),
    workspace: new Workspace(),
    metadataCache: Object.assign(new O.Events(), { getFirstLinkpathDest: resolveLink, getFileCache: () => null }),
    fileManager: {
      trashFile: (file) => O.app.vault.delete(file),
      renameFile: (file, path) => O.app.vault.rename(file, path),
    },
  };

  /** Все изменения файлов (интерфейса и плагинов) идут через api(): отсюда события vault. */
  function watch() {
    const send = api;
    const routes = ['/api/file', '/api/move', '/api/folder', '/api/upload'];
    api = async (url, options = {}) => {
      const [route, params] = url.split('?');
      const method = options.method || (options.json !== undefined ? 'POST' : 'GET');
      if (method === 'GET' || !routes.includes(route)) return send(url, options);
      const target = route === '/api/move' ? options.json.from : options.json?.path ?? new URLSearchParams(params).get('path');
      const before = fileAt(target);
      const result = await send(url, options);
      try {
        const { vault } = O.app;
        if (route === '/api/file' && method === 'PUT' && !options.json.create) {
          const entry = files.entries.find((e) => e.path === target);
          if (entry) Object.assign(entry, { mtime: result.mtime, size: new Blob([options.json.content]).size });
          if (before) { Object.assign(before.stat, { mtime: result.mtime }); vault.trigger('modify', before); }
        } else {
          const entries = await send('/api/tree');
          if (route === '/api/move') relocate(toVirtual(target), toVirtual(options.json.to));
          files.entries = entries;
          renderTree();
          if (method === 'DELETE') { if (before) vault.trigger('delete', before); }
          else if (route === '/api/move') {
            const moved = fileAt(options.json.to);
            if (moved) vault.trigger('rename', moved, toVirtual(target));
          } else {
            const made = fileAt(result.path || target);
            if (made) vault.trigger('create', made);
          }
        }
      } catch (e) { console.error(e); }
      return result;
    };
    const changed = () => {
      O.app.workspace.trigger('file-open', view.file);
      O.app.workspace.trigger('active-leaf-change', { view });
    };
    const open = openFile, close = closeFile;
    openFile = async (path, editing) => { await open(path, editing); if (files.path === path) changed(); };
    closeFile = () => { close(); changed(); };
    area().addEventListener('input', () => O.app.workspace.trigger('editor-change', editor, view));
  }

  Object.assign(O, { TAbstractFile, TFile, TFolder, Editor, MarkdownView, toVirtual, watchApp: watch });
})();
