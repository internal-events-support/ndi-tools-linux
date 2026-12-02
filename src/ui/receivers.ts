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
      f = { key, source, low, rx, buf: new ArrayBuffer(low ? 640 * 360 * 4 : 1920 * 1080 * 2), refs: 0, last: 0, stats: null, meters: [], web: null };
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
  pump(gl: VideoGL, now: number, onFrame?: (f: Feed, data: Uint8Array, w: number, h: number, format: 'UYVY' | 'BGRA' | 'BGRX') => void): void {
    for (const f of this.feeds.values()) {
      let r = f.rx.readInto!(f.buf);
      if (r && !r.bytes && r.needed) {
        f.buf = new ArrayBuffer(r.needed);
        r = f.rx.readInto!(f.buf);
      }
      if (r?.bytes) {
        const data = new Uint8Array(f.buf, 0, r.bytes);
        gl.upload(f.key, data, r.width, r.height, r.format);
        onFrame?.(f, data, r.width, r.height, r.format);
        f.last = now;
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
      if (f.web === null && f.stats.connected) f.web = f.rx.webControl?.() ?? '';
    }
  }

  dispose(gl?: VideoGL): void {
    for (const f of this.feeds.values()) { f.rx.destroy(); gl?.clear(f.key); }
    this.feeds.clear();
  }
}
