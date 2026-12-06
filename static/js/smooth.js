// Ровный вывод ответа: текст проявляется с постоянной скоростью, перерисовывается только последний
// абзац, а прокрутка мягко следует за ним — экран не дёргается.
const stick = { on: true, touch: false, top: 0 };
const chatBox = () => $('chat-messages');
const nearBottom = () => chatBox().scrollHeight - chatBox().scrollTop - chatBox().clientHeight < 48;
const scrollDown = () => { stick.on = true; chatBox().scrollTop = chatBox().scrollHeight; };

/** Шаг мягкой прокрутки за ответом; пользователь, ушедший вверх, остаётся где был. */
function follow() {
  if (!stick.on) return;
  const box = chatBox(), gap = box.scrollHeight - box.clientHeight - box.scrollTop;
  if (gap > 0.5) box.scrollTop += Math.max(1, gap * 0.22);
}

/** Доезжает до конца, когда печать уже закончилась. */
function glide(frames = 40) {
  follow();
  const box = chatBox();
  if (frames && stick.on && box.scrollHeight - box.clientHeight - box.scrollTop > 1) requestAnimationFrame(() => glide(frames - 1));
}

function initStick() {
  const box = chatBox();
  box.addEventListener('wheel', (e) => { if (e.deltaY < 0) stick.on = false; }, { passive: true });
  box.addEventListener('touchstart', () => { stick.touch = true; stick.on = false; }, { passive: true });
  ['touchend', 'touchcancel'].forEach((t) => box.addEventListener(t, () => { stick.touch = false; stick.on = nearBottom(); }, { passive: true }));
  box.addEventListener('scroll', () => {
    if (!stick.touch) {
      if (nearBottom()) stick.on = true;
      else if (box.scrollTop < stick.top - 2) stick.on = false;
    }
    stick.top = box.scrollTop;
  }, { passive: true });
  // Картинка, догрузившись, меняет высоту ленты.
  box.addEventListener('load', () => { if (stick.on) scrollDown(); }, true);
}

/** Абзацы Markdown; пустые строки внутри блока кода не разрывают его. */
function splitBlocks(text) {
  const blocks = [];
  let current = [], fence = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('```')) fence = !fence;
    if (!fence && !line.trim()) { if (current.length) blocks.push(current.join('\n')); current = []; } else current.push(line);
  }
  if (current.length) blocks.push(current.join('\n'));
  return blocks;
}

/** Не разрезаем пару, из которой состоит эмодзи. */
const halfPair = (text, at) => { const code = text.charCodeAt(at - 1); return code >= 0xd800 && code <= 0xdbff; };

/** Потоковый показ ответа внутри body. */
function streamView(body) {
  let target = '', shown = 0, frame = 0, last = 0, painted = 0, done = null;
  const paint = () => {
    const blocks = splitBlocks(target.slice(0, shown));
    blocks.forEach((source, i) => {
      let node = body.children[i];
      if (!node) body.append(node = el('div', { class: 'chunk' }));
      if (node.source !== source) { node.source = source; node.replaceChildren(renderMarkdown(source, 'notes')); }
    });
    while (body.children.length > blocks.length) body.lastChild.remove();
  };
  const settle = () => {
    shown = target.length;
    paint();
    cancelAnimationFrame(frame);
    frame = 0;
    body.classList.remove('streaming');
    done?.();
    done = null;
  };
  const step = (now) => {
    const passed = Math.max(0, Math.min(100, now - last));
    last = now;
    const backlog = target.length - shown;
    if (backlog > 0) {
      // Чем больше накопилось, тем быстрее печатаем, но без скачков.
      shown = Math.min(target.length, shown + Math.max(1, Math.round(backlog * passed / 320)));
      if (halfPair(target, shown)) shown++;
      if (now - painted > 32 || shown === target.length) { painted = now; paint(); }
    }
    follow();
    if (done && shown >= target.length) return settle();
    frame = requestAnimationFrame(step);
  };
  const run = () => {
    body.classList.add('streaming');
    if (!frame) { last = performance.now(); frame = requestAnimationFrame(step); }
  };
  return {
    get text() { return target; },
    push(piece) { target += piece; run(); },
    reset() { target = ''; shown = 0; paint(); },
    /** Допечатывает окончательный текст. В скрытой вкладке кадров нет — показываем сразу. */
    finish(text) {
      if (!target.startsWith(text.slice(0, shown))) shown = Math.min(shown, text.length);
      target = text;
      return new Promise((resolve) => {
        done = resolve;
        if (document.hidden) return settle();
        run();
        setTimeout(() => { if (done === resolve) settle(); }, 2500);
      });
    },
    stop: settle,
  };
}
