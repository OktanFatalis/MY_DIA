// Обогащение заметок для поиска и выбор модели для него.
const assistModel = () => {
  const saved = localStorage.getItem('mydia-assist-model') || localStorage.getItem('mydia-model') || state.status.default_provider;
  const select = el('select', { class: 'input', id: 'assist-model' }, state.status.providers.map((p) => el('option', { value: p.id }, p.name)));
  if (state.status.providers.some((p) => p.id === saved)) select.value = saved;
  select.addEventListener('change', () => localStorage.setItem('mydia-assist-model', select.value));
  return select;
};

async function showEnrichment(path) {
  $('enrichment').hidden = true;
  const { text } = await api('/api/enrich/note?' + query({ path }));
  if (files.path !== path || !text) return;
  $('enrichment-text').replaceChildren(el('div', { class: 'markdown' }, renderMarkdown(text, dirOf(path))),
    textButton('trash', 'Убрать', async () => { await api('/api/enrich/note?' + query({ path }), { method: 'DELETE' }); $('enrichment').hidden = true; }, { class: 'btn danger' }));
  $('enrichment').hidden = false;
}

async function waitEnrich() {
  for (;;) {
    await new Promise((r) => setTimeout(r, 1500));
    const p = await api('/api/enrich');
    if (!p.running) return p;
  }
}

async function enrichNote() {
  const path = files.path;
  await flushSave();
  await loadStatus();
  const provider = localStorage.getItem('mydia-assist-model') || localStorage.getItem('mydia-model') || state.status.default_provider;
  $('enrich-button').disabled = true;
  toast('Обогащаю заметку…');
  try {
    await api('/api/enrich', { json: { provider, path } });
    const p = await waitEnrich();
    if (p.failed) throw new Error(p.error);
    toast('Готово, индекс обновляется');
    await showEnrichment(path);
    $('enrichment').open = true;
  } finally { $('enrich-button').disabled = false; }
}

function initAssist() {
  $('assist-button').addEventListener('click', safe(openNoteTool));
  $('enrich-button').addEventListener('click', safe(enrichNote));
}
