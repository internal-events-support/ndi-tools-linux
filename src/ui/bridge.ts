// Bridge: NDI sources between two copies of NDI Tools for Linux over the internet or between networks, like NDI
// Bridge (but only with another NDI Tools for Linux: NDI's own protocol isn't open). One side hosts (listens on a port
// that's reachable, forwarded on its router if need be), the other joins it with the same key. Each side chooses which
// of its sources to share; the other side picks which of those it wants, and gets each as an NDI source of its own.
//
// Pictures go as H.264 (VP8 where there's no H.264), sound as Opus, encrypted (bridge-net.ts). Only sources the other
// side has turned on are sent. When the line can't keep up, pictures are dropped until the next key frame.
import { button, h, popup, segmented, textField, toggle, type Child } from '@neriftafu/app-core/ui/kit';
import type { NdiReceiver, NdiSender } from '@neriftafu/app-core/main/ndi';
import { frame, onSources, sources, splitName, toast, toolState, windowTitle } from './common';
import { native, nt, type Peer } from './env';
import { ndi } from './receivers';

const T = { HELLO: 1, LIST: 2, SUB: 3, VIDEO: 4, AUDIO: 5, VCONFIG: 6, KEYREQ: 7, PING: 8, PONG: 9 } as const;
const BUFFERS = [
  { value: '50', label: '50 ms' },
  { value: '100', label: '100 ms' },
  { value: '200', label: '200 ms' },
  { value: '500', label: '0.5 s' },
  { value: '1000', label: '1 s' },
  { value: '2000', label: '2 s' },
];
const QUALITY = [
  { value: '3', label: 'Low: 3 Mb/s' },
  { value: '8', label: 'Medium: 8 Mb/s' },
  { value: '15', label: 'High: 15 Mb/s' },
  { value: '30', label: 'Very high: 30 Mb/s' },
];

interface State {
  mode: 'host' | 'join';
  port: number;
  key: string;
  address: string;
  /** This computer's sources shared (full names). */
  shared: string[];
  /** Sources from the other side wanted here, as "MACHINE|full name". */
  wanted: string[];
  quality: string;
  /** Milliseconds pictures and sound from the other side are held back, to ride out the line's jitter and pauses. */
  buffer: string;
  /** Running when the window was last closed: runs again when it opens. */
  running: boolean;
}
const { state: s, save } = await toolState<State>({ mode: 'host', port: 5990, key: '', address: '', shared: [], wanted: [], quality: '8', buffer: '500', running: false });
document.title = windowTitle;
const lib = ndi();
const ME = native.bridge.hostname();
const enc = new TextEncoder(), dec = new TextDecoder();

const f = frame('Bridge');
const scroll = h('div.s-scroll');
f.body.append(h('div.page', h('div.s-content', scroll)));
const row = (label: Child, ctrl: Child | Child[], note: Child = '') => h('div.s-row', h('div.s-label', h('div', label, note ? h('div.s-cap', note) : null)), h('div.s-ctrl', ...(Array.isArray(ctrl) ? ctrl : [ctrl])));
const section = (t: string, rows: (HTMLElement | null)[], sub: Child = '') => h('section.s-section', h('div.s-head', h('h2', t), sub ? h('p', sub) : null), h('div.s-group', ...rows.filter(Boolean) as HTMLElement[]));

// ---- binary messages: a name, then numbers, then data --------------------------------------------------------------------
function pack(name: string, nums: number[], data: Uint8Array): Uint8Array {
  const n = enc.encode(name);
  const out = new Uint8Array(2 + n.length + nums.length * 8 + data.length);
  const v = new DataView(out.buffer);
  v.setUint16(0, n.length);
  out.set(n, 2);
  nums.forEach((x, i) => v.setFloat64(2 + n.length + i * 8, x));
  out.set(data, 2 + n.length + nums.length * 8);
  return out;
}
function unpack(b: Uint8Array, count: number): { name: string; nums: number[]; data: Uint8Array } {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const len = v.getUint16(0);
  const name = dec.decode(b.subarray(2, 2 + len));
  const nums = Array.from({ length: count }, (_, i) => v.getFloat64(2 + len + i * 8));
  return { name, nums, data: b.subarray(2 + len + count * 8) };
}

