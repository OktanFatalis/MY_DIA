// Прослойка Obsidian API: основа (DOM-помощники, события, Component, Plugin).
// Остальное — в plugins-vault.js и plugins-ui.js, их подгружает plugins.js вместе с первым плагином.
window.Obsidian = {};
(() => {
  const O = window.Obsidian;

  /** Вызывает код плагина: ошибка показывается с его именем и не ломает приложение. */
  O.guard = (owner, fn) => function guarded(...args) {
    const fail = (e) => { console.error(e); toast('Плагин ' + (owner?.manifest?.name || '') + ': ' + (e?.message || e), true); };
    try {
      const result = fn.apply(this, args);
      return result?.catch ? result.catch(fail) : result;
    } catch (e) { fail(e); }
  };

  function build(parent, tag, info, callback) {
    const o = typeof info === 'string' ? { cls: info } : info || {};
    const node = document.createElement(tag);
    if (o.cls) node.className = [o.cls].flat().join(' ');
    if (o.text !== undefined) node.append(o.text);
    for (const key of ['type', 'value', 'href', 'placeholder', 'title']) if (o[key] !== undefined) node.setAttribute(key, o[key]);
    for (const [k, v] of Object.entries(o.attr || {})) if (v !== null && v !== false) node.setAttribute(k, v);
    const target = o.parent || parent;
    if (target) target[o.prepend ? 'prepend' : 'append'](node);
    callback?.(node);
    return node;
  }
  const classes = (list) => list.flat().join(' ').split(/\s+/).filter(Boolean);

  O.installDom = () => {
    const add = (proto, methods) => {
      for (const [name, value] of Object.entries(methods)) {
        if (!(name in proto)) Object.defineProperty(proto, name, { value, configurable: true, writable: true });
      }
    };
    add(Node.prototype, {
      createEl(tag, info, cb) { return build(this, tag, info, cb); },
      createDiv(info, cb) { return build(this, 'div', info, cb); },
      createSpan(info, cb) { return build(this, 'span', info, cb); },
      empty() { this.replaceChildren(); },
      detach() { this.remove?.(); },
      setText(text) { this.textContent = ''; this.append(text); },
      appendText(text) { this.append(text); },
    });
    add(Element.prototype, {
      addClass(...c) { this.classList.add(...classes(c)); },
      addClasses(c) { this.classList.add(...classes(c)); },
      removeClass(...c) { this.classList.remove(...classes(c)); },
      removeClasses(c) { this.classList.remove(...classes(c)); },
      toggleClass(c, on) { for (const name of classes([c])) this.classList.toggle(name, on); },
      hasClass(c) { return this.classList.contains(c); },
      setAttr(k, v) { if (v === null || v === false) this.removeAttribute(k); else this.setAttribute(k, v); },
      getAttr(k) { return this.getAttribute(k); },
      show() { this.style.display = ''; },
      hide() { this.style.display = 'none'; },
      toggle(on) { this.style.display = on ? '' : 'none'; },
    });
    window.createEl = (tag, info, cb) => build(null, tag, info, cb);
    window.createDiv = (info, cb) => build(null, 'div', info, cb);
    window.createSpan = (info, cb) => build(null, 'span', info, cb);
    window.createFragment = (cb) => { const f = document.createDocumentFragment(); cb?.(f); return f; };
    window.activeDocument = document;
    window.activeWindow = window;
  };

  class Events {
    _all = new Map();
    on(name, fn, ctx) {
      const ref = { e: this, name, fn, ctx };
      if (!this._all.has(name)) this._all.set(name, new Set());
      this._all.get(name).add(ref);
      return ref;
    }
    off(name, fn) { for (const ref of this._all.get(name) || []) if (ref.fn === fn) this.offref(ref); }
    offref(ref) { this._all.get(ref?.name)?.delete(ref); }
    trigger(name, ...args) {
      for (const ref of [...(this._all.get(name) || [])]) {
        try { ref.fn.apply(ref.ctx, args)?.catch?.(console.error); } catch (e) { console.error(e); }
      }
    }
  }

  class Component {
    _cleanups = [];
    _children = [];
    _loaded = false;
    load() { this._loaded = true; return this.onload(); }
    onload() {}
    onunload() {}
    unload() {
      if (!this._loaded) return;
      this._loaded = false;
      for (const child of this._children.splice(0)) child.unload();
      try { this.onunload(); } catch (e) { console.error(e); }
      for (const fn of this._cleanups.splice(0).reverse()) { try { fn(); } catch (e) { console.error(e); } }
    }
    addChild(child) { this._children.push(child); child.load(); return child; }
    removeChild(child) { this._children = this._children.filter((c) => c !== child); child.unload(); return child; }
    register(fn) { this._cleanups.push(fn); }
    registerEvent(ref) { this.register(() => ref?.e?.offref(ref)); }
    registerInterval(id) { this.register(() => clearInterval(id)); return id; }
    registerDomEvent(target, type, fn, options) {
      const wrapped = O.guard(this, fn);
      target.addEventListener(type, wrapped, options);
      this.register(() => target.removeEventListener(type, wrapped, options));
    }
  }

  const unsupported = (name) => { throw new Error(name + ' не поддерживается в MY_DIA'); };

  class Plugin extends Component {
    constructor(app, manifest) { super(); this.app = app; this.manifest = manifest; }
    addCommand(command) { return PluginHost.addCommand(this, command); }
    removeCommand(id) { PluginHost.removeCommand(this.manifest.id + ':' + id); }
    addRibbonIcon(name, title, fn) { return PluginHost.addRibbon(this, name, title, fn); }
    addStatusBarItem() { return PluginHost.addStatus(this); }
    addSettingTab(tab) { PluginHost.addSettingTab(this, tab); }
    async loadData() { return (await api('/api/plugins/' + this.manifest.id + '/data')).data; }
    async saveData(data) { await api('/api/plugins/' + this.manifest.id + '/data', { method: 'PUT', json: { data: data ?? null } }); }
    registerMarkdownCodeBlockProcessor(language, handler) { return PluginHost.addCodeProcessor(this, language, handler); }
    registerMarkdownPostProcessor(handler) { return PluginHost.addPostProcessor(this, handler); }
    registerObsidianProtocolHandler() {}
    registerHoverLinkSource() {}
    registerView() { unsupported('registerView (свои панели)'); }
    registerExtensions() { unsupported('registerExtensions'); }
    registerEditorExtension() { unsupported('registerEditorExtension (CodeMirror)'); }
    registerEditorSuggest() { unsupported('registerEditorSuggest'); }
  }

  const normalizePath = (path) => String(path).replace(/[\\/]+/g, '/').replace(/^\/+|\/+$/g, '').replace(/[\u{a0}\u{202f}]/gu, ' ').normalize('NFC') || '/';

  function debounce(fn, wait = 0, resetTimer = false) {
    let timer = null, args = null;
    const run = () => { clearTimeout(timer); timer = null; if (args) { const a = args; args = null; return fn(...a); } };
    const debounced = (...next) => {
      args = next;
      if (timer !== null && !resetTimer) return debounced;
      clearTimeout(timer);
      timer = setTimeout(run, wait);
      return debounced;
    };
    debounced.cancel = () => { clearTimeout(timer); timer = args = null; return debounced; };
    debounced.run = run;
    return debounced;
  }

  Object.assign(O, { Events, Component, Plugin, normalizePath, debounce });
  // Заглушки: «extends» не падает при загрузке, а использование даёт понятную ошибку.
  for (const name of ['ItemView', 'FileView', 'TextFileView', 'SuggestModal', 'FuzzySuggestModal', 'EditorSuggest', 'AbstractInputSuggest', 'Menu', 'WorkspaceLeaf']) {
    O[name] = class { constructor() { unsupported(name); } };
  }
  O.Platform = { isDesktop: true, isDesktopApp: false, isMobile: /Android|iPhone/i.test(navigator.userAgent), isMobileApp: false, isLinux: true, isWin: false, isMacOS: false, isAndroidApp: !!window.MyDiaAndroid, isIosApp: false };
  O.requestUrl = () => unsupported('requestUrl (внешние запросы запрещены политикой страницы)');
  O.apiVersion = '1.5.0';
  O.requireApiVersion = () => true;

  O.require = (name) => {
    if (name === 'obsidian') return O;
    throw new Error('модуль «' + name + '» не поддерживается в MY_DIA');
  };
})();
