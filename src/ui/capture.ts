// Screen Capture: sends a screen, a window or a camera on this computer as an NDI source, with this computer's sound
// or a microphone if wanted. Each window is its own source.
//
// Screens and windows: on Wayland the desktop asks which to share each time capture starts (that's how Wayland keeps
// screens private); on X11 the app shows them to choose from. Frames go to NDI as the capture gives them (I420, NV12
// or RGB), at a steady rate: NDI repeats the last frame when the screen hasn't changed.
import { button, h, meterH, popup, segmented, textField, toggle } from '@neriftafu/app-core/ui/kit';
import type { NdiSender } from '@neriftafu/app-core/main/ndi';
import type { ScreenSource } from '../shared/types';
import { call, field, frame, params, setStatus, toast, toolState, windowTitle } from './common';
import { nt } from './env';
import { RATES } from './patterngen';
import { ndi } from './receivers';

interface State {
  name: string;
  kind: 'screen' | 'camera';
  camera: string;
  rate: string;
  maxHeight: number;
  cursor: boolean;
  /** '' none, 'system' this computer's sound, else a microphone's name. */
  audio: string;
}
const n = (params.get('key') ?? '').match(/-(\d+)$/)?.[1];
const { state: s, save } = await toolState<State>({ name: n && n !== '1' ? `Screen ${n}` : 'Screen', kind: 'screen', camera: '', rate: '30', maxHeight: 1080, cursor: true, audio: '' });
document.title = windowTitle;

const f = frame('Screen Capture');
const video = h('video', { muted: true, autoplay: true, playsInline: true }) as HTMLVideoElement;
const msg = h('div.well-msg');
const preview = h('div.preview', video, msg);
const side = h('aside.side');
f.body.append(h('div.split', preview, side));

let stream: MediaStream | null = null;
let sender: NdiSender | null = null;
let audioCtx: AudioContext | null = null;
let micStream: MediaStream | null = null;
let level = 0;
let frames = 0;
let what = '';
const rate = () => RATES.find((r) => r.id === s.rate) ?? RATES[3];

// ---- starting and stopping -------------------------------------------------------------------------------------------
async function start(): Promise<void> {
  stop();
  const lib = ndi();
  if (!lib.ndi) { toast(`NDI could not start: ${lib.error}`, 'bad'); return; }
  try {
    if (s.kind === 'camera') {
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      const cam = cams.find((c) => c.label === s.camera) ?? cams[0];
      if (!cam) throw new Error('No camera found');
      stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: cam.deviceId }, width: { ideal: 1920 }, height: { ideal: s.maxHeight || 1080 }, frameRate: { ideal: rate().n / rate().d } } });
      what = cam.label;
    } else {
      const chosen = await chooseScreen();
      if (!chosen) return;
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: rate().n / rate().d }, ...(s.cursor ? {} : { cursor: 'never' }) } as MediaTrackConstraints, audio: false });
      what = chosen;
    }
  } catch (e) {
    const m = (e as Error).message;
    toast(/Permission|NotAllowed|denied/i.test(m) ? 'Capture was not allowed, or the choice was cancelled' : m, 'bad');
    stop();
    return;
  }
  const track = stream.getVideoTracks()[0];
  // Up to the largest size, keeping the shape. Chrome picks a smaller size than it could unless it's asked for the
  // height and allowed the width too (measured on GNOME: 1440×810 with a height limit alone, 1920×1080 like this).
  if (s.maxHeight) await track.applyConstraints({ height: { ideal: s.maxHeight, max: s.maxHeight }, width: { max: Math.round((s.maxHeight * 32) / 9) }, frameRate: { max: rate().n / rate().d } }).catch(() => undefined);
  track.addEventListener('ended', () => { nt.log('info', `${what} stopped being shared`); stop(); render(); });
  video.srcObject = stream;
  sender = new lib.ndi.Sender(s.name.trim() || 'Screen', { idleMs: 0 });
  sender.setCadence(rate().n, rate().d);
  nt.log('info', `Sending ${what} as "${s.name}"`);
  void pump(track, sender);
  await startAudio();
  render();
}

function stop(): void {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = null;
  void audioCtx?.close().catch(() => undefined);
  audioCtx = null;
  sender?.destroy();
  sender = null;
  video.srcObject = null;
  frames = 0;
}