// ---- links: a connection to another bridge ---------------------------------------------------------------------------------
interface Link {
  peer: Peer;
  machine: string;
  open: boolean;
  /** What the other side shares. */
  remote: string[];
  /** Received here, by the other side's full source name. */
  incoming: Map<string, Incoming>;
  bytesIn: number;
  bytesOut: number;
  rateIn: number;
  rateOut: number;
  /** Pictures are being dropped until a key frame, as the line couldn't keep up. */
  behind: boolean;
  // Congestion: a ping's round trip against the shortest seen. A longer one means data is queuing somewhere.
  rtt: number;
  minRtt: number;
  minRttNext: number;
  minRttSince: number;
  /** What the other side says it receives, bits a second. */
  delivered: number;
  /** Queuing: pictures stop until it clears. */
  congested: boolean;
  /** What pictures to this side may use, bits a second (Infinity: no limit found). */
  allowance: number;
  clearSince: number;
  /** When anything last came from the other side. */
  heard: number;
}
const links = new Set<Link>();
/** What bridge-net says when the keys differ. */
const KEY_REFUSED = 'The key doesn’t match';
let server: { stop(): void } | null = null;
let joinLink: Link | null = null;
let retry = 0;
let status = '';
let error = '';

function attach(peer: Peer): Link {
  const link: Link = { peer, machine: '', open: false, remote: [], incoming: new Map(), bytesIn: 0, bytesOut: 0, rateIn: 0, rateOut: 0, behind: false,
    rtt: 0, minRtt: Infinity, minRttNext: Infinity, minRttSince: 0, delivered: 0, congested: false, allowance: Infinity, clearSince: 0, heard: performance.now() };
  links.add(link);
  peer.onOpen = () => {
    link.open = true;
    peer.sendJson(T.HELLO, { machine: ME, version: nt.version });
    sendList(link);
  };
  peer.onMessage = (type, payload) => { link.bytesIn += payload.length + 21; link.heard = performance.now(); onMessage(link, type, payload); };
  peer.onClose = (reason) => {
    links.delete(link);
    for (const inc of link.incoming.values()) inc.close();
    for (const out of outgoing.values()) out.subscribers.delete(link);
    if (link === joinLink) {
      joinLink = null;
      error = reason;
      // Joining again in a while, while it's meant to be running.
      if (reason === KEY_REFUSED) {
        // Trying again can't help: it stops until the key is put right.
        error = `${reason}: check it’s the same on both sides`;
        s.running = false;
        save();
      } else if (s.running && s.mode === 'join') { clearTimeout(retry); retry = window.setTimeout(startJoin, 5000); error = `${reason}. Trying again in a few seconds`; }
    } else if (link.machine) nt.log('info', `${link.machine} left: ${reason}`);
    else if (reason === KEY_REFUSED) nt.log('warn', `Bridge: ${link.peer.address()} tried to join with another key`);
    render();
  };
  return link;
}

function sendList(link: Link): void {
  if (link.open) link.peer.sendJson(T.LIST, { sources: s.shared });
}

