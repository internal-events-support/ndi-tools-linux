// Test Patterns: sends a pattern, overlays and test sound as an NDI source. Each window is its own source.
// The picture is made on a canvas and sent at the chosen rate; when nothing on it moves it's made once and NDI
// repeats it.
import { button, h, popup, textField, toggle } from '@neriftafu/app-core/ui/kit';
import type { NdiSender } from '@neriftafu/app-core/main/ndi';
import { call, field, frame, params, setStatus, toast, toolState, windowTitle } from './common';
import { drawOverlays, drawPattern, LEVELS, OLD_PATTERNS, PATTERN_GROUPS, PATTERNS, patternStd, RATES, rgbaToUyvy, SIZES, tone, TONES, type PatternId, type ToneId } from './patterngen';
import { ndi } from './receivers';

interface State {
  name: string;
  running: boolean;
  pattern: PatternId;
  /** The group of patterns shown. */
  group: string;
  color: string;
  /** For "Your own picture". */
  image: string;
  size: string;
  rate: string;
  showName: boolean;
  clock: boolean;
  counter: boolean;
  motion: boolean;
  flash: boolean;
  sound: ToneId;
  level: number;
}
const n = (params.get('key') ?? '').match(/-(\d+)$/)?.[1];
const { state: s, save } = await toolState<State>({
  name: n && n !== '1' ? `Test Pattern ${n}` : 'Test Pattern', running: true, pattern: 'bars709', group: 'Bars', color: '#3a6ea5', image: '', size: '1080', rate: '25',
  showName: true, clock: true, counter: false, motion: false, flash: false, sound: 'tone', level: -20,
});
s.pattern = OLD_PATTERNS[s.pattern] ?? s.pattern;
if (!PATTERNS.some((p) => p.id === s.pattern)) s.pattern = 'bars709';
if (!PATTERN_GROUPS.includes(s.group)) s.group = PATTERNS.find((p) => p.id === s.pattern)!.group;
document.title = windowTitle;

const f = frame('Test Patterns');
const canvas = h('canvas') as HTMLCanvasElement;
const msg = h('div.well-msg');
const side = h('aside.side');
f.body.append(h('div.split', h('div.preview', canvas, msg), side));
const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false })!;
const base = new OffscreenCanvas(16, 9);
const bctx = base.getContext('2d', { willReadFrequently: true })!;

// ---- sending ---------------------------------------------------------------------------------------------------------
let sender: NdiSender | null = null;
const size = () => SIZES.find((x) => x.id === s.size) ?? SIZES[1];
const rate = () => RATES.find((x) => x.id === s.rate) ?? RATES[1];
const fps = () => rate().n / rate().d;
const AUDIO_RATE = 48000;
let dirty = true;
let uyvy = new Uint8Array(0);
let lastFrame = -1;
let lastSample = 0;

function start(): void {
  stop();
  const lib = ndi();
  if (!lib.ndi) { toast(`NDI could not start: ${lib.error}`, 'bad'); s.running = false; return; }
  try {
    sender = new lib.ndi.Sender(s.name.trim() || 'Test Pattern', { idleMs: 0 });
    sender.setCadence(rate().n, rate().d);
  } catch (e) { toast((e as Error).message, 'bad'); s.running = false; sender = null; }
  lastFrame = -1;
  lastSample = 0;
  dirty = true;
}
function stop(): void { sender?.destroy(); sender = null; }

// "Your own picture": the file is read again each time the window opens.
let picture: ImageBitmap | null = null;
async function loadPicture(): Promise<void> {
  picture?.close();
  picture = null;
  if (!s.image) return;
  const data = await call<Uint8Array>('readPicture', s.image);
  if (!data) return;
  try { picture = await createImageBitmap(new Blob([data as BlobPart])); } catch { toast('That picture can’t be read', 'bad'); }
}
async function choosePicture(): Promise<void> {
  const file = await call<string>('pickPicture');
  if (!file) return;
  s.image = file;
  s.pattern = 'image';
  save();
  await loadPicture();
  redrawBase();
  render();
}
const patternOptions = () => ({ color: s.color, name: s.name, image: picture });

/** The base pattern, drawn again when the pattern or size changes. */
function redrawBase(): void {
  const { w, h: hh } = size();
  if (base.width !== w || base.height !== hh) { base.width = w; base.height = hh; }
  drawPattern(bctx, s.pattern, w, hh, patternOptions());
  if (canvas.width !== w || canvas.height !== hh) { canvas.width = w; canvas.height = hh; }
  dirty = true;
}

const moving = () => s.clock || s.counter || s.motion || s.flash;
const midnight = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
let dayStart = midnight();

function tick(): void {
  const now = Date.now();
  if (now - dayStart >= 86400e3) dayStart = midnight();
  const t = (now - dayStart) / 1000;
  const frameNo = Math.floor(t * fps());
  if (frameNo !== lastFrame && (dirty || moving())) {
    lastFrame = frameNo;
    const { w, h: hh } = size();
    ctx.drawImage(base, 0, 0);
    drawOverlays(ctx, w, hh, frameNo, fps(), { name: s.name, showName: s.showName, clock: s.clock, counter: s.counter, motion: s.motion, flash: s.flash }, frameNo / fps());
    if (sender) {
      const img = ctx.getImageData(0, 0, w, hh);
      // 601 patterns go out as BT.601 Y'CbCr; NDI would make BT.709 of RGB.
      if (patternStd(s.pattern) === '601') {
        if (uyvy.length !== w * hh * 2) uyvy = new Uint8Array(w * hh * 2);
        sender.sendVideo(rgbaToUyvy(img.data, w, hh, '601', uyvy), w, hh, 'UYVY', w * 2, rate().n, rate().d);
      } else sender.sendVideo(new Uint8Array(img.data.buffer), w, hh, 'RGBX', 0, rate().n, rate().d);
    }
    dirty = false;
  }
  // Sound: whatever is due since last time, counted from midnight so the beep lines up with the flash.
  if (sender && s.sound !== 'off') {
    const due = Math.floor(t * AUDIO_RATE);
    if (!lastSample || due - lastSample > AUDIO_RATE / 5) lastSample = due - Math.round(AUDIO_RATE * 0.02);
    const count = due - lastSample;
    if (count >= 480) {
      sender.sendAudio(tone(s.sound, lastSample, count, AUDIO_RATE, 2, s.level), AUDIO_RATE, 2, count);
      lastSample = due;
    }
  }
}
setInterval(tick, 4);

