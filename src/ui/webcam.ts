// Webcam Input: an NDI source as a webcam ("NDI Webcam") and microphone ("NDI Webcam Audio") that video-call apps
// and browsers can choose. The camera is a v4l2loopback device; each NDI frame is scaled to the camera's size (with
// black bars if the shape differs) and written to it. The sound plays into a virtual sink whose monitor is the mic.
import { button, h, popup, toggle } from '@neriftafu/app-core/ui/kit';
import type { WebcamSystem } from '../shared/types';
import { call, field, frame, setStatus, sourcePopup, splitName, toast, toolState, windowTitle } from './common';
import { AudioPlayer } from './audio';
import { native, nt, type V4l2Output } from './env';
import { ndi, Feeds, type Feed } from './receivers';
import { VideoGL } from './video';

interface State { source: string; size: '720' | '1080'; mirror: boolean; mic: boolean; always: boolean }
const { state: s, save } = await toolState<State>({ source: '', size: '720', mirror: false, mic: true, always: true });
document.title = windowTitle;

const MIC_SINK = 'NDI Webcam Audio (to the microphone)';
const f = frame('Webcam Input');
const canvas = h('canvas');
const msg = h('div.well-msg');
const side = h('aside.side');
f.body.append(h('div.split', h('div.preview', canvas, msg), side));
/** The preview; the camera works without it. */
let gl: VideoGL | null = null;
try { gl = new VideoGL(canvas); } catch (e) { nt.log('warn', `No preview: ${(e as Error).message}`); }
// Frames still go to the camera without a preview.
const noGl = { upload() {}, clear() {}, draw() {}, size: () => null } as unknown as VideoGL;
const feeds = new Feeds('Webcam Input');
const player = new AudioPlayer();
const v4l2 = native.v4l2();
const lib = ndi();

let sys: WebcamSystem | null = null;
let out: V4l2Output | null = null;
let outKey = '';
let feed: Feed | null = null;
let written = 0;
let error = '';
let micStarted = false;

const dims = () => (s.size === '1080' ? { w: 1920, h: 1080 } : { w: 1280, h: 720 });
const device = () => sys?.devices[0] ?? null;

/** Opens the virtual camera at the chosen size (again, when the size or device changes). */
function openOutput(): void {
  const d = device();
  const key = d ? `${d.path}|${s.size}` : '';
  if (key === outKey && out) return;
  out?.close();
  out = null;
  outKey = key;
  error = '';
  if (!d || !v4l2) return;
  try {
    out = new v4l2.Output(d.path, dims().w, dims().h, 30, 1);
    nt.log('info', `Virtual camera ${d.path} at ${dims().w}×${dims().h}`);
  } catch (e) {
    error = (e as Error).message;
    nt.log('error', error);
  }
}

function setSource(src: string): void {
  if (feed?.source === src) return;
  feeds.release(feed, gl ?? undefined);
  feed = src ? feeds.get(src, false) : null;
  feed?.rx.readAudio?.();
  player.flush();
}

async function setMic(on: boolean): Promise<void> {
  if (on) {
    await call('webcamMic', true);
    await player.setOutput(MIC_SINK, true);
  } else {
    await player.setOutput('__none__', true);
    await call('webcamMic', false);
  }
}

// ---- every few ms: new pictures to the preview and the camera, sound to the microphone ------------------------------------
let blankAt = 0;
let blank: Uint8Array | null = null;
function loop(): void {
  const now = performance.now();
  feeds.pump(gl ?? noGl, now, (_f, data, w, hh, fmt) => { if (out?.write(data, w, hh, fmt, s.mirror)) written++; });
  if (feed && s.mic) for (let a = feed.rx.readAudio?.(); a; a = null) player.push(a);
  // Without a picture, black once a second, so call apps show something steady.
  if (out && (!feed || now - feed.last > 2000) && now - blankAt > 1000) {
    blankAt = now;
    blank ??= new Uint8Array(64 * 36 * 4).fill(0);
    out.write(blank, 64, 36, 'BGRX');
  }
  if (document.visibilityState === 'visible') gl?.draw(feed ? [{ slot: feed.key, rect: { x: 0, y: 0, w: canvas.clientWidth, h: canvas.clientHeight } }] : []);
}
// A timer, not the screen's frames: those stop when the window is covered or minimised, and the camera mustn't.
setInterval(loop, 8);

// ---- the side panel ---------------------------------------------------------------------------------------------------
const src = sourcePopup(s.source, (v) => { s.source = v; save(); setSource(v); void render(); }, { none: 'None (black)' });
const stat = h('div.stat');