function onMessage(link: Link, type: number, payload: Uint8Array): void {
  switch (type) {
    case T.HELLO: {
      const m = JSON.parse(dec.decode(payload)) as { machine: string };
      link.machine = String(m.machine || 'Other').slice(0, 64);
      if (link !== joinLink) nt.log('info', `${link.machine} joined from ${link.peer.address()}`);
      error = '';
      render();
      break;
    }
    case T.LIST: {
      link.remote = ((JSON.parse(dec.decode(payload)) as { sources: string[] }).sources ?? []).filter((x) => typeof x === 'string').slice(0, 100);
      // Wanted ones it shares: asked for. Ones it stopped sharing: their NDI sources go.
      for (const name of link.remote) if (s.wanted.includes(`${link.machine}|${name}`)) subscribe(link, name, true);
      for (const [name, inc] of link.incoming) if (!link.remote.includes(name)) { inc.close(); link.incoming.delete(name); }
      render();
      break;
    }
    case T.SUB: {
      const m = JSON.parse(dec.decode(payload)) as { source: string; on: boolean };
      if (!s.shared.includes(m.source)) return;
      const out = m.on ? share(m.source) : outgoing.get(m.source);
      if (!out) return;
      if (m.on) { out.subscribers.add(link); out.needKey = true; out.sendConfig(link); } else { out.subscribers.delete(link); if (!out.subscribers.size) { out.close(); outgoing.delete(m.source); } }
      render();
      break;
    }
    case T.VCONFIG: {
      const m = JSON.parse(dec.decode(payload)) as { source: string; codec: string; width: number; height: number };
      link.incoming.get(m.source)?.configure(m.codec, m.width, m.height);
      break;
    }
    case T.VIDEO: {
      const { name, nums, data } = unpack(payload, 4);
      link.incoming.get(name)?.video(data, nums[0] === 1, nums[1], nums[2], nums[3]);
      break;
    }
    case T.AUDIO: {
      const { name, nums, data } = unpack(payload, 3);
      link.incoming.get(name)?.audio(data, nums[0], nums[1], nums[2]);
      break;
    }
    case T.PING: {
      // Echoed straight back, with what this side receives.
      const m = JSON.parse(dec.decode(payload)) as { t: number };
      link.peer.sendJson(T.PONG, { t: m.t, rx: link.rateIn });
      break;
    }
    case T.PONG: {
      const m = JSON.parse(dec.decode(payload)) as { t: number; rx: number };
      onPong(link, performance.now() - m.t, m.rx);
      break;
    }
    case T.KEYREQ: {
      const m = JSON.parse(dec.decode(payload)) as { source: string };
      const out = outgoing.get(m.source);
      if (out) out.needKey = true;
      break;
    }
  }
}

// ---- congestion: queuing on the way shows as a longer round trip; pictures then stop and their rate comes down ---------------
const QUEUING = 250, CLEAR = 80;
function onPong(l: Link, rtt: number, delivered: number): void {
  const now = performance.now();
  l.rtt = rtt;
  l.delivered = delivered;
  l.minRtt = Math.min(l.minRtt, rtt);
  l.minRttNext = Math.min(l.minRttNext, rtt);
  // The shortest round trip of the last 30 s, so a route that has become longer for good is followed.
  if (now - l.minRttSince > 30_000) { if (l.minRttNext < Infinity) l.minRtt = l.minRttNext; l.minRttNext = Infinity; l.minRttSince = now; }
  const queuing = rtt - l.minRtt;
  if (queuing > QUEUING) {
    if (!l.congested) {
      // What gets through now, less a margin and the sound, shared by the pictures going to that side.
      const pictures = [...outgoing.values()].filter((o) => o.subscribers.has(l)).length || 1;
      const audio = 64_000 * pictures;
      l.allowance = Math.max(150_000, (Math.max(delivered, 200_000) * 0.7 - audio) / pictures);
      nt.log('warn', `Bridge: the line to ${l.machine} can't keep up; pictures at ${(l.allowance / 1e6).toFixed(1)} Mb/s`);
    }
    l.congested = true;
    l.behind = true;
    l.clearSince = now;
  } else if (queuing < CLEAR) {
    if (l.congested) { l.congested = false; l.clearSince = now; for (const o of outgoing.values()) if (o.subscribers.has(l)) o.needKey = true; }
    // Clear for a while: a little more allowed, a step at a time.
    else if (l.allowance < Infinity && now - l.clearSince > 3000) { l.allowance *= 1.2; l.clearSince = now; if (l.allowance > 100e6) l.allowance = Infinity; }
  }
  for (const o of outgoing.values()) o.retune();
}
const SILENT = 20_000;
setInterval(() => {
  const now = performance.now();
  for (const l of [...links]) {
    if (!l.open) continue;
    // Nothing for a long while: the line is gone, even if TCP hasn't noticed yet. Joining tries again.
    if (now - l.heard > SILENT) { l.peer.close(`No answer from ${l.machine || 'the other side'} for ${SILENT / 1000} s`); continue; }
    l.peer.sendJson(T.PING, { t: now });
  }
}, 250);