// ---- the side panel -------------------------------------------------------------------------------------------------
const go = button('', () => { s.running = !s.running; save(); if (s.running) start(); else stop(); render(); }, 'go');
const nameField = textField(s.name, (v) => { s.name = v.trim() || 'Test Pattern'; nameField.set(s.name); save(); if (s.running) start(); redrawBase(); }, { placeholder: 'Test Pattern' });
const stat = h('div.stat');

// Thumbnails, drawn once each (the ones that depend on the colour, name or picture, when those change).
const thumbCache = new Map<string, HTMLCanvasElement>();
function thumb(id: PatternId): HTMLCanvasElement {
  const key = id === 'solid' ? `${id}:${s.color}` : id.startsWith('slate') ? `${id}:${s.name}` : id === 'image' ? `${id}:${s.image}:${!!picture}` : id;
  let c = thumbCache.get(key);
  if (!c) {
    c = h('canvas', { width: 160, height: 90 }) as HTMLCanvasElement;
    drawPattern(c.getContext('2d')!, id, 160, 90, patternOptions());
    thumbCache.set(key, c);
  }
  return c;
}
function thumbs(): HTMLElement {
  const list = h('div.pattern-list');
  for (const p of PATTERNS.filter((x) => x.group === s.group)) {
    const b = h('button' + (p.id === s.pattern ? '.on' : ''), thumb(p.id), h('span', p.label));
    b.addEventListener('click', () => {
      s.pattern = p.id;
      save();
      if (p.id === 'image' && !s.image) { void choosePicture(); return; }
      redrawBase();
      render();
    });
    list.append(b);
  }
  return list;
}
const tog = (label: string, k: 'showName' | 'clock' | 'counter' | 'motion' | 'flash') =>
  h('label.line', h('span', label), toggle(s[k], (v) => { s[k] = v; save(); dirty = true; }, { cls: 'sm' }).el);

function render(): void {
  go.textContent = s.running ? 'Stop sending' : 'Start sending';
  go.className = `btn go ${s.running ? 'on' : 'primary'}`;
  const color = h('input', { type: 'color', value: s.color }) as HTMLInputElement;
  color.addEventListener('input', () => { s.color = color.value; save(); redrawBase(); });
  side.replaceChildren(
    h('div.side-group', field('NDI source name', nameField.el), go, stat),
    h('div.side-group', h('h3', 'Pattern'),
      popup(PATTERN_GROUPS.map((g) => ({ value: g, label: g })), s.group, (v) => { s.group = v; save(); render(); }).el,
      thumbs(),
      s.pattern === 'solid' ? h('label.line', h('span', 'Colour'), color) : null,
      s.pattern === 'image' ? button(s.image ? 'Choose another picture…' : 'Choose a picture…', () => void choosePicture()) : null),
    h('div.side-group', h('h3', 'Picture'), h('div.row2',
      field('Size', popup(SIZES.map((x) => ({ value: x.id, label: x.label })), s.size, (v) => { s.size = v; save(); redrawBase(); }).el),
      field('Frames a second', popup(RATES.map((x) => ({ value: x.id, label: x.label })), s.rate, (v) => { s.rate = v; save(); sender?.setCadence(rate().n, rate().d); dirty = true; }).el))),
    h('div.side-group', h('h3', 'Over the pattern'), tog('Source name', 'showName'), tog('Timecode', 'clock'), tog('Frame counter', 'counter'), tog('Moving box', 'motion'), tog('Flash once a second', 'flash')),
    h('div.side-group', h('h3', 'Sound'),
      field('Sound', popup(TONES.map((x) => ({ value: x.id, label: x.label })), s.sound, (v) => { s.sound = v as ToneId; save(); if (v === 'sync') { s.flash = true; dirty = true; render(); } }).el),
      field('Level', popup(LEVELS.map((l) => ({ value: String(l.dbfs), label: l.label })), String(s.level), (v) => { s.level = Number(v); save(); }).el)),
  );
}

function showStats(): void {
  const st = sender?.stats();
  const { w, h: hh } = size();
  const tally = st?.program ? 'on program' : st?.preview ? 'on preview' : '';
  stat.replaceChildren(
    h('span.sending', h(`span.dot.${sender ? 'ok' : ''}`), sender ? `Sending “${s.name}”` : 'Not sending'),
    sender ? h('span', `${w}×${hh} at ${rate().label} fps  ·  ${st?.connections ?? 0} receiver${st?.connections === 1 ? '' : 's'}${tally ? `  ·  ${tally}` : ''}`) : '',
  );
  msg.textContent = '';
  setStatus(sender ? `Sending ${s.name}` : '');
}
setInterval(showStats, 1000);

await loadPicture();
redrawBase();
if (s.running) start();
render();
showStats();
addEventListener('beforeunload', stop);
