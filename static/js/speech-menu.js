// «Настройки чата → Модель транскрибации»: чем распознавать (здесь или на другом устройстве) и на каком языке говорят.
const speechMenu = { name: '' };
const speechLabel = () => [speechMenu.name || 'не выбрана', SPEECH_LANGS.find(([code]) => code === speechLang())?.[1]].filter(Boolean).join(' · ');

async function loadSpeechName() {
  const s = await api('/api/speech');
  speechMenu.name = s.mode === 'remote' ? s.model : (s.model || '').split(' · ')[0];
}

async function speechPanel(rows, menu) {
  let devices = [];
  const draw = async () => {
    const [local, status] = await Promise.all([api('/api/local-models'), api('/api/speech')]);
    if (!rows.isConnected) return;
    const list = local.filter((m) => m.kind === 'speech');
    const state = (m) => (m.job.running ? m.job.step || 'Скачивается…' : !m.installed ? 'не скачана · ' + modelSize(m.download) : m.selected && !status.remote ? (m.up ? 'выбрана · в памяти' : 'выбрана') : 'установлена');
    const row = (id, active, mark, name, note, pick, power) => el('div', { class: 'model-row' + (active ? ' active' : '') },
      el('button', { type: 'button', class: 'model-pick', id, onclick: safe(async () => { await pick(); await loadSpeechName(); await draw(); }) },
        el('span', { class: 'place-icon here' }, icon(mark)), el('span', { class: 'model-text' }, el('span', {}, name), el('small', {}, note))),
      power ? powerButton(power, load) : null);
    const own = list.map((m) => row('speech-pick-' + m.id, m.selected && !status.remote, m.installed ? 'mic' : 'download', m.name, state(m), async () => {
      if (!m.installed) {
        if (!m.can_download || !(await allowDownload())) return;
        return api('/api/local-models', { json: { id: m.id, action: 'download' } });
      }
      await api('/api/local-models', { json: { id: m.id, action: 'use' } });
    }));
    const others = devices.filter((d) => !d.self && d.speech?.length).flatMap((d) => [el('div', { class: 'model-group' }, d.name),
      ...d.speech.map((m) => row('speech-' + d.node + '-' + m.id, status.remote === d.node + '/' + m.id, 'mic', m.name, m.up ? 'в памяти' : 'выключена — включится при записи',
        () => api('/api/speech/remote', { json: { node: d.node, model: m.id } }), m.service ? remotePower(d, m.service, m.name, m.up) : null))]);
    rows.replaceChildren(el('div', { class: 'model-group' }, 'Это устройство'), ...own, ...others,
      el('div', { class: 'model-choices', id: 'speech-langs' }, el('span', { class: 'field-label' }, 'Язык записи'),
        SPEECH_LANGS.map(([code, name]) => el('button', { type: 'button', class: 'chip' + (code === speechLang() ? ' active' : ''), onclick: safe(() => { setSpeechLang(code); return draw(); }) }, name))),
      el('p', { class: 'hint menu-hint' }, 'Язык учитывают модели Whisper. GigaAM определяет его сама.'));
    menu.place();
    if (list.some((m) => m.job.running)) setTimeout(safe(draw), 1000);
  };
  // Свои модели видны сразу; другие устройства — когда ответят.
  const load = async () => { devices = await api('/api/devices'); await draw(); };
  await draw();
  await load();
}