function subscribe(link: Link, name: string, on: boolean): void {
  if (on && !link.incoming.has(name)) link.incoming.set(name, new Incoming(link, name));
  if (!on) { link.incoming.get(name)?.close(); link.incoming.delete(name); }
  link.peer.sendJson(T.SUB, { source: name, on });
}

// ---- sending: a shared source, encoded once for everyone who wants it -------------------------------------------------------
const outgoing = new Map<string, Outgoing>();
function share(name: string): Outgoing | null {
  let out = outgoing.get(name);
  if (!out && lib.ndi) { out = new Outgoing(name); outgoing.set(name, out); }
  return out ?? null;
}

let videoCodec = 'avc1.640028';
void VideoEncoder.isConfigSupported({ codec: videoCodec, width: 1920, height: 1080, avc: { format: 'annexb' } }).then((r) => { if (!r.supported) videoCodec = 'vp8'; });

class Outgoing {
  subscribers = new Set<Link>();
  needKey = true;
  private rx: NdiReceiver;
  private buf = new ArrayBuffer(1920 * 1080 * 4);
  private venc: VideoEncoder | null = null;
  private aenc: AudioEncoder | null = null;
  private w = 0; private h = 0; private fpsN = 30; private fpsD = 1;
  private aRate = 0; private aCh = 0;
  private lastKey = 0;
  private timer: number;
  constructor(public name: string) {
    this.rx = new lib.ndi!.Receiver(name, { format: 'BGRA', audio: true, name: 'Bridge' });
    this.timer = window.setInterval(() => this.pump(), 5);
  }
  sendConfig(link?: Link): void {
    if (!this.w) return;
    const m = { source: this.name, codec: videoCodec, width: this.w, height: this.h };
    for (const l of link ? [link] : this.subscribers) l.peer.sendJson(T.VCONFIG, m);
  }
  private rate = 0;
  private bitrate(): number {
    // The chosen rate is for 1080p30; smaller or slower pictures get less. No more than the slowest line allows.
    const base = Number(s.quality) * 1e6;
    const wanted = Math.round(base * Math.min(2, Math.max(0.15, (this.w * this.h * (this.fpsN / this.fpsD)) / (1920 * 1080 * 30))));
    const allowed = Math.min(...[...this.subscribers].map((l) => l.allowance));
    return Math.round(Math.min(wanted, allowed));
  }
  /** The encoder's rate again, when the lines allow a rather different one. */
  retune(): void {
    if (!this.venc || this.venc.state !== 'configured') return;
    const b = this.bitrate();
    if (Math.abs(b - this.rate) / this.rate < 0.2) return;
    this.configureVideo();
  }
  private configureVideo(): void {
    this.rate = this.bitrate();
    this.venc!.configure({ codec: videoCodec, width: this.w, height: this.h, bitrate: this.rate, framerate: this.fpsN / this.fpsD, latencyMode: 'realtime', hardwareAcceleration: 'no-preference', ...(videoCodec.startsWith('avc') ? { avc: { format: 'annexb' } } : {}) });
    this.needKey = true;
  }
  private openVideo(w: number, h: number): void {
    this.venc?.close();
    this.w = w; this.h = h;
    this.venc = new VideoEncoder({
      output: (chunk) => {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        const key = chunk.type === 'key';
        const msg = pack(this.name, [key ? 1 : 0, chunk.timestamp, this.fpsN, this.fpsD], data);
        for (const l of this.subscribers) {
          // Queuing on the way: no pictures until it clears, then from a key frame, so what's shown is never broken.
          if (l.congested || l.peer.buffered() > 2_000_000) { l.behind = true; continue; }
          if (l.behind && !key) { this.needKey = true; continue; }
          l.behind = false;
          l.peer.send(T.VIDEO, msg);
          l.bytesOut += msg.length;
        }
      },
      error: (e) => { nt.log('warn', `Bridge: encoding ${this.name}: ${e.message}`); this.venc = null; this.w = 0; },
    });
    this.configureVideo();
    this.sendConfig();
  }
  private openAudio(rate: number, ch: number): void {
    this.aenc?.close();
    this.aRate = rate; this.aCh = ch;
    this.aenc = new AudioEncoder({
      output: (chunk) => {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        const msg = pack(this.name, [chunk.timestamp, this.aRate, this.aCh], data);
        for (const l of this.subscribers) { if (l.peer.buffered() < 8_000_000) { l.peer.send(T.AUDIO, msg); l.bytesOut += msg.length; } }
      },
      error: (e) => { nt.log('warn', `Bridge: sound of ${this.name}: ${e.message}`); this.aenc = null; this.aRate = 0; },
    });
    this.aenc.configure({ codec: 'opus', sampleRate: rate, numberOfChannels: ch, bitrate: 64_000 * Math.min(ch, 8) });
  }
  private pump(): void {
    if (!this.subscribers.size) return;
    let r = this.rx.readInto!(this.buf);
    if (r && !r.bytes && r.needed) { this.buf = new ArrayBuffer(r.needed); r = this.rx.readInto!(this.buf); }
    if (r?.bytes) {
      const st = this.rx.stats();
      if (st.frameRate) { this.fpsN = Math.round(st.frameRate * 1000); this.fpsD = 1000; }
      if (!this.venc || r.width !== this.w || r.height !== this.h) this.openVideo(r.width, r.height);
      // An encoder that can't keep up is given fewer frames rather than a growing queue.
      if (this.venc && this.venc.encodeQueueSize < 3) {
        const now = performance.now();
        const key = this.needKey || now - this.lastKey > 2000;
        const vf = new VideoFrame(new Uint8Array(this.buf, 0, r.bytes), { format: r.format === 'UYVY' ? 'BGRX' : r.format, codedWidth: r.width, codedHeight: r.height, timestamp: Math.round(now * 1000) });
        this.venc.encode(vf, { keyFrame: key });
        vf.close();
        if (key) { this.needKey = false; this.lastKey = now; }
      }
    }
    for (let a = this.rx.readAudio?.(); a; a = null) {
      if (![8000, 12000, 16000, 24000, 48000].includes(a.sampleRate)) continue;
      if (!this.aenc || a.sampleRate !== this.aRate || a.channels !== this.aCh) this.openAudio(a.sampleRate, Math.min(a.channels, 8));
      const ch = Math.min(a.channels, 8);
      const data = new Float32Array(a.data.subarray(0, a.samples * ch));
      const ad = new AudioData({ format: 'f32-planar', sampleRate: a.sampleRate, numberOfFrames: a.samples, numberOfChannels: ch, timestamp: Math.round(performance.now() * 1000), data });
      this.aenc?.encode(ad);
      ad.close();
    }
  }
  close(): void {
    clearInterval(this.timer);
    try { this.venc?.close(); } catch { /* closed */ }
    try { this.aenc?.close(); } catch { /* closed */ }
    this.rx.destroy();
  }
}

