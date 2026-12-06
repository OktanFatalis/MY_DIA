// Передаёт отсчёты микрофона в страницу блоками примерно по 40 мс.
class PcmTap extends AudioWorkletProcessor {
  constructor() { super(); this.block = new Float32Array(2048); this.filled = 0; }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (let i = 0; i < input.length; i++) {
      this.block[this.filled++] = input[i];
      if (this.filled === this.block.length) { this.port.postMessage(this.block.slice(0)); this.filled = 0; }
    }
    return true;
  }
}
registerProcessor('pcm-tap', PcmTap);
