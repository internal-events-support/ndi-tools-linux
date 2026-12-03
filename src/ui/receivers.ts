// NDI receivers for a window, shared: tiles showing the same source at the same quality use one receiver. Each frame
// is read straight into a buffer and handed to WebGL.
import type { Ndi, NdiReceiver, ReceiverStats } from '@neriftafu/app-core/main/ndi';
import { native } from './env';
import type { VideoGL } from './video';

export interface Feed {
  key: string;
  source: string;
  low: boolean;
  rx: NdiReceiver;
  buf: ArrayBuffer;
  refs: number;
  /** When the last frame arrived (performance.now()). */
  last: number;
  stats: ReceiverStats | null;
  /** Peak of each channel, held and falling, for meters. */
  meters: number[];
  /** The source's own settings page, once known. */
  web: string | null;
  /** Frames that came, and that NDI dropped, in the last second; and the counts before it. */
  got: number;
  drops: number;
  framesBefore: number;
  droppedBefore: number;
  /** Frames held back for a video delay, oldest first. */
  held?: Held[];
}
type FrameFmt = 'UYVY' | 'BGRA' | 'BGRX';
interface Held { t: number; data: Uint8Array; w: number; h: number; format: FrameFmt }
/** Buffers of held frames that have been shown, to use again. */
const spare: Uint8Array[] = [];

/**
 * How reliably the source's video and audio are coming in, 0–1 each, like NDI Studio Monitor's Connection Reliability
 * bars. Video: the share of the last second's frames that arrived rather than being dropped by NDI, falling away once
 * none have come for two seconds (a still picture may come only once a second). Audio: full while it keeps arriving,
 * falling away after half a second without.
 */
export function reliability(f: Feed | null): { video: number; audio: number } {
  const st = f?.stats;
  if (!st?.connected) return { video: 0, audio: 0 };
  const fade = (ageMs: number | undefined, from: number, to: number) => (ageMs === undefined || ageMs < 0 ? 0 : Math.max(0, Math.min(1, 1 - (ageMs - from) / (to - from))));
  const arrived = f!.got + f!.drops ? f!.got / (f!.got + f!.drops) : 1;
  const video = arrived * fade(st.videoAgeMs, 2000, 4000);
  const audio = st.channels ? fade(st.audioAgeMs, 500, 1500) : 0;
  return { video, audio };
}

let lib: Ndi | null | undefined;
export function ndi(): { ndi: Ndi | null; error: string } {
  if (lib === undefined) {
    const r = native.ndi();
    lib = r.ndi;
    if (!lib) return r;
  }
  return { ndi: lib, error: lib ? '' : 'NDI could not start' };
}

export class Feeds {
  private feeds = new Map<string, Feed>();
  constructor(private name: string) {}

  /** A feed of `source`; low = NDI's small proxy picture. Call release() when done with it. */
  get(source: string, low: boolean): Feed | null {
    const key = `${low ? 'L' : 'H'}|${source}`;
    let f = this.feeds.get(key);
    if (!f) {
      const n = ndi().ndi;
      if (!n) return null;
      const rx = new n.Receiver(source, { format: 'UYVY', audio: true, lowBandwidth: low, name: this.name });
      f = { key, source, low, rx, buf: new ArrayBuffer(low ? 640 * 360 * 4 : 1920 * 1080 * 2), refs: 0, last: 0, stats: null, meters: [], web: null, got: 0, drops: 0, framesBefore: 0, droppedBefore: 0 };
      this.feeds.set(key, f);
    }
    f.refs++;
    return f;
  }

  release(f: Feed | null, gl?: VideoGL): void {
    if (!f) return;
    if (--f.refs > 0) return;
    f.rx.destroy();
    this.feeds.delete(f.key);
    gl?.clear(f.key);
  }

  all(): Feed[] { return [...this.feeds.values()]; }

  /**
   * Reads new frames into the WebGL slots (slot = feed key), and the meters. Call every frame. `onFrame` sees each
   * new frame too (Webcam Input writes it to the virtual camera).
   */
  pump(gl: VideoGL, now: number, onFrame?: (f: Feed, data: Uint8Array, w: number, h: number, format: FrameFmt) => void, delayMs = 0): void {
    for (const f of this.feeds.values()) {
      let r = f.rx.readInto!(f.buf);
      if (r && !r.bytes && r.needed) {
        f.buf = new ArrayBuffer(r.needed);
        r = f.rx.readInto!(f.buf);
      }
      if (r?.bytes) {
        const data = new Uint8Array(f.buf, 0, r.bytes);
        f.last = now;
        if (delayMs > 0) {
          // Held back: a copy waits until it's due.
          let copy = spare.findIndex((b) => b.length === r!.bytes);
          const buf = copy >= 0 ? spare.splice(copy, 1)[0] : new Uint8Array(r.bytes);
          buf.set(data);
          (f.held ??= []).push({ t: now, data: buf, w: r.width, h: r.height, format: r.format });
        } else {
          gl.upload(f.key, data, r.width, r.height, r.format);
          onFrame?.(f, data, r.width, r.height, r.format);
        }
      }
      if (f.held?.length) {
        // The newest frame that's due; older due ones are passed over. With the delay off, what's held goes at once.
        let due: Held | null = null;
        while (f.held.length && (delayMs <= 0 || now - f.held[0].t >= delayMs)) {
          if (due) spare.push(due.data);
          due = f.held.shift()!;
        }
        if (due) {
          gl.upload(f.key, due.data, due.w, due.h, due.format);
          onFrame?.(f, due.data, due.w, due.h, due.format);
          spare.push(due.data);
          if (spare.length > 8) spare.splice(0, spare.length - 8);
        }
      }
      const lv = f.rx.levels?.() ?? [];
      // Peak hold that falls about 20 dB a second.
      f.meters = lv.map((v, i) => Math.max(v, (f.meters[i] ?? 0) * 0.94));
    }
  }

  /** Stats for every feed, about once a second. */
  refreshStats(): void {
    for (const f of this.feeds.values()) {
      f.stats = f.rx.stats();
      const dropped = f.stats.dropped ?? 0;
      f.drops = Math.max(0, dropped - f.droppedBefore);
      f.droppedBefore = dropped;
      f.got = Math.max(0, f.stats.frames - f.framesBefore);
      f.framesBefore = f.stats.frames;
      if (f.web === null && f.stats.connected) f.web = f.rx.webControl?.() ?? '';
    }
  }

  dispose(gl?: VideoGL): void {
    for (const f of this.feeds.values()) { f.rx.destroy(); gl?.clear(f.key); }
    this.feeds.clear();
  }
}