// ---- receiving: the other side's source, as an NDI source here ------------------------------------------------------------
/** What the other side's source is called here: "WINTEST - Camera 1". */
const localName = (machine: string, full: string) => `${machine} - ${splitName(full).name}`;
const mine = new Set<string>();

class Incoming {
  sender: NdiSender | null = null;
  private vdec: VideoDecoder | null = null;
  private adec: AudioDecoder | null = null;
  private waitKey = true;
  private askedKey = 0;
  private aRate = 0; private aCh = 0;
  frames = 0;
  private timer: number;
  constructor(private link: Link, public name: string) {
    const n = localName(link.machine, name);
    mine.add(n);
    try { this.sender = new lib.ndi!.Sender(n, { idleMs: 0 }); } catch (e) { toast((e as Error).message, 'bad'); }
    this.timer = window.setInterval(() => this.play(), 2);
  }

  // ---- the playout buffer: pictures and sound wait (still compressed) until their time, so the line's jitter and
  // pauses (TCP sending something again) don't reach the picture. Their time is the sender's own timestamp, moved onto
  // this computer's clock by the smallest delay seen, plus the buffer chosen.
  private queue: { at: number; run: () => void }[] = [];
  private offset = Infinity;
  private offsetNext = Infinity;
  private offsetSince = 0;
  private hold(tsUs: number, run: () => void): void {
    const now = performance.now();
    const off = now - tsUs / 1000;
    if (off < this.offset) this.offset = off;
    if (off < this.offsetNext) this.offsetNext = off;
    // Every 10 s, the smallest delay since then: a path that has become slower for good is followed.
    if (now - this.offsetSince > 10_000) { if (this.offsetNext < Infinity) this.offset = this.offsetNext; this.offsetNext = Infinity; this.offsetSince = now; }
    this.queue.push({ at: tsUs / 1000 + this.offset + Number(s.buffer), run });
  }
  private play(): void {
    const now = performance.now();
    while (this.queue.length && this.queue[0].at <= now) this.queue.shift()!.run();
  }
  private cfg: { codec: string; w: number; h: number } | null = null;
  /** Frames being copied out, a few at a time, each into its own buffer. */
  private bufs: Uint8Array[] = [];
  private next = 0;
  configure(codec: string, w: number, h: number): void {
    this.cfg = { codec, w, h };
    try { this.vdec?.close(); } catch { /* closed */ }
    this.vdec = new VideoDecoder({
      output: (vf) => {
        // The visible picture: H.264 pads the coded size to whole blocks (1080 is coded as 1088).
        const rect = vf.visibleRect ?? { x: 0, y: 0, width: vf.codedWidth, height: vf.codedHeight };
        const fw = rect.width, fh = rect.height;
        const i = this.next++ % 3;
        if (this.bufs[i]?.length !== fw * fh * 4) this.bufs[i] = new Uint8Array(fw * fh * 4);
        const buf = this.bufs[i];
        void vf.copyTo(buf, { format: 'BGRX', rect: { x: rect.x, y: rect.y, width: fw, height: fh } }).then(() => {
          vf.close();
          this.sender?.sendVideo(buf, fw, fh, 'BGRX', 0, this.fpsN, this.fpsD);
          this.frames++;
        }, () => vf.close());
      },
      // A frame that won't decode: the decoder starts again from the next key frame.
      error: (e) => {
        nt.log('warn', `Bridge: showing ${this.name}: ${e.message}; starting again from the next key frame`);
        this.vdec = null;
        const c = this.cfg;
        if (c) setTimeout(() => { if (this.sender) { this.configure(c.codec, c.w, c.h); this.askKey(); } }, 100);
      },
    });
    this.vdec.configure({ codec, codedWidth: w, codedHeight: h, optimizeForLatency: true, hardwareAcceleration: 'no-preference' });
    this.waitKey = true;
  }
  private fpsN = 30000; private fpsD = 1000;
  private askKey(): void {
    const now = performance.now();
    if (now - this.askedKey < 1000) return;
    this.askedKey = now;
    this.link.peer.sendJson(T.KEYREQ, { source: this.name });
  }
  video(data: Uint8Array, key: boolean, ts: number, fpsN: number, fpsD: number): void {
    // A copy: the message's bytes aren't ours to keep while it waits.
    const bytes = new Uint8Array(data);
    this.hold(ts, () => {
      this.fpsN = fpsN; this.fpsD = fpsD;
      if (!this.vdec || this.vdec.state !== 'configured') { this.askKey(); return; }
      if (this.waitKey && !key) { this.askKey(); return; }
      this.waitKey = false;
      if (this.vdec.decodeQueueSize > 6) { this.waitKey = true; this.askKey(); return; }
      this.vdec.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: ts, data: bytes }));
    });
  }
  audio(data: Uint8Array, ts: number, rate: number, ch: number): void {
    if (!this.adec || rate !== this.aRate || ch !== this.aCh) {
      this.adec?.close();
      this.aRate = rate; this.aCh = ch;
      this.adec = new AudioDecoder({
        output: (ad) => {
          const n = ad.numberOfFrames, c = ad.numberOfChannels;
          const planar = new Float32Array(n * c);
          for (let i = 0; i < c; i++) ad.copyTo(planar.subarray(i * n, (i + 1) * n), { planeIndex: i, format: 'f32-planar' });
          this.sender?.sendAudio(planar, ad.sampleRate, c, n);
          ad.close();
        },
        error: () => { this.adec = null; this.aRate = 0; },
      });
      this.adec.configure({ codec: 'opus', sampleRate: rate, numberOfChannels: ch });
    }
    const bytes = new Uint8Array(data);
    const dec = this.adec;
    this.hold(ts, () => { if (dec.state === 'configured') dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: ts, data: bytes })); });
  }
  close(): void {
    clearInterval(this.timer);
    this.queue = [];
    try { this.vdec?.close(); } catch { /* closed */ }
    try { this.adec?.close(); } catch { /* closed */ }
    this.sender?.destroy();
    this.sender = null;
  }
}

