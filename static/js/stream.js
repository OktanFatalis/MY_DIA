// Потоковые ответы ноды: строки JSON. Отмена — через AbortController.
async function stream(path, json, onEvent, signal) {
  const res = await fetch(path, { method: 'POST', headers: { 'x-mydia': '1', 'content-type': 'application/json' }, body: JSON.stringify(json), signal });
  if (!res.ok) {
    if (res.status === 423 && !window.recordingNow?.()) location.reload();
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || res.status + ' ' + res.statusText);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  for (;;) {
    const { done, value } = await reader.read();
    rest += decoder.decode(value || new Uint8Array(), { stream: !done });
    const lines = rest.split('\n');
    rest = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      if (event.t === 'error') throw new Error(event.error);
      if (event.t !== 'ping') onEvent(event);
      if (event.t === 'done') return event;
    }
    if (done) throw new Error('соединение прервалось');
  }
}
