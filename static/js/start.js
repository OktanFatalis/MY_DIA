// Запуск интерфейса.
initTheme();
paintIcons();
initFiles();
initEditor();
initGraph();
initVoice();
initAssist();
initChat();
initCalendar();
initPlugins();
initBoard();
initVault();
initInsert();
initNoteSearch();
initSelection();
document.querySelectorAll('.nav-item').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
document.querySelectorAll('.menu-button').forEach((b) => b.addEventListener('click', () => document.body.classList.add('drawer')));
$('drawer-shade').addEventListener('click', () => document.body.classList.remove('drawer'));
initMobile();
$('index-pill').addEventListener('click', () => showView('settings'));
$('login-form').addEventListener('submit', safe(async (e) => {
  e.preventDefault();
  await api('/api/login', { json: { token: $('login-token').value } });
  location.reload();
}));
safe(async () => {
  if (await showLockScreen()) return;
  showView(['#settings', '#vault'].includes(location.hash) ? location.hash.slice(1) : 'chat');
  pollIndex();
  initTracker();
  await firstSwarm();
  await firstMode();
  await firstRun();
})();