// ---- running ------------------------------------------------------------------------------------------------------------
async function startHost(): Promise<void> {
  if (s.key.length < 8) { toast('The key is at least 8 characters', 'bad'); return; }
  try {
    server = await native.bridge.host(s.port, s.key, (p) => attach(p));
    s.running = true; save();
    status = `Hosting on port ${s.port}`;
    error = '';
    nt.log('info', `Bridge hosting on port ${s.port}`);
  } catch (e) { error = (e as Error).message; s.running = false; save(); }
  render();
}
function startJoin(): void {
  if (!s.address.trim()) { toast('Enter the host’s address', 'bad'); return; }
  if (s.key.length < 8) { toast('The key is at least 8 characters', 'bad'); return; }
  clearTimeout(retry);
  s.running = true; save();
  status = `Joining ${s.address}…`;
  joinLink = attach(native.bridge.join(s.address.trim(), s.port, s.key));
  const opened = joinLink.peer.onOpen;
  joinLink.peer.onOpen = () => { opened(); status = `Joined ${s.address}`; error = ''; render(); };
  render();
}
function stop(): void {
  clearTimeout(retry);
  s.running = false; save();
  server?.stop(); server = null;
  for (const l of [...links]) l.peer.close('Stopped');
  joinLink = null;
  for (const o of outgoing.values()) o.close();
  outgoing.clear();
  status = '';
  render();
}