/** Which screen or window: the desktop's own question on Wayland, the app's list elsewhere. '' = cancelled. */
async function chooseScreen(): Promise<string> {
  msg.textContent = 'Choose what to share…';
  const list = (await call<ScreenSource[]>('screens')) ?? [];
  msg.textContent = '';
  if (!list.length) return '';
  // On Wayland the desktop's own dialog has chosen, and gives no name for it.
  if (list.length === 1) { await call('chooseScreen', list[0].id); return list[0].name || 'Shared screen'; }
  return new Promise((resolve) => {
    const picker = h('div.picker');
    for (const sc of list) {
      const b = h('button.pick', sc.thumbnail ? h('img', { src: sc.thumbnail }) : h('div.ph', 'No preview'), h('span', sc.name));
      b.addEventListener('click', () => { picker.remove(); void call('chooseScreen', sc.id).then(() => resolve(sc.name || 'Shared screen')); });
      picker.append(b);
    }
    const cancel = button('Cancel', () => { picker.remove(); resolve(''); });
    picker.append(h('div', cancel));
    preview.append(picker);
  });
}

// ---- frames to NDI -----------------------------------------------------------------------------------------------------
type Fmt = 'I420' | 'NV12' | 'RGBX' | 'BGRX';
const DIRECT: Record<string, Fmt> = { I420: 'I420', NV12: 'NV12', RGBA: 'RGBX', RGBX: 'RGBX', BGRA: 'BGRX', BGRX: 'BGRX' };

async function pump(track: MediaStreamTrack, to: NdiSender): Promise<void> {
  const Processor = (window as unknown as { MediaStreamTrackProcessor?: new (o: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame> } }).MediaStreamTrackProcessor;
  if (!Processor) { toast('This version can’t read captured frames', 'bad'); return; }
  const reader = new Processor({ track }).readable.getReader();
  let buf = new ArrayBuffer(0);
  const canvas = new OffscreenCanvas(2, 2);
  const ctx2d = canvas.getContext('2d', { willReadFrequently: true })!;
  for (;;) {
    const { value: vf, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
    if (done || !vf) break;
    if (sender !== to) { vf.close(); break; }
    try {
      const r = vf.visibleRect!;
      const w = r.width & ~1, hh = r.height & ~1;
      const rect = { x: r.x, y: r.y, width: w, height: hh };
      const fmt = DIRECT[vf.format ?? ''];
      if (fmt) {
        const size = vf.allocationSize({ rect });
        if (buf.byteLength < size) buf = new ArrayBuffer(size);
        const layout = await vf.copyTo(buf, { rect });
        to.sendVideo(new Uint8Array(buf, 0, size), w, hh, fmt, layout[0].stride, rate().n, rate().d);
      } else {
        // Anything else (e.g. with alpha planes): drawn and read back.
        if (canvas.width !== w || canvas.height !== hh) { canvas.width = w; canvas.height = hh; }
        ctx2d.drawImage(vf, r.x, r.y, w, hh, 0, 0, w, hh);
        to.sendVideo(new Uint8Array(ctx2d.getImageData(0, 0, w, hh).data.buffer), w, hh, 'RGBX', 0, rate().n, rate().d);
      }
      frames++;
    } catch (e) {
      nt.log('warn', `A frame could not be sent: ${(e as Error).message}`);
    } finally {
      vf.close();
    }
  }
}

// ---- sound -----------------------------------------------------------------------------------------------------------
async function startAudio(): Promise<void> {
  if (!s.audio || !sender) return;
  try {
    let label = s.audio;
    if (s.audio === 'system') label = (await call<string>('systemSound')) ?? '';
    if (!label) return;
    // A new source can take a few seconds to reach the browser's list.
    let dev: MediaDeviceInfo | undefined;
    for (let i = 0; i < 25 && !dev; i++) {
      dev = (await navigator.mediaDevices.enumerateDevices()).find((d) => d.kind === 'audioinput' && d.label === label);
      if (!dev) await new Promise((r) => setTimeout(r, 200));
    }
    if (!dev) throw new Error(`“${label}” was not found`);
    micStream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: dev.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 } });
    audioCtx = new AudioContext({ sampleRate: 48000 });
    await audioCtx.audioWorklet.addModule('worklets/capture.js');
    const node = new AudioWorkletNode(audioCtx, 'nt-capture', { numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' });
    const to = sender;
    node.port.onmessage = (e: MessageEvent<{ data: Float32Array; channels: number; samples: number; rate: number }>) => {
      const a = e.data;
      if (sender !== to) return;
      to.sendAudio(a.data, a.rate, a.channels, a.samples);
      let pk = 0;
      for (let i = 0; i < a.data.length; i++) pk = Math.max(pk, Math.abs(a.data[i]));
      level = Math.max(pk, level * 0.9);
    };
    audioCtx.createMediaStreamSource(micStream).connect(node);
  } catch (e) {
    toast(`Sound: ${(e as Error).message}`, 'bad');
  }
}