async function render(): Promise<void> {
  sys = (await call<WebcamSystem>('webcamSystem')) ?? null;
  openOutput();
  // The microphone, once it's known it can be made.
  if (s.mic && sys?.pactl && !micStarted) { micStarted = true; void setMic(true).then(() => render()); }
  const d = device();
  const groups: HTMLElement[] = [];
  groups.push(h('div.side-group', field('NDI source', src.el), stat));
  if (!v4l2) {
    groups.push(h('div.side-group', h('h3', 'Virtual camera'), h('p.note', 'This copy of the app has no camera writer in it.')));
  } else if (!d) {
    const setUp = button('Set up the virtual camera', () => void call('webcamSetUp', s.always).then(() => render()), 'primary');
    groups.push(h('div.side-group', h('h3', 'Virtual camera'),
      sys?.moduleInstalled
        ? h('p.note', 'The virtual camera isn’t there yet. Setting it up asks for your password.')
        : h('p.note', 'The virtual camera needs v4l2loopback, which Linux doesn’t have by default. Install it in a terminal:'),
      sys?.moduleInstalled ? null : h('code.cmd', 'sudo apt install v4l2loopback-dkms'),
      sys?.moduleInstalled || !sys?.secureBoot ? null : h('p.note', 'Secure Boot is on: the install asks you to choose a password, and at the next restart a blue screen asks for it (“Enroll MOK”). After that the camera can be set up here.'),
      h('label.line', h('span', 'Set it up at every start'), toggle(s.always, (v) => { s.always = v; save(); }, { cls: 'sm' }).el),
      sys?.moduleInstalled ? setUp : button('Check again', () => void render())));
  } else {
    groups.push(h('div.side-group', h('h3', 'Virtual camera'),
      h('div.line', h('span', `${d.name}`), h('span.s-dim', d.path)),
      field('Camera size', popup([{ value: '720', label: '1280 × 720' }, { value: '1080', label: '1920 × 1080' }], s.size, (v) => { s.size = v as State['size']; save(); openOutput(); void render(); }).el),
      h('label.line', h('span', 'Mirror the picture'), toggle(s.mirror, (v) => { s.mirror = v; save(); }, { cls: 'sm' }).el),
      error ? h('p.note', { style: 'color:#FF6B60' }, error) : null,
      h('p.note', `Choose “${d.name}” as the camera in the call app. The picture keeps its shape, with black bars if it doesn’t match. Some apps mirror their own preview; the others see it the right way round.`)));
  }
  groups.push(h('div.side-group', h('h3', 'Virtual microphone'),
    h('label.line', h('span', 'Send the source’s sound'), toggle(s.mic && !!sys?.pactl, (v) => { s.mic = v; save(); void setMic(v).then(() => render()); }, { cls: 'sm', disabled: !sys?.pactl }).el),
    !sys?.pactl ? h('p.note', 'Needs pactl: sudo apt install pulseaudio-utils') : h('p.note', s.mic ? `Choose “NDI Webcam Audio” as the microphone in the call app.${sys.mic ? '' : ' It appears in a moment.'}` : 'Off: no microphone is made.')));
  side.replaceChildren(...groups);
}

setInterval(() => {
  const st = feed?.stats ?? null;
  feeds.refreshStats();
  const live = !!feed && performance.now() - feed.last < 2000;
  const fps = written;
  written = 0;
  stat.replaceChildren(
    h('span.sending', h(`span.dot.${out && live ? 'ok' : out ? 'warn' : ''}`), !out ? 'Camera not set up' : !feed ? 'Sending black' : live ? `Webcam shows ${splitName(feed.source).name}` : 'Waiting for the source…'),
    st?.width ? h('span', `${st.width}×${st.height} → ${dims().w}×${dims().h}  ·  ${fps} frames/s`) : '',
  );
  msg.textContent = feed ? (live ? '' : 'Waiting for the source…') : 'Choose an NDI source to use as the webcam.';
  f.status.textContent = out ? `Virtual camera ${device()?.path ?? ''}${feed ? `  ·  ${feed.source}` : ''}` : 'Virtual camera not set up';
  setStatus(out && feed ? `Webcam shows ${splitName(feed.source).name}` : '');
}, 1000);

nt.on('webcam', (() => void render()) as never);
if (!lib.ndi) toast(`NDI could not start: ${lib.error}`, 'bad');
setSource(s.source);
addEventListener('beforeunload', () => { feeds.dispose(gl ?? undefined); out?.close(); void player.close(); });
void render();
