// Obsidian API: уведомления, окна, настройки плагинов, значки, рендер Markdown.
(() => {
  const O = window.Obsidian;
  // Значки Obsidian (lucide) сопоставляем со своими; незнакомые показываются «пазлом».
  const ALIAS = {
    'file-text': 'file', 'file-plus': 'plus', 'plus-circle': 'plus', pencil: 'edit', 'edit-3': 'edit', gear: 'settings', cog: 'settings',
    'trash-2': 'trash', 'calendar-days': 'calendar', 'check-circle': 'check', 'check-square': 'task', 'refresh-cw': 'sync',
    'code-2': 'code', 'message-square': 'chat', bookmark: 'save', 'clipboard-copy': 'copy', 'external-link': 'link', x: 'close',
    'chevron-left': 'left', 'chevron-right': 'right', 'upload-cloud': 'upload',
  };
  const iconName = (id) => { const n = String(id).replace(/^lucide-/, ''); return ICONS[n] ? n : ALIAS[n] || 'puzzle'; };
  const drawIcon = (node, id) => node.replaceChildren(icon(iconName(id)));

  class Notice {
    constructor(message, duration = 4000) {
      let box = $('plugin-notices');
      if (!box) { box = el('div', { id: 'plugin-notices', popover: 'manual' }); document.body.append(box); }
      this.noticeEl = this.messageEl = el('div', { class: 'plugin-notice', onclick: () => this.hide() });
      this.setMessage(message);
      box.append(this.noticeEl);
      // Заново в верхний слой, чтобы уведомление было видно и поверх открытого окна.
      if (box.matches(':popover-open')) box.hidePopover();
      box.showPopover();
      if (duration > 0) setTimeout(() => this.hide(), duration);
    }
    setMessage(message) { this.noticeEl.replaceChildren(message); return this; }
    hide() { this.noticeEl.remove(); }
  }

  class Modal {
    constructor(app) {
      this.app = app;
      this.titleEl = el('h2', { class: 'plugin-modal-title' });
      this.contentEl = el('div', { class: 'plugin-modal-content' });
      this.modalEl = el('div', { class: 'modal' }, this.titleEl, this.contentEl);
      this.containerEl = el('dialog', { class: 'plugin-modal' }, iconButton('close', 'Закрыть', () => this.close(), { class: 'plugin-modal-close' }), this.modalEl);
      this.containerEl.addEventListener('close', () => this._closed());
    }
    open() {
      if (this._open) return;
      this._open = true;
      document.body.append(this.containerEl);
      this.containerEl.showModal();
      O.guard(null, () => this.onOpen())();
    }
    _closed() {
      if (!this._open) return;
      this._open = false;
      this.containerEl.remove();
      O.guard(null, () => this.onClose())();
    }
    close() { if (this._open) { this.containerEl.close(); this._closed(); } }
    onOpen() {}
    onClose() {}
    setTitle(text) { this.titleEl.textContent = text; return this; }
    setContent(content) { this.contentEl.replaceChildren(content); return this; }
  }

  class PluginSettingTab {
    constructor(app, plugin) { this.app = app; this.plugin = plugin; this.containerEl = el('div', { class: 'plugin-setting-tab' }); }
    display() {}
    hide() {}
  }

  // Элементы управления. Как в Obsidian, setValue вызывает onChange только у переключателя.
  class Control {
    constructor(input) { this.inputEl = input; }
    getValue() { return this.inputEl.value; }
    setValue(value) { this.inputEl.value = value ?? ''; return this; }
    setDisabled(on) { this.inputEl.disabled = on; return this; }
    setTooltip(text) { this.inputEl.title = text; return this; }
    setPlaceholder(text) { this.inputEl.placeholder = text; return this; }
    onChange(fn) {
      this._changed = O.guard(null, () => fn(this.getValue()));
      const type = this.inputEl.tagName === 'SELECT' || this.inputEl.type === 'checkbox' ? 'change' : 'input';
      this.inputEl.addEventListener(type, this._changed);
      return this;
    }
  }
  class Toggle extends Control {
    constructor(input) { super(input); this.toggleEl = input; }
    getValue() { return this.inputEl.checked; }
    setValue(on) { if (this.inputEl.checked !== !!on) { this.inputEl.checked = !!on; this._changed?.(); } return this; }
  }
  class Dropdown extends Control {
    constructor(select) { super(select); this.selectEl = select; }
    addOption(value, label) { this.inputEl.append(el('option', { value }, label)); return this; }
    addOptions(options) { for (const [v, l] of Object.entries(options)) this.addOption(v, l); return this; }
  }
  class Slider extends Control {
    constructor(input) { super(input); this.sliderEl = input; }
    getValue() { return Number(this.inputEl.value); }
    setLimits(min, max, step) { Object.assign(this.inputEl, { min, max, step }); return this; }
    setDynamicTooltip() { const show = () => { this.inputEl.title = this.inputEl.value; }; this.inputEl.addEventListener('input', show); show(); return this; }
  }
  class Button extends Control {
    constructor(button) { super(button); this.buttonEl = this.extraSettingsEl = button; }
    setButtonText(text) { this.inputEl.textContent = text; return this; }
    setIcon(id) { drawIcon(this.inputEl, id); return this; }
    setCta() { this.inputEl.className = 'btn-primary setting-button'; return this; }
    removeCta() { this.inputEl.className = 'btn setting-button'; return this; }
    setWarning() { this.inputEl.classList.add('danger'); return this; }
    setClass(name) { this.inputEl.classList.add(name); return this; }
    onClick(fn) { this.inputEl.addEventListener('click', O.guard(null, fn)); return this; }
  }

  class Setting {
    constructor(container) {
      this.nameEl = el('div', { class: 'setting-item-name' });
      this.descEl = el('div', { class: 'setting-item-description hint' });
      this.infoEl = el('div', { class: 'setting-item-info' }, this.nameEl, this.descEl);
      this.controlEl = el('div', { class: 'setting-item-control' });
      this.settingEl = el('div', { class: 'setting-item' }, this.infoEl, this.controlEl);
      container.append(this.settingEl);
    }
    setName(name) { this.nameEl.replaceChildren(name); return this; }
    setDesc(desc) { this.descEl.replaceChildren(desc); return this; }
    setHeading() { this.settingEl.classList.add('setting-item-heading'); return this; }
    setClass(name) { this.settingEl.classList.add(name); return this; }
    setTooltip(text) { this.settingEl.title = text; return this; }
    setDisabled(on) { this.settingEl.classList.toggle('is-disabled', on); for (const c of this.controlEl.children) c.disabled = on; return this; }
    then(fn) { fn(this); return this; }
    clear() { this.controlEl.replaceChildren(); return this; }
    _add(Type, node, fn) { this.controlEl.append(node); O.guard(null, fn)(new Type(node)); return this; }
    addText(fn) { return this._add(Control, el('input', { class: 'input setting-text', type: 'text' }), fn); }
    addSearch(fn) { return this._add(Control, el('input', { class: 'input setting-search', type: 'search' }), fn); }
    addTextArea(fn) { return this._add(Control, el('textarea', { class: 'input setting-textarea', rows: 3 }), fn); }
    addToggle(fn) { return this._add(Toggle, el('input', { class: 'setting-toggle', type: 'checkbox' }), fn); }
    addDropdown(fn) { return this._add(Dropdown, el('select', { class: 'input setting-dropdown' }), fn); }
    addSlider(fn) { return this._add(Slider, el('input', { class: 'setting-slider', type: 'range', min: 0, max: 100, step: 1 }), fn); }
    addButton(fn) { return this._add(Button, el('button', { class: 'btn setting-button', type: 'button' }), fn); }
    addExtraButton(fn) { return this._add(Button, el('button', { class: 'icon-button setting-extra', type: 'button' }, icon('settings')), fn); }
  }

  const render = async (source, target, sourcePath = '') => {
    const dir = sourcePath.includes('/') ? '/' + sourcePath.slice(0, sourcePath.lastIndexOf('/')) : '';
    target.append(renderMarkdown(source, 'notes' + dir));
  };
  const MarkdownRenderer = {
    render: (app, source, target, sourcePath) => render(source, target, sourcePath),
    renderMarkdown: (source, target, sourcePath) => render(source, target, sourcePath),
  };
  class MarkdownRenderChild extends O.Component { constructor(containerEl) { super(); this.containerEl = containerEl; } }

  Object.assign(O, {
    Notice, Modal, PluginSettingTab, Setting, MarkdownRenderer, MarkdownRenderChild,
    setIcon: drawIcon,
    setTooltip: (node, text) => { node.title = text; },
    addIcon: () => {},
  });
})();
