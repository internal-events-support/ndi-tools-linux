// Plays NDI sound: blocks of planar samples come in from the page and go out as they're asked for, through a ring
// buffer. It waits for `start` of sound before starting (and again after running dry), and drops the oldest sound when
// more than `most` has built up, so it stays as close behind as asked: a few tens of milliseconds, or a set delay to
// stay with a delayed picture.
class Player extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = sampleRate * 3; // up to a two-second delay, and room over
    this.ring = [new Float32Array(this.size), new Float32Array(this.size)];
    this.read = 0;
    this.write = 0;
    this.count = 0;
    this.waiting = true;
    this.start = Math.round(sampleRate * 0.06);
    this.most = Math.round(sampleRate * 0.25);
    this.port.onmessage = (e) => {
      const { data, channels, samples } = e.data;
      if (e.data.flush) { this.count = 0; this.read = this.write; this.waiting = true; return; }
      if (e.data.latency) {
        // How far behind, in seconds: what's waited for before starting, and most kept before dropping.
        this.start = Math.round(sampleRate * e.data.latency.start);
        this.most = Math.round(sampleRate * e.data.latency.most);
        this.count = 0; this.read = this.write; this.waiting = true;
        return;
      }
      for (let i = 0; i < samples; i++) {
        const l = data[i];
        const r = channels > 1 ? data[samples + i] : l;
        this.ring[0][this.write] = l;
        this.ring[1][this.write] = r;
        this.write = (this.write + 1) % this.size;
      }
      this.count = Math.min(this.size, this.count + samples);
      if (this.count > this.most) {
        const drop = this.count - this.start;
        this.read = (this.read + drop) % this.size;
        this.count -= drop;
      }
      if (this.waiting && this.count >= this.start) this.waiting = false;
    };
  }
  process(_inputs, outputs) {
    const out = outputs[0];
    const n = out[0].length;
    if (this.waiting || this.count < n) {
      this.waiting = true;
      for (const ch of out) ch.fill(0);
      return true;
    }
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < out.length; c++) out[c][i] = this.ring[c < 2 ? c : 1][this.read];
      this.read = (this.read + 1) % this.size;
    }
    this.count -= n;
    return true;
  }
}
registerProcessor('nt-player', Player);