// ---- the page ------------------------------------------------------------------------------------------------------------
function render(): void {
  const running = s.running && (!!server || !!joinLink || s.mode === 'join');
  const modeSeg = segmented([{ value: 'host', label: 'Host' }, { value: 'join', label: 'Join' }], s.mode, (v) => { if (running) stop(); s.mode = v as State['mode']; save(); render(); }, 'sm');
  const keyFld = textField(s.key, (v) => { s.key = v; save(); }, { placeholder: 'At least 8 characters', cls: 's-field', type: 'password' });
  const portFld = textField(String(s.port), (v) => { const p = Math.round(Number(v)); if (p >= 1024 && p <= 65535) { s.port = p; save(); } else { toast('The port is 1024 to 65535', 'bad'); render(); } }, { cls: 's-field num' });
  const addrFld = textField(s.address, (v) => { s.address = v.trim(); save(); }, { placeholder: 'e.g. studio.example.com or 203.0.113.5', cls: 's-field' });
  [keyFld, portFld, addrFld].forEach((x) => ((x.el as HTMLInputElement).disabled = running));
  const go = button(running ? (s.mode === 'host' ? 'Stop hosting' : 'Leave') : s.mode === 'host' ? 'Start hosting' : 'Join', () => (running ? stop() : s.mode === 'host' ? void startHost() : startJoin()), running ? 'go on' : 'go primary');
  go.style.width = '160px';

  const linkRows = [...links].filter((l) => l.open).map((l) => row(h('span', l.machine || 'Connecting…', h('span.s-dim', `  ${l.peer.address()}`)), h('span.s-dim', performance.now() - l.heard > 3000 ? h('span.s-warn', `No answer for ${Math.round((performance.now() - l.heard) / 1000)} s`) : `↑ ${(l.rateOut / 1e6).toFixed(1)}  ↓ ${(l.rateIn / 1e6).toFixed(1)} Mb/s  ·  ${Math.round(l.rtt)} ms${l.congested ? '  ·  line too slow, pictures paused' : l.allowance < Infinity ? `  ·  pictures kept to ${(l.allowance / 1e6).toFixed(1)} Mb/s` : ''}`)));

  // This computer's sources (not the ones a bridge made here).
  const local = sources().map((x) => x.name).filter((n) => !mine.has(splitName(n).name));
  const shareRows = [...new Set([...local, ...s.shared])].sort().map((n) => {
    const out = outgoing.get(n);
    return row(h('span', splitName(n).name, h('span.s-dim', `  ${splitName(n).machine}`)), toggle(s.shared.includes(n), (v) => {
      s.shared = v ? [...s.shared, n] : s.shared.filter((x) => x !== n);
      save();
      if (!v) { outgoing.get(n)?.close(); outgoing.delete(n); }
      for (const l of links) sendList(l);
      render();
    }, { cls: 's-switch' }).el, out?.subscribers.size ? `Sent to ${[...out.subscribers].map((l) => l.machine).join(', ')}` : local.includes(n) ? '' : 'Not found now');
  });

  const remoteSections = [...links].filter((l) => l.open && l.machine).map((l) => section(`From ${l.machine}`, l.remote.length ? l.remote.map((n) => {
    const id = `${l.machine}|${n}`;
    const inc = l.incoming.get(n);
    return row(splitName(n).name, toggle(s.wanted.includes(id), (v) => {
      s.wanted = v ? [...s.wanted, id] : s.wanted.filter((x) => x !== id);
      save();
      subscribe(l, n, v);
      render();
    }, { cls: 's-switch' }).el, inc ? `Here as “${localName(l.machine, n)}”` : '');
  }) : [row(h('span.s-dim', 'It shares nothing yet'), '')], 'Turn on the ones you want here; each becomes an NDI source on this computer.'));

  scroll.replaceChildren(h('div.s-pane',
    section('Connection', [
      row('This computer', modeSeg.el, s.mode === 'host' ? 'Waits for another NDI Tools for Linux to join it' : 'Joins another NDI Tools for Linux that’s hosting'),
      s.mode === 'join' ? row('Host’s address', addrFld.el) : null,
      row('Port', portFld.el, s.mode === 'host' ? 'TCP. From outside this network, it has to be forwarded to this computer on the router' : ''),
      row('Key', keyFld.el, 'The same on both sides. Everything is encrypted with it'),
      row(error ? h('span.s-warn', error) : status || 'Not running', go),
      ...linkRows,
    ]),
    section('Share from this computer', shareRows.length ? shareRows : [row(h('span.s-dim', 'No NDI sources found'), '')], 'Only what the other side turns on is sent.'),
    section('Quality', [
      row('Pictures sent at up to', popup(QUALITY, s.quality, (v) => { s.quality = v; save(); }).el, 'For 1080p at 30 frames a second; less for smaller or slower ones. Takes effect for sources started after the change'),
      row('Hold back what’s received by', popup(BUFFERS, s.buffer, (v) => { s.buffer = v; save(); }).el, 'Rides out an uneven line: longer for poor connections, shorter for less delay'),
    ]),
    ...remoteSections,
  ));
}

// Rates, once a second.
setInterval(() => {
  let changed = false;
  for (const l of links) {
    const i = l.bytesIn * 8, o = l.bytesOut * 8;
    if (Math.abs(i - l.rateIn) > 1e5 || Math.abs(o - l.rateOut) > 1e5) changed = true;
    l.rateIn = i; l.rateOut = o; l.bytesIn = 0; l.bytesOut = 0;
  }
  if ([...links].some((l) => l.open && performance.now() - l.heard > 3000)) changed = true;
  const active = document.activeElement as HTMLElement | null;
  if (changed && !active?.closest('input, select')) render();
}, 1000);

if (!lib.ndi) toast(`NDI could not start: ${lib.error}`, 'bad');
onSources(() => { if (!(document.activeElement as HTMLElement | null)?.closest('input, select')) render(); });
addEventListener('beforeunload', () => { server?.stop(); for (const l of [...links]) l.peer.close('Closed'); for (const o of outgoing.values()) o.close(); });
render();
// Running when the window was last closed: again now.
if (s.running) { if (s.mode === 'host') void startHost(); else startJoin(); }
