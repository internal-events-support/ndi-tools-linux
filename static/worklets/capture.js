// Collects sound for Screen Capture: blocks of 1024 samples, planar, posted to the page, which sends them to NDI.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.n = 1024;
    this.buf = null;
    this.at = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length) return true;
    const ch = Math.min(2, input.length);
    if (!this.buf || this.buf.length !== this.n * ch) { this.buf = new Float32Array(this.n * ch); this.at = 0; }
    const len = input[0].length;
    for (let i = 0; i < len; i++) {
      for (let c = 0; c < ch; c++) this.buf[c * this.n + this.at] = input[c][i];
      if (++this.at === this.n) {
        this.port.postMessage({ data: this.buf, channels: ch, samples: this.n, rate: sampleRate }, [this.buf.buffer]);
        this.buf = new Float32Array(this.n * ch);
        this.at = 0;
      }
    }
    return true;
  }
}
registerProcessor('nt-capture', Capture);
