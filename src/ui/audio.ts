// Plays an NDI source's sound on one of this computer's outputs (by its name, since ids differ between windows).
import type { ReceivedAudio } from '@neriftafu/app-core/main/ndi';

export class AudioPlayer {
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private gain: GainNode | null = null;
  private rate = 0;
  private starting: Promise<void> | null = null;
  private sink = '';
  /** Only ever the chosen output: if it isn't there, silence rather than the speakers. */
  private strict = false;
  private missing = false;
  private volume = 1;
  private muted = false;
  /** Gain on top of the volume, in dB. */
  private gainDb = 0;
  /** Which of the source's channels go to the left and right: [left gains, right gains] by channel. */
  private matrix: [number[], number[]] | null = null;
  private latency = { start: 0.06, most: 0.25 };

  /** Sound from the receiver (planar). Starts or restarts the output at the source's rate. */
  push(a: ReceivedAudio): void {
    if (a.sampleRate !== this.rate) { void this.open(a.sampleRate); return; }
    if (!this.node) return;
    let data: Float32Array;
    if (this.matrix) {
      // Mixed down to left and right as the grid says.
      const n = a.samples;
      data = new Float32Array(n * 2);
      for (let o = 0; o < 2; o++) {
        const gains = this.matrix[o];
        for (let c = 0; c < a.channels && c < gains.length; c++) {
          const g = gains[c];
          if (!g) continue;
          const src = a.data.subarray(c * n, (c + 1) * n);
          for (let i = 0; i < n; i++) data[o * n + i] += src[i] * g;
        }
      }
      this.node.port.postMessage({ data, channels: 2, samples: n }, [data.buffer]);
      return;
    }
    // A copy, handed over: the receiver's array is the page's.
    data = new Float32Array(a.data);
    this.node.port.postMessage({ data, channels: a.channels, samples: a.samples }, [data.buffer]);
  }

  /**
   * Which source channels go to the left and right (`[left, right]`, each a list of channel numbers from 0), or null
   * for the first two as they are.
   */
  setMatrix(m: [number[], number[]] | null): void {
    this.matrix = m ? [Array.from({ length: 64 }, (_, c) => (m[0].includes(c) ? 1 : 0)), Array.from({ length: 64 }, (_, c) => (m[1].includes(c) ? 1 : 0))] : null;
  }

  /** How far behind the sound plays, in seconds: `start` waited for at first, `most` before dropping some. */
  setLatency(start: number, most: number): void {
    if (this.latency.start === start && this.latency.most === most) return;
    this.latency = { start, most };
    this.node?.port.postMessage({ latency: this.latency });
  }

  setGainDb(db: number): void { this.gainDb = db; this.apply(); }

  /** Starts again from silence, e.g. after switching source. */
  flush(): void { this.node?.port.postMessage({ flush: true }); }

  private async open(rate: number): Promise<void> {
    if (this.starting) return;
    this.rate = rate;
    this.starting = (async () => {
      await this.close();
      this.rate = rate;
      const ctx = new AudioContext({ sampleRate: rate, latencyHint: 'interactive' });
      await ctx.audioWorklet.addModule('worklets/player.js');
      const node = new AudioWorkletNode(ctx, 'nt-player', { numberOfInputs: 0, outputChannelCount: [2] });
      const gain = ctx.createGain();
      node.connect(gain).connect(ctx.destination);
      this.ctx = ctx;
      this.node = node;
      this.gain = gain;
      node.port.postMessage({ latency: this.latency });
      // Silent until it's known the chosen output is there.
      if (this.strict) this.missing = true;
      this.apply();
      await this.route();
      if (ctx.state !== 'running') await ctx.resume().catch(() => undefined);
    })().finally(() => { this.starting = null; });
    await this.starting;
  }

  private apply(): void {
    if (this.gain) this.gain.gain.value = this.muted || this.missing ? 0 : this.volume * Math.pow(10, this.gainDb / 20);
  }

  setVolume(v: number, muted: boolean): void { this.volume = v; this.muted = muted; this.apply(); }

  /**
   * Sends the sound to the output with this name ('' = the system's default). With `strict`, nothing is heard until
   * that output exists (the virtual microphone's sink must never fall back to the speakers).
   */
  async setOutput(label: string, strict = false): Promise<void> {
    this.sink = label;
    this.strict = strict;
    if (strict && !this.watching) {
      this.watching = true;
      navigator.mediaDevices.addEventListener('devicechange', () => void this.route());
    }
    await this.route();
  }
  private watching = false;

  private async route(): Promise<void> {
    const ctx = this.ctx as (AudioContext & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!ctx?.setSinkId) return;
    const devs = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const d = this.sink ? devs.find((x) => x.kind === 'audiooutput' && x.label === this.sink) : null;
    this.missing = this.strict && !d;
    this.apply();
    if (this.missing) return;
    await ctx.setSinkId(d ? d.deviceId : '').catch(() => undefined);
  }

  async close(): Promise<void> {
    const ctx = this.ctx;
    this.ctx = null;
    this.node = null;
    this.gain = null;
    this.rate = 0;
    if (ctx) await ctx.close().catch(() => undefined);
  }
}

/** This computer's sound outputs, by name. */
export async function outputs(): Promise<string[]> {
  const devs = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  return [...new Set(devs.filter((d) => d.kind === 'audiooutput' && d.label && !['default', 'communications'].includes(d.deviceId)).map((d) => d.label))];
}
