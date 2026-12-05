// Интерфейс: заголовок из config.toml и счётчик через API сервера.
async function load() {
  const cfg = await (await fetch('/api/config')).json();
  document.getElementById('page-title').textContent = cfg.title;
  document.title = cfg.title;
  const c = await (await fetch('/api/counter')).json();
  document.getElementById('counter-value').textContent = c.value;
}
document.getElementById('add-button').addEventListener('click', async () => {
  const r = await (await fetch('/api/add', { method: 'POST' })).json();
  document.getElementById('counter-value').textContent = r.value;
});
load();
