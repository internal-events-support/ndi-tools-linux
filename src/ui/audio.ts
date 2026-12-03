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

  /** Sound from the receiver (planar). Starts or restarts the output at the source's rate. */
  push(a: ReceivedAudio): void {
    if (a.sampleRate !== this.rate) { void this.open(a.sampleRate); return; }
    if (!this.node) return;
    // A copy, handed over: the receiver's array is the page's.
    const data = new Float32Array(a.data);
    this.node.port.postMessage({ data, channels: a.channels, samples: a.samples }, [data.buffer]);
  }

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
      // Silent until it's known the chosen output is there.
      if (this.strict) this.missing = true;
      this.apply();
      await this.route();
      if (ctx.state !== 'running') await ctx.resume().catch(() => undefined);
    })().finally(() => { this.starting = null; });
    await this.starting;
  }

  private apply(): void {
    if (this.gain) this.gain.gain.value = this.muted || this.missing ? 0 : this.volume;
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