// ---- the side panel ----------------------------------------------------------------------------------------------------
const meter = meterH();
const stat = h('div.stat');
const nameField = textField(s.name, (v) => { s.name = v.trim() || 'Screen'; nameField.set(s.name); save(); if (sender) void start(); }, { placeholder: 'Screen' });

async function render(): Promise<void> {
  const devs = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  const cams = devs.filter((d) => d.kind === 'videoinput' && d.label);
  const mics = [...new Set(devs.filter((d) => d.kind === 'audioinput' && d.label && !['default', 'communications'].includes(d.deviceId) && !d.label.startsWith('NDI Tools:')).map((d) => d.label))];
  const go = button(sender ? 'Stop sending' : s.kind === 'screen' ? 'Choose and start…' : 'Start sending', () => { if (sender) { stop(); void render(); } else void start(); }, `go ${sender ? 'on' : 'primary'}`);
  const kind = segmented([{ value: 'screen', label: 'Screen or window', icon: 'screen' }, { value: 'camera', label: 'Camera', icon: 'videoCam' }], s.kind, (v) => { s.kind = v as State['kind']; save(); stop(); void render(); }, 'sm');
  side.replaceChildren(
    h('div.side-group', field('NDI source name', nameField.el), kind.el,
      s.kind === 'camera' ? field('Camera', popup([...(s.camera && !cams.some((c) => c.label === s.camera) ? [{ value: s.camera, label: `${s.camera} (not connected)` }] : []), ...cams.map((c) => ({ value: c.label, label: c.label }))], s.camera || cams[0]?.label || '', (v) => { s.camera = v; save(); if (sender) void start(); }).el) : null,
      go, stat),
    h('div.side-group', h('h3', 'Picture'), h('div.row2',
      field('Largest size', popup([{ value: '0', label: 'As it is' }, { value: '2160', label: '2160 high' }, { value: '1080', label: '1080 high' }, { value: '720', label: '720 high' }], String(s.maxHeight), (v) => { s.maxHeight = Number(v); save(); if (sender) void start(); }).el),
      field('Frames a second', popup(RATES.filter((r) => r.id !== '23.98').map((r) => ({ value: r.id, label: r.label })), s.rate, (v) => { s.rate = v; save(); if (sender) void start(); }).el)),
      s.kind === 'screen' ? h('label.line', h('span', 'Show the pointer'), toggle(s.cursor, (v) => { s.cursor = v; save(); if (sender) void start(); }, { cls: 'sm' }).el) : null,
      h('p.note', s.kind === 'screen' ? 'Pictures are scaled down to the largest size, keeping their shape. When nothing moves the last picture is sent again, so receivers keep a steady source.' : 'The camera is asked for this size and rate; it sends the nearest it has.')),
    h('div.side-group', h('h3', 'Sound'),
      field('Sound', popup([{ value: '', label: 'No sound' }, { value: 'system', label: 'This computer’s sound' }, ...(s.audio && s.audio !== 'system' && !mics.includes(s.audio) ? [{ value: s.audio, label: `${s.audio} (not connected)` }] : []), ...mics.map((m) => ({ value: m, label: m }))], s.audio, (v) => { s.audio = v; save(); if (sender) void start(); }).el),
      h('div.meter-row', meter.el),
      h('p.note', 'This computer’s sound is everything playing on its default output.')),
  );
  msg.textContent = sender ? '' : s.kind === 'screen' ? 'Press “Choose and start” to pick a screen or window to send.' : 'Press “Start sending” to send the camera.';
}

let lastFrames = 0;
setInterval(() => {
  const st = sender?.stats();
  const fps = frames - lastFrames;
  lastFrames = frames;
  stat.replaceChildren(
    h('span.sending', h(`span.dot.${sender ? 'ok' : ''}`), sender ? `Sending “${s.name}”` : 'Not sending'),
    sender ? h('span', `${what}  ·  ${st?.width ?? 0}×${st?.height ?? 0}  ·  ${fps} new frames/s  ·  ${st?.connections ?? 0} receiver${st?.connections === 1 ? '' : 's'}${st?.program ? '  ·  on program' : ''}`) : '',
  );
  meter.set(level);
  level *= 0.5;
  f.status.textContent = sender ? `Sending ${what} as “${s.name}” to ${st?.connections ?? 0} receiver${st?.connections === 1 ? '' : 's'}` : 'Not sending';
  setStatus(sender ? `Sending ${s.name}` : '');
}, 1000);
navigator.mediaDevices.addEventListener('devicechange', () => void render());
addEventListener('beforeunload', stop);
void render();
