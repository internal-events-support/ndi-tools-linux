// Studio Monitor: one NDI source full size with its sound, or a multiviewer of many. Each window is its own monitor
// and remembers its sources, layout and options. Its settings (the gear) are NDI Studio Monitor's: video, audio and
// output, with recording and control from a web browser.
//
// Single: the source fills the window. Double-click or F11 for full screen; Esc leaves it.
// Multiviewer: tiles in a layout. Click a tile to hear it, double-click to see it alone (full quality), right-click
// to choose its source. The tiles use NDI's small proxy pictures unless "Full quality tiles" is on.
import { ICONS, button, everyFrame, h, icon, iconButton, menu, popover, popup, segmented, textField, toggle, slider, type Child, type MenuItem } from '@neriftafu/app-core/ui/kit';
import type { NdiSender } from '@neriftafu/app-core/main/ndi';
import { call, frame, onSources, params, setStatus, sourcePopup, sources, splitName, toast, toolState, windowTitle } from './common';
import { AudioPlayer, outputs } from './audio';
import { nt } from './env';
import { cells, LAYOUTS, stage } from './layouts';
import { ndi, Feeds, reliability, type Feed } from './receivers';
import { VideoGL, type DrawOptions, type Rect } from './video';

// Full screen: four corners pointing out.
ICONS.fullScreen = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/></svg>';

interface State {
  mode: 'single' | 'multi';
  source: string;
  layout: string;
  tiles: string[];
  /** The tile that's heard in the multiviewer. */
  audioTile: number;
  output: string;
  volume: number;
  muted: boolean;
  showName: boolean;
  showMeters: boolean;
  showInfo: boolean;
  /** Old: on/off. Now safeArea. */
  safeAreas?: boolean;
  safeArea: SafeArea;
  centreCross: boolean;
  showReliability: boolean;
  onTop: boolean;
  fullTiles: boolean;
  tally: boolean;
  // Video
  videoDelay: number;
  lowestLatency: boolean;
  deinterlace: boolean;
  lowBandwidth: boolean;
  showAlpha: boolean;
  checkerboard: boolean;
  flipH: boolean;
  flipV: boolean;
  showTally: boolean;
  // Audio
  gainDb: number;
  audioFollowsVideo: boolean;
  audioDelay: number;
  meterScale: 'none' | 'dbfs' | 'dbvu';
  /** Which channels the meters show: 'all', or a pair from 1 ('1' = 1 and 2, '3' = 3 and 4, ...). */
  meterChannels: string;
  /** The source channels (from 0) that go to the left and right of the output. */
  route: [number[], number[]];
  // Output
  display: string;
  ndiOut: boolean;
  ndiOutName: string;
  scaleToWindow: boolean;
  hideBorder: boolean;
  overlaySource: string;
  overlayMode: 'pip' | 'alpha';
}
type SafeArea = 'off' | 'ebu' | 'smpte' | '4:3' | '14:9';
const SAFE_AREAS: { value: SafeArea; label: string }[] = [
  { value: 'off', label: 'None' },
  { value: 'ebu', label: 'Action 93%, graphics 90% (EBU R 95)' },
  { value: 'smpte', label: 'Action 90%, title 80% (SMPTE)' },
  { value: '4:3', label: '4:3 centre' },
  { value: '14:9', label: '14:9 protected' },
];

const { state: s, save } = await toolState<State>({
  mode: 'single', source: '', layout: '2x2', tiles: [], audioTile: 0, output: '', volume: 1, muted: false,
  showName: true, showMeters: true, showInfo: false, safeArea: 'off', centreCross: false, showReliability: false, onTop: false, fullTiles: false, tally: false,
  videoDelay: 0, lowestLatency: false, deinterlace: true, lowBandwidth: false, showAlpha: false, checkerboard: false, flipH: false, flipV: false, showTally: true,
  gainDb: 0, audioFollowsVideo: true, audioDelay: 0, meterScale: 'none', meterChannels: 'all', route: [[0], [1]],
  display: '', ndiOut: false, ndiOutName: '', scaleToWindow: true, hideBorder: false, overlaySource: '', overlayMode: 'pip',
});
// From before safe areas had a choice.
if (s.safeAreas !== undefined) { if (s.safeAreas) s.safeArea = 'ebu'; delete s.safeAreas; save(); }
const borderless = params.get('borderless') === '1';

document.title = windowTitle;
const feeds = new Feeds(windowTitle);
const player = new AudioPlayer();
player.setVolume(s.volume, s.muted);
void player.setOutput(s.output);

// ---- frame ---------------------------------------------------------------------------------------------------------
const srcPopup = sourcePopup(s.source, (v) => { s.source = v; save(); rebuild(); }, { none: 'Choose a source…', cls: 'src-popup' });
const layoutPopup = popup(LAYOUTS.map((l) => ({ value: l.id, label: l.label })), s.layout, (v) => { s.layout = v; save(); rebuild(); }, { cls: 'layout-popup' });
const mode = segmented([{ value: 'single', label: 'Single', icon: 'monitor' }, { value: 'multi', label: 'Multiviewer', icon: 'grid' }], s.mode, (v) => { s.mode = v as State['mode']; solo = ''; mode.set(v); save(); rebuild(); }, 'sm');
const soundBtn = iconButton(s.muted ? 'mute' : 'speaker', () => soundPop(), 'Sound');
const viewBtn = iconButton('eye', () => viewPop(), 'What to show');
const settingsBtn = iconButton('sliders', () => openSourceSettings(), 'Source settings');
settingsBtn.disabled = true;
const gearBtn = iconButton('gear', () => openPanel(), 'Monitor settings');
// Record: an icon button like the others, red with the time while it records.
const recBtn = h('button.icon-btn.rec-btn', { title: 'Record' }, icon('record'), h('span.rec-time')) as HTMLButtonElement;
const f = frame('Studio Monitor', {
  center: h('div.center-ctl', srcPopup.el, layoutPopup.el),
  right: [mode.el, recBtn, soundBtn, viewBtn, settingsBtn, gearBtn, iconButton('fullScreen', () => setFs(true), 'Full screen (F11)'), ...(borderless ? [iconButton('x', () => void nt.call('closeWindow'), 'Close')] : [])],
});
if (borderless) document.body.classList.add('borderless');
const canvas = h('canvas.video');
const overlay = h('div.mon-overlay');
const empty = h('div.mon-empty');
f.body.className = 'body mon';
f.body.append(canvas, overlay, empty);
let gl: VideoGL;
try { gl = new VideoGL(canvas); } catch (e) { empty.textContent = (e as Error).message; throw e; }
const ndiErr = ndi().error;
if (ndiErr) toast(`NDI could not start: ${ndiErr}`, 'bad');

// ---- what's shown -------------------------------------------------------------------------------------------------
/** In the multiviewer, a tile being looked at alone (its source), else ''. */
let solo = '';
let single: Feed | null = null;
/** Output › Overlay source: drawn over the picture. */
let overFeed: Feed | null = null;
let tileFeeds: (Feed | null)[] = [];
let heard: Feed | null = null;

function rebuild(): void {
  const singleSrc = s.mode === 'single' ? s.source : solo;
  srcPopup.el.hidden = s.mode !== 'single';
  layoutPopup.el.hidden = s.mode !== 'multi' || !!solo;
  // Single (or a tile alone): one full-quality feed.
  const low = s.mode === 'single' && s.lowBandwidth;
  const want = singleSrc ? `${low ? 'L' : 'H'}|${singleSrc}` : '';
  if (single?.key !== want) {
    feeds.release(single, gl);
    single = singleSrc ? feeds.get(singleSrc, low) : null;
  }
  // A second source over the first (Output › Overlay source), in Single only.
  const overSrc = (s.mode === 'single' || solo) && s.overlaySource && s.overlaySource !== singleSrc ? s.overlaySource : '';
  if ((overFeed?.source ?? '') !== overSrc) {
    feeds.release(overFeed, gl);
    overFeed = overSrc ? feeds.get(overSrc, false) : null;
  }
  // Multiviewer tiles (kept while a tile is alone, so going back is instant).
  const n = s.mode === 'multi' ? LAYOUTS.find((l) => l.id === s.layout)?.tiles ?? 4 : 0;
  const next: (Feed | null)[] = [];
  for (let i = 0; i < n; i++) {
    const src = s.tiles[i] ?? '';
    const key = src ? `${s.fullTiles ? 'H' : 'L'}|${src}` : '';
    const old = tileFeeds[i];
    if (old && old.key === key) { next.push(old); tileFeeds[i] = null; continue; }
    next.push(src ? feeds.get(src, !s.fullTiles) : null);
  }
  for (const old of tileFeeds) feeds.release(old, gl);
  tileFeeds = next;
  if (s.audioTile >= n) s.audioTile = 0;
  const nextHeard = solo || s.mode === 'single' ? single : tileFeeds[s.audioTile] ?? null;
  if (nextHeard !== heard) { heard = nextHeard; heard?.rx.readAudio?.(); player.flush(); }
  for (const fd of feeds.all()) fd.rx.setTally(s.tally && fd !== overFeed && (fd === single || tileFeeds.includes(fd)), false);
  void nt.call('setOnTop', s.onTop);
  applyAudio();
  ndiOutput();
  buildOverlay();
  status();
  if (!rec?.recording) showRecord();
}

/** Sound: gain, which channels go where, and how far behind it plays (with the picture's delay, or its own). */
function applyAudio(): void {
  player.setGainDb(s.gainDb);
  player.setMatrix(s.route[0].length === 1 && s.route[0][0] === 0 && s.route[1].length === 1 && s.route[1][0] === 1 ? null : s.route);
  const delay = (s.audioFollowsVideo ? videoDelay() : s.audioDelay) / 1000;
  if (s.lowestLatency && !delay) player.setLatency(0.02, 0.08);
  else player.setLatency(Math.max(0.06, delay), Math.max(0.06, delay) + 0.2);
}
const videoDelay = () => (s.lowestLatency ? 0 : s.videoDelay);

// ---- NDI output: what the monitor shows, as an NDI source ------------------------------------------------------------
let out: NdiSender | null = null;
let outName = '';
const outFps = { n: 30, d: 1 };
let outBuf: Uint8Array = new Uint8Array(0);
let outFlip: Uint8Array = new Uint8Array(0);
let outAt = 0;
function ndiOutput(): void {
  const name = (s.ndiOutName || windowTitle).trim();
  if (!s.ndiOut || !ndi().ndi) { out?.destroy(); out = null; outName = ''; return; }
  if (out && outName === name) return;
  out?.destroy();
  const lib = ndi().ndi!;
  try { out = new lib.Sender(name, { idleMs: 0 }); outName = name; } catch (e) { out = null; toast((e as Error).message, 'bad'); }
}

// ---- overlays: names, meters, safe areas -----------------------------------------------------------------------------
interface Box { el: HTMLElement; name: HTMLElement; info: HTMLElement; meters: HTMLElement; msg: HTMLElement; rel: { el: HTMLElement; a: HTMLElement; v: HTMLElement; shown: [number, number] }; feed: () => Feed | null; index: number }
let boxes: Box[] = [];

/** The meters: all channels, or a chosen pair; with a scale beside them in Single when chosen. */
function meterEls(el: HTMLElement, all: number[], multi: boolean): void {
  const first = s.meterChannels === 'all' ? 0 : Math.max(0, Number(s.meterChannels) - 1);
  const levels = s.meterChannels === 'all' ? all.slice(0, 16) : [all[first] ?? 0, all[first + 1] ?? 0];
  const n = Math.max(2, levels.length);
  const scale = !multi && s.meterScale !== 'none' ? s.meterScale : '';
  if (el.dataset.scale !== scale) {
    el.dataset.scale = scale;
    el.textContent = '';
    if (scale) el.append(h('div.mtr-scale', ...[0, -6, -12, -18, -20, -30, -40, -50].filter((d) => scale === 'dbfs' ? d !== -20 : true).map((d) => h('span', { style: `bottom:${((d + 60) / 60) * 100}%` }, scale === 'dbvu' ? `${d + 20 > 0 ? '+' : ''}${d + 20}` : String(d)))));
  }
  const bars = [...el.querySelectorAll<HTMLElement>(':scope > .mtr')];
  for (let i = bars.length; i < n; i++) el.append(h('div.mtr', h('i')));
  for (let i = n; i < bars.length; i++) bars[i].remove();
  const now = [...el.querySelectorAll<HTMLElement>(':scope > .mtr')];
  for (let i = 0; i < n; i++) {
    const v = Math.min(1, Math.max(0, levels[i] ?? 0));
    // -60 dBFS at the bottom, 0 at the top.
    const db = v > 0.001 ? 20 * Math.log10(v) : -60;
    const bar = now[i].firstElementChild as HTMLElement;
    bar.style.height = `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100))}%`;
    bar.classList.toggle('hot', db > -9);
    bar.classList.toggle('over', db > -1);
  }
}

function buildOverlay(): void {
  overlay.textContent = '';
  boxes = [];
  const make = (index: number, feed: () => Feed | null, multi: boolean) => {
    const name = h('div.tile-name');
    const info = h('div.tile-info');
    const meters = h('div.meters');
    const msg = h('div.tile-msg');
    // Connection reliability: an audio and a video bar, as in NDI Studio Monitor.
    const relA = h('i');
    const relV = h('i');
    const relEl = h('div.tile-rel', h('div.rel-bar', h('b', 'A'), relA), h('div.rel-bar', h('b', 'V'), relV));
    const el = h('div.tile' + (multi ? '.multi' : ''), msg, h('div.tile-bottom', name, info), meters, relEl);
    if (multi) {
      el.addEventListener('click', () => { if (s.audioTile !== index) { s.audioTile = index; save(); rebuild(); } });
      el.addEventListener('dblclick', (e) => { e.stopPropagation(); const src = s.tiles[index]; if (src) seeAlone(src); });
      el.addEventListener('contextmenu', (e) => { e.preventDefault(); tileMenu(index, { x: e.clientX, y: e.clientY }); });
      name.addEventListener('click', (e) => { e.stopPropagation(); tileMenu(index, name); });
    }
    overlay.append(el);
    boxes.push({ el, name, info, meters, msg, rel: { el: relEl, a: relA, v: relV, shown: [0, 0] }, feed, index });
    return el;
  };
  if (s.mode === 'single' || solo) {
    // Inside the picture's box, so they're placed against the picture and not the window.
    const el = make(0, () => single, false);
    // Guides only over a picture.
    if (!single) { layout(); return; }
    if (s.safeArea === 'ebu') el.append(h('div.safe', { style: 'inset:3.5%' }), h('div.safe.inner', { style: 'inset:5%' }));
    else if (s.safeArea === 'smpte') el.append(h('div.safe', { style: 'inset:5%' }), h('div.safe.inner', { style: 'inset:10%' }));
    else if (s.safeArea === '4:3') el.append(h('div.safe.inner', { style: 'inset:0 12.5%' }));
    else if (s.safeArea === '14:9') el.append(h('div.safe.inner', { style: 'inset:0 6.25%' }));
    if (s.centreCross) el.append(h('div.cross'));
  } else {
    tileFeeds.forEach((_, i) => make(i, () => tileFeeds[i], true));
  }
  layout();
}

/** Places the boxes over the pictures. */
function layout(): void {
  const W = f.body.clientWidth, H = f.body.clientHeight;
  if (s.mode === 'single' || solo) {
    const fd = single;
    const sz = fd ? gl.size(fd.key) : null;
    const field = fd?.stats?.frameFormat === 'field0' || fd?.stats?.frameFormat === 'field1';
    const pw = sz?.w ?? 16, ph = (sz?.h ?? 9) * (field ? 2 : 1);
    const dpr = devicePixelRatio || 1;
    let r = !s.scaleToWindow && sz ? { x: (W - pw / dpr) / 2, y: (H - ph / dpr) / 2, w: pw / dpr, h: ph / dpr } : VideoGL.fit({ x: 0, y: 0, w: W, h: H }, pw, ph);
    // Pixel for pixel, a picture bigger than the window is cut to it, and so are the boxes over it.
    if (r.x < 0 || r.y < 0) { const x = Math.max(0, r.x), y = Math.max(0, r.y); r = { x, y, w: Math.min(W, r.x + r.w) - x, h: Math.min(H, r.y + r.h) - y }; }
    for (const el of overlay.children as HTMLCollectionOf<HTMLElement>) Object.assign(el.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
    return;
  }
  const st = stage(W, H);
  const cs = cells(s.layout);
  boxes.forEach((b, i) => {
    const c = cs[i];
    Object.assign(b.el.style, { left: `${st.x + c.x * st.w}px`, top: `${st.y + c.y * st.h}px`, width: `${c.w * st.w}px`, height: `${c.h * st.h}px` });
  });
}
new ResizeObserver(layout).observe(f.body);

function tileMenu(i: number, at: HTMLElement | { x: number; y: number }): void {
  // The sources under the computer each comes from, by their own names; the tile's own one is ticked.
  const items: (MenuItem | null)[] = [];
  const byMachine = new Map<string, string[]>();
  for (const src of sources()) {
    const m = splitName(src.name).machine || 'Other';
    byMachine.set(m, [...(byMachine.get(m) ?? []), src.name]);
  }
  for (const [m, names] of [...byMachine].sort(([a], [b]) => a.localeCompare(b))) {
    items.push({ label: m, disabled: true });
    for (const n of names.sort((a, b) => splitName(a).name.localeCompare(splitName(b).name, undefined, { numeric: true }))) items.push({ label: splitName(n).name, onClick: () => setTile(i, n), shortcut: s.tiles[i] === n ? '✓' : undefined });
  }
  if (!byMachine.size) items.push({ label: 'No NDI sources found', disabled: true });
  items.push(null, { label: 'Hear this tile', onClick: () => { s.audioTile = i; save(); rebuild(); } });
  if (s.tiles[i]) items.push({ label: 'See it alone', onClick: () => seeAlone(s.tiles[i]) }, { label: 'Empty this tile', onClick: () => setTile(i, '') });
  menu(at, items);
  // Computers as headings, their sources set in under them.
  const m = document.body.lastElementChild as HTMLElement;
  m.classList.add('src-menu');
  for (const b of m.querySelectorAll<HTMLButtonElement>('button')) {
    if (b.disabled && byMachine.has(b.textContent ?? '')) b.classList.add('menu-head');
    else if (!b.disabled && [...byMachine.values()].flat().some((n) => splitName(n).name === b.firstChild?.textContent)) b.classList.add('menu-src');
  }
}
function setTile(i: number, src: string): void {
  while (s.tiles.length <= i) s.tiles.push('');
  s.tiles[i] = src;
  save();
  rebuild();
}

// ---- popovers -----------------------------------------------------------------------------------------------------
async function soundPop(): Promise<void> {
  const outs = await outputs();
  const out = popup([{ value: '', label: 'System default' }, ...(s.output && !outs.includes(s.output) ? [{ value: s.output, label: `${s.output} (not connected)` }] : []), ...outs.map((o) => ({ value: o, label: o }))], s.output, (v) => { s.output = v; save(); void player.setOutput(v); });
  const vol = slider(s.volume, 0, 1, 0.01, (v) => { s.volume = v; save(); player.setVolume(s.volume, s.muted); });
  const mute = toggle(s.muted, (v) => { s.muted = v; save(); player.setVolume(s.volume, s.muted); soundBtn.replaceChildren(icon(v ? 'mute' : 'speaker')); }, { cls: 'sm' });
  popover(soundBtn, h('div.pop-form', h('div.pop-title', 'Sound'), h('label.pop-row', h('span', 'Output'), out.el), h('label.pop-row', h('span', 'Volume'), vol.el), h('label.pop-row', h('span', 'Mute'), mute.el),
    s.mode === 'multi' ? h('p.pop-note', 'Click a tile to hear it.') : null), { width: 300, align: 'end' });
}

function viewPop(): void {
  const t = (label: string, k: keyof State, note = '') => h('label.pop-row', h('span', label, note ? h('small', note) : null), toggle(s[k] as boolean, (v) => { (s[k] as boolean) = v; save(); rebuild(); }, { cls: 'sm' }).el);
  popover(viewBtn, h('div.pop-form', h('div.pop-title', 'Show'),
    t('Source names', 'showName'), t('Sound meters', 'showMeters'), t('Picture size and rate', 'showInfo'),
    t('Connection reliability', 'showReliability'), t('Tally', 'showTally', 'A red or green border when a switcher has the source on program or preview'), t('Centre cross', 'centreCross', 'Single only'),
    h('label.pop-row', h('span', 'Safe areas', h('small', 'Single only')), popup(SAFE_AREAS, s.safeArea, (v) => { s.safeArea = v as SafeArea; save(); rebuild(); }).el),
    h('div.pop-title', 'Window'), t('Always on top', 'onTop'),
    h('div.pop-title', 'Sources'), t('Full quality tiles', 'fullTiles', 'Multiviewer: uses more network and CPU'), t('Light their tally', 'tally', 'Tells the sources they’re on program')), { width: 340, align: 'end' });
}

// ---- the settings panel (the gear): NDI Studio Monitor's Video, Audio and Output, with Recording and Web control --------
const panelPages: Record<string, { label: string; icon: string; build: () => Promise<HTMLElement[]> | HTMLElement[] }> = {};
let panelPage = 'video';
let panelEl: HTMLElement | null = null;
const prow = (label: Child, ctrl: Child | Child[], note: Child = '') => h('div.s-row', h('div.s-label', h('div', label, note ? h('div.s-cap', note) : null)), h('div.s-ctrl', ...(Array.isArray(ctrl) ? ctrl : [ctrl])));
const psection = (t: string, rows: (HTMLElement | null)[], sub: Child = '') => h('section.s-section', h('div.s-head', h('h2', t), sub ? h('p', sub) : null), h('div.s-group', ...rows.filter(Boolean) as HTMLElement[]));
/** A switch for a setting; `then` runs after it's saved (rebuild by default). */
const pswitch = (k: keyof State, then: () => void = rebuild) => toggle(s[k] as boolean, (v) => { (s[k] as boolean) = v; save(); then(); renderPanel(); }, { cls: 's-switch' }).el;
/** A number field with units, kept to min..max. */
function pnumber(k: keyof State, min: number, max: number, unit: string, then: () => void = rebuild, disabled = false): HTMLElement {
  const fld = textField(String(s[k]), (v) => {
    const n = Math.round(Number(v));
    (s[k] as number) = Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : (s[k] as number);
    fld.set(String(s[k]));
    save();
    then();
  }, { cls: 's-field num' });
  (fld.el as HTMLInputElement).disabled = disabled;
  return h('span.with-unit', fld.el, h('span.s-dim', unit));
}

panelPages.video = { label: 'Video', icon: 'video', build: () => [
  psection('Picture', [
    prow('Video delay', pnumber('videoDelay', 0, 1000, 'ms', rebuild, s.lowestLatency), s.lowestLatency ? 'Off while Lowest latency is on' : 'Up to a second, to line the picture up with sound from elsewhere'),
    prow('Lowest latency', pswitch('lowestLatency'), 'Shows each frame and plays the sound the moment it comes, with no delay'),
    prow('Deinterlace', pswitch('deinterlace'), 'Blends the two fields of interlaced sources'),
    prow('Low bandwidth', pswitch('lowBandwidth'), 'Single: NDI’s small proxy picture, for slow networks'),
  ]),
  psection('Show', [
    prow('Alpha channel', pswitch('showAlpha', () => undefined), 'The source’s transparency as black and white'),
    prow('Checkerboard', pswitch('checkerboard', () => undefined), 'Transparent parts over a checkerboard'),
    prow('Flip horizontal', pswitch('flipH', () => undefined)),
    prow('Flip vertical', pswitch('flipV', () => undefined)),
  ]),
  psection('Over the picture', [
    prow('Safe areas', popup(SAFE_AREAS, s.safeArea, (v) => { s.safeArea = v as SafeArea; save(); rebuild(); }).el, 'Single only'),
    prow('Centre cross', pswitch('centreCross'), 'Single only'),
    prow('Tally', pswitch('showTally', () => undefined), 'A red border when a switcher has the source on program, green on preview'),
    prow('Connection reliability', pswitch('showReliability', () => undefined)),
    prow('Picture size and rate', pswitch('showInfo', () => undefined)),
    prow('Source names', pswitch('showName', () => undefined)),
  ]),
] };

panelPages.audio = { label: 'Audio', icon: 'speaker', build: async () => {
  const outs = await outputs();
  const st = heard?.stats;
  const chans = Math.max(2, Math.min(16, st?.channels ?? 2));
  // Which source channel goes to the left (1) and right (2) of the output.
  const grid = h('div.route-grid', { style: `grid-template-columns: auto repeat(${chans}, 28px)` },
    h('span'), ...Array.from({ length: chans }, (_, c) => h('span.s-dim', `In ${c + 1}`)),
    ...[0, 1].flatMap((o) => [h('span.s-dim', o ? 'Right' : 'Left'), ...Array.from({ length: chans }, (_, c) => {
      const box = h('input', { type: 'checkbox' }) as HTMLInputElement;
      box.checked = s.route[o].includes(c);
      box.addEventListener('change', () => { s.route[o] = box.checked ? [...new Set([...s.route[o], c])].sort((a, b) => a - b) : s.route[o].filter((x) => x !== c); save(); applyAudio(); });
      return box;
    })]));
  const pairs = Array.from({ length: Math.ceil(chans / 2) }, (_, i) => ({ value: String(i * 2 + 1), label: `Channels ${i * 2 + 1} and ${i * 2 + 2}` }));
  return [
    psection('Output', [
      prow('Plays on', popup([{ value: '', label: 'System default' }, ...(s.output && !outs.includes(s.output) ? [{ value: s.output, label: `${s.output} (not connected)` }] : []), ...outs.map((o) => ({ value: o, label: o }))], s.output, (v) => { s.output = v; save(); void player.setOutput(v); }).el),
      prow('Gain', h('span.with-unit', slider(s.gainDb, -20, 20, 1, (v) => { s.gainDb = v; save(); applyAudio(); gainVal.textContent = `${v > 0 ? '+' : ''}${v} dB`; }).el, (gainVal = h('span.s-dim.gain-val', `${s.gainDb > 0 ? '+' : ''}${s.gainDb} dB`)))),
      prow('Mute', pswitch('muted', () => { player.setVolume(s.volume, s.muted); soundBtn.replaceChildren(icon(s.muted ? 'mute' : 'speaker')); })),
    ]),
    psection('Delay', [
      prow('Follows the video delay', pswitch('audioFollowsVideo', applyAudio)),
      prow('Audio delay', pnumber('audioDelay', 0, 2000, 'ms', applyAudio, s.audioFollowsVideo), s.audioFollowsVideo ? `Now ${videoDelay()} ms, with the picture` : 'Up to two seconds'),
    ]),
    psection('Meters', [
      prow('Show meters', pswitch('showMeters', () => undefined)),
      prow('Scale', popup([{ value: 'none', label: 'None' }, { value: 'dbfs', label: 'dBFS' }, { value: 'dbvu', label: 'dBVU (0 = −20 dBFS)' }], s.meterScale, (v) => { s.meterScale = v as State['meterScale']; save(); }).el, 'Single only'),
      prow('Channels', popup([{ value: 'all', label: 'All' }, ...pairs], s.meterChannels, (v) => { s.meterChannels = v; save(); }).el),
    ]),
    psection('Channels to the output', [h('div.s-row', grid)], st?.channels ? `The source has ${st.channels} channel${st.channels === 1 ? '' : 's'}. Ticked ones are mixed into the left and right.` : 'Shown for the source being heard, once it has sound.'),
  ];
} };
let gainVal: HTMLElement;

panelPages.output = { label: 'Output', icon: 'popOut', build: async () => {
  const displays = (await call<{ id: string; label: string }[]>('displays')) ?? [];
  const quadrant = (q: 'tl' | 'tr' | 'bl' | 'br', label: string) => button(label, () => void nt.call('moveToQuadrant', q), 'sm');
  const nameFld = textField(s.ndiOutName, (v) => { s.ndiOutName = v.trim(); save(); ndiOutput(); }, { placeholder: windowTitle, cls: 's-field' });
  const overlaySrc = sourcePopup(s.overlaySource, (v) => { s.overlaySource = v; save(); rebuild(); }, { none: 'None' });
  return [
    psection('Window', [
      prow('Show on', popup([{ value: '', label: 'A window' }, ...displays.map((d) => ({ value: d.id, label: `${d.label}, full screen` }))], s.display, (v) => { s.display = v; save(); void nt.call('showOnDisplay', v); if (!v && fs) setFs(false); }).el),
      prow('Scale to the window', pswitch('scaleToWindow', () => { buildOverlay(); }), 'Off: pixel for pixel, in the middle'),
      prow('Always on top', pswitch('onTop')),
      prow('Hide window border', pswitch('hideBorder', () => void nt.call('setBorder', s.hideBorder)), 'The window opens again without the desktop’s frame'),
      prow('Move to a quarter of the screen', [quadrant('tl', 'Top left'), quadrant('tr', 'Top right'), quadrant('bl', 'Bottom left'), quadrant('br', 'Bottom right')]),
    ]),
    psection('NDI output', [
      prow('Send as an NDI source', pswitch('ndiOut', ndiOutput), s.mode === 'multi' ? 'The multiviewer’s picture (without names and meters), at 30 frames a second, with the heard tile’s sound' : 'The source as shown, with its sound'),
      prow('Source name', nameFld.el, 'Other NDI apps see it after this computer’s name'),
    ]),
    psection('Overlay source', [
      prow('Source', overlaySrc.el, 'Single only'),
      prow('Shown as', popup([{ value: 'pip', label: 'Picture in picture' }, { value: 'alpha', label: 'Over the picture, by its alpha' }], s.overlayMode, (v) => { s.overlayMode = v as State['overlayMode']; save(); }).el),
    ]),
  ];
} };

// ---- recording: NDI's recorder, in the main process; this window shows how it's going --------------------------------------
interface RecordState { recording: boolean; started: boolean; source: string; file: string; frames: number; seconds: number; vuDb: number; error: string }
let rec: RecordState | null = null;
let lastFile = '';
/** What's recorded: the source shown, or in the multiviewer the tile being heard. */
const recordSource = () => (s.mode === 'single' ? s.source : solo || s.tiles[s.audioTile] || '');
const hms = (t: number) => { const x = Math.floor(t); const p = (n: number) => String(n).padStart(2, '0'); return `${p(Math.floor(x / 3600))}:${p(Math.floor(x / 60) % 60)}:${p(x % 60)}`; };
function showRecord(): void {
  const on = !!rec?.recording;
  recBtn.classList.toggle('on', on);
  recBtn.title = on ? `Stop recording ${splitName(rec!.source).name}` : recordSource() ? `Record ${splitName(recordSource()).name}` : 'Record (choose a source first)';
  (recBtn.querySelector('.rec-time') as HTMLElement).textContent = on ? (rec!.started ? hms(rec!.seconds) : 'Starting…') : '';
  if (panelEl && panelPage === 'record') void renderPanel();
}
recBtn.addEventListener('click', () => {
  if (rec?.recording) { void call('recordStop'); return; }
  const src = recordSource();
  if (!src) { toast('Choose a source to record', 'bad'); return; }
  void call<RecordState>('recordStart', src).then((st) => { if (st) { rec = st; showRecord(); } });
});
nt.on('record', ((st: RecordState) => {
  const was = rec?.recording;
  rec = st;
  if (st.file) lastFile = st.file;
  if (was && !st.recording) toast(st.error || `Recorded ${Math.round(st.seconds)} s to ${st.file.split('/').pop()}`, st.error ? 'bad' : 'ok');
  showRecord();
}) as never);
void call<{ state: RecordState | null }>('recordState').then((r) => { rec = r?.state ?? null; showRecord(); });

panelPages.record = { label: 'Recording', icon: 'record', build: async () => {
  const r = await call<{ available: boolean; folder: string }>('recordState');
  const tidy = (p: string) => p.replace(/^\/home\/[^/]+/, '~');
  const folder = h('span.s-dim.path', { title: r?.folder ?? '' }, tidy(r?.folder ?? ''));
  return [
    psection('Recording', [
      prow('Record into', [folder, button('Change…', () => void call<string>('recordFolderPick').then((f) => { if (f) { folder.textContent = tidy(f); folder.title = f; } }), 'sm')]),
      prow(rec?.recording ? `Recording ${splitName(rec.source).name}` : 'Not recording',
        button(rec?.recording ? 'Stop' : 'Record', () => recBtn.click(), rec?.recording ? 'sm' : 'sm primary'),
        rec?.recording ? (rec.started ? `${hms(rec.seconds)}  ·  ${rec.frames} frames  ·  ${rec.file}` : 'Waiting for the source’s sound and picture') : recordSource() ? `The record button records ${splitName(recordSource()).name}` : 'Choose a source first'),
      lastFile ? prow('Last recording', button('Open its folder', () => void call('recordShow', lastFile), 'sm'), lastFile) : null,
      r && !r.available ? prow(h('span.s-warn', 'This copy of the app has no NDI recorder in it'), '') : null,
    ], 'NDI’s recorder writes the source as it comes, without re-encoding, into a QuickTime (.mov) file.'),
  ];
} };

// ---- web control: this monitor told to the page, and the page's commands done here ----------------------------------------
interface WebInfo { on: boolean; port: number; showUrl: boolean; urls: string[]; error: string; qr: string }
let webInfo: WebInfo | null = null;
let reported = '';
function report(): void {
  const r = {
    title: windowTitle, mode: s.mode, source: s.source, layout: s.layout, tiles: s.tiles, tileCount: LAYOUTS.find((l) => l.id === s.layout)?.tiles ?? 4,
    layouts: LAYOUTS.map((l) => ({ id: l.id, label: l.label })), audioTile: s.audioTile, muted: s.muted, volume: s.volume,
    recording: !!rec?.recording, recordSeconds: rec?.seconds ?? 0, fullscreen: fs,
  };
  const j = JSON.stringify(r);
  if (j === reported) return;
  reported = j;
  void nt.call('monitorReport', r);
}
setInterval(report, 1000);
nt.on('web', ((c: { info?: WebInfo; source?: string; mode?: 'single' | 'multi'; layout?: string; tile?: { index: number; source: string }; audioTile?: number; muted?: boolean; volume?: number; record?: boolean; fullscreen?: boolean }) => {
  if (c.info) { webInfo = c.info; status(); if (panelEl && panelPage === 'web') void renderPanel(); return; }
  if (c.source !== undefined) { s.source = c.source; srcPopup.set(c.source); }
  if (c.mode) { s.mode = c.mode; solo = ''; mode.set(c.mode); }
  if (c.layout && LAYOUTS.some((l) => l.id === c.layout)) { s.layout = c.layout; layoutPopup.set(LAYOUTS.map((l) => ({ value: l.id, label: l.label })), c.layout); }
  if (c.tile) { while (s.tiles.length <= c.tile.index) s.tiles.push(''); s.tiles[c.tile.index] = c.tile.source; }
  if (c.audioTile !== undefined) s.audioTile = c.audioTile;
  if (c.muted !== undefined || c.volume !== undefined) {
    if (c.muted !== undefined) s.muted = c.muted;
    if (c.volume !== undefined) s.volume = c.volume;
    player.setVolume(s.volume, s.muted);
    soundBtn.replaceChildren(icon(s.muted ? 'mute' : 'speaker'));
  }
  if (c.record !== undefined && c.record !== !!rec?.recording) recBtn.click();
  if (c.fullscreen !== undefined && c.fullscreen !== fs) setFs(c.fullscreen);
  save();
  rebuild();
  report();
}) as never);
void call<WebInfo>('webInfo').then((i) => { webInfo = i ?? null; status(); });

panelPages.web = { label: 'Web control', icon: 'globe', build: async () => {
  const i = (await call<WebInfo>('webInfo')) ?? webInfo;
  const set = (p: Partial<WebInfo>) => void call<WebInfo>('webSet', p).then((x) => { if (x) { webInfo = x; void renderPanel(); status(); } });
  const portFld = textField(String(i?.port ?? 8090), (v) => set({ port: Number(v) }), { cls: 's-field num' });
  const qr = h('div.web-qr');
  if (i?.qr) qr.innerHTML = i.qr;
  return [
    psection('Web control', [
      prow('Allow web control', toggle(!!i?.on, (v) => set({ on: v }), { cls: 's-switch' }).el, 'For every Studio Monitor in this app'),
      prow('Port', portFld.el),
      prow('Show the address on monitors', toggle(i?.showUrl ?? true, (v) => set({ showUrl: v }), { cls: 's-switch' }).el, 'With a QR code, while a monitor shows nothing'),
      i?.error ? prow(h('span.s-warn', i.error), '') : null,
      ...(i?.on ? (i.urls.length ? i.urls : ['']).map((u) => prow(u ? h('span.s-code', u) : 'This computer has no network address now', u ? button('Open', () => void call('openExternal', u), 'sm') : '')) : []),
      i?.on && i.qr ? h('div.s-row', qr) : null,
    ], 'Choose sources, switch to the multiviewer, change the sound, record and go full screen from a browser on another computer or phone. Anyone who can reach this computer can use it.'),
  ];
} };

/** The panel over the picture, on the page chosen. */
async function renderPanel(): Promise<void> {
  if (!panelEl) return;
  const side = panelEl.querySelector('.s-sidebar')!;
  side.textContent = '';
  for (const [k, p] of Object.entries(panelPages)) {
    const b = h('button.s-tab' + (k === panelPage ? '.active' : ''), icon(p.icon), p.label);
    b.addEventListener('click', () => { panelPage = k; void renderPanel(); });
    side.append(b);
  }
  const scroll = panelEl.querySelector('.s-scroll')!;
  const top = scroll.scrollTop;
  scroll.replaceChildren(h('div.s-pane', ...(await panelPages[panelPage].build())));
  scroll.scrollTop = top;
}
function openPanel(page?: string): void {
  if (page) panelPage = page;
  if (panelEl) { void renderPanel(); return; }
  const close = iconButton('x', () => closePanel(), 'Close');
  panelEl = h('div.mon-panel', h('div.mon-panel-head', h('h1', 'Monitor settings'), close), h('div.s-window', h('div.s-sidebar'), h('div.s-content', h('div.s-scroll'))));
  f.body.append(panelEl);
  void renderPanel();
}
function closePanel(): void { panelEl?.remove(); panelEl = null; }

// Source settings are the heard source's: the one in Single, the chosen tile in Multiviewer.
function openSourceSettings(): void {
  const fd = heard;
  if (fd?.web) void call('openExternal', fd.web);
}
// A source's settings page is learnt after it connects, so the button follows it.
setInterval(() => {
  const fd = heard;
  settingsBtn.disabled = !fd?.web;
  settingsBtn.title = fd?.web ? `Source settings: ${splitName(fd.source).name}` : fd ? 'This source has no settings page' : 'Source settings';
}, 1000);

// ---- full screen, keys, cursor ---------------------------------------------------------------------------------------
let fs = false;
const setFs = (on: boolean) => { fs = on; document.body.classList.toggle('fs', on); void nt.call('setFullScreen', on); setTimeout(layout, 50); };
window.addEventListener('resize', () => void nt.call<boolean>('isFullScreen').then((v) => { if (v !== fs) { fs = v; document.body.classList.toggle('fs', v); } layout(); }));
addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).closest('input, select, textarea')) return;
  if (panelEl && e.key !== 'Escape') return;
  if (e.key === 'F11' || (e.key === 'f' && !e.ctrlKey)) { e.preventDefault(); setFs(!fs); }
  else if (e.key === 'Escape') { if (panelEl) closePanel(); else if (solo) { solo = ''; rebuild(); } else if (fs) setFs(false); }
  else if (e.key === 'm') { s.muted = !s.muted; save(); player.setVolume(s.volume, s.muted); soundBtn.replaceChildren(icon(s.muted ? 'mute' : 'speaker')); }
  else if (s.mode === 'multi' && /^[1-9]$/.test(e.key) && Number(e.key) <= tileFeeds.length) { s.audioTile = Number(e.key) - 1; save(); rebuild(); }
});
f.body.addEventListener('dblclick', (e) => { if ((e.target as HTMLElement).closest('.mon-panel')) return; if (s.mode === 'single') setFs(!fs); else if (solo) { solo = ''; rebuild(); } });
let idle = 0;
addEventListener('mousemove', () => { document.body.classList.remove('idle'); clearTimeout(idle); idle = window.setTimeout(() => document.body.classList.add('idle'), 2500); });

// ---- the frame loop -----------------------------------------------------------------------------------------------
let lastStats = 0;
/** How a feed's picture is drawn, from the Video settings. */
function drawOpts(fd: Feed): DrawOptions {
  const ff = fd.stats?.frameFormat;
  return {
    flipH: s.flipH, flipV: s.flipV,
    alpha: s.showAlpha ? 'grey' : s.checkerboard ? 'checker' : 'none',
    deinterlace: s.deinterlace && ff === 'interleaved',
    field: ff === 'field0' || ff === 'field1',
    oneToOne: !s.scaleToWindow,
  };
}
everyFrame(() => {
  const now = performance.now();
  const single1 = s.mode === 'single' || !!solo;
  feeds.pump(gl, now, (fd, data, w, hh, fmt) => {
    // Single: NDI output is the source's own frames, as shown (after any delay).
    if (out && single1 && fd === single) out.sendVideo(data, w, hh, fmt, 0, fd.stats?.frameRate ? Math.round(fd.stats.frameRate * 1000) : 0, 1000);
  }, videoDelay());
  if (heard) {
    for (let a = heard.rx.readAudio?.(); a; a = null) {
      player.push(a);
      if (out) out.sendAudio(a.data, a.sampleRate, a.channels, a.samples);
    }
  }
  if (now - lastStats > 1000) { lastStats = now; feeds.refreshStats(); status(); }
  // Draw.
  const W = f.body.clientWidth, H = f.body.clientHeight;
  if (single1) {
    const items: { slot: string; rect: Rect; opts?: DrawOptions }[] = single ? [{ slot: single.key, rect: { x: 0, y: 0, w: W, h: H }, opts: drawOpts(single) }] : [];
    if (single && overFeed) {
      // Picture in picture: a quarter of the size, bottom right; or the whole picture, blended by its alpha.
      const sz = gl.size(single.key);
      const field = single.stats?.frameFormat === 'field0' || single.stats?.frameFormat === 'field1';
      const main = !s.scaleToWindow && sz ? { x: (W - sz.w / devicePixelRatio) / 2, y: (H - sz.h * (field ? 2 : 1) / devicePixelRatio) / 2, w: sz.w / devicePixelRatio, h: sz.h * (field ? 2 : 1) / devicePixelRatio } : VideoGL.fit({ x: 0, y: 0, w: W, h: H }, sz?.w ?? 16, (sz?.h ?? 9) * (field ? 2 : 1));
      const rect = s.overlayMode === 'pip' ? { x: main.x + main.w * 0.72, y: main.y + main.h * 0.72, w: main.w * 0.25, h: main.h * 0.25 } : main;
      items.push({ slot: overFeed.key, rect, opts: { ...drawOpts(overFeed), alpha: s.overlayMode === 'alpha' ? 'over' : 'none', oneToOne: false } });
    }
    gl.draw(items);
  } else {
    const st = stage(W, H);
    const cs = cells(s.layout);
    gl.draw(tileFeeds.map((fd, i) => fd ? { slot: fd.key, rect: { x: st.x + cs[i].x * st.w, y: st.y + cs[i].y * st.h, w: cs[i].w * st.w, h: cs[i].h * st.h }, opts: { ...drawOpts(fd), oneToOne: false } } : null).filter((x): x is NonNullable<typeof x> => !!x));
    // Multiviewer: NDI output is the whole window's picture (without the names and meters), at 30 a second.
    if (out && now - outAt >= 1000 / 30 - 2) {
      outAt = now;
      const px = gl.read(outBuf);
      outBuf = px.data;
      // Read bottom row first: turned the right way up.
      if (outFlip.length !== px.data.length) outFlip = new Uint8Array(px.data.length);
      const row = px.w * 4;
      for (let y = 0; y < px.h; y++) outFlip.set(px.data.subarray((px.h - 1 - y) * row, (px.h - y) * row), y * row);
      out.sendVideo(outFlip, px.w, px.h, 'RGBX', 0, outFps.n, outFps.d);
    }
  }
  // Overlays.
  for (const b of boxes) {
    const fd = b.feed();
    const multi = s.mode === 'multi' && !solo;
    const src = multi ? s.tiles[b.index] ?? '' : fd?.source ?? '';
    b.name.textContent = src ? splitName(src).name : multi ? `Tile ${b.index + 1}` : '';
    b.name.title = src;
    b.name.hidden = !s.showName && !!src;
    const waiting = !!fd && (!fd.last || now - fd.last > 2000);
    b.msg.textContent = !src ? (multi ? 'Right-click to choose a source' : '') : waiting ? (fd?.stats?.connected ? 'No picture' : 'Connecting…') : '';
    b.msg.hidden = !b.msg.textContent;
    b.meters.hidden = !s.showMeters || !fd;
    if (fd && s.showMeters) meterEls(b.meters, fd.meters, multi);
    const st = fd?.stats;
    b.info.textContent = s.showInfo && st?.width ? `${st.width}×${st.height}  ${st.fps ? st.fps.toFixed(2) : '–'} fps${st.channels ? `  ${st.channels} ch` : ''}` : '';
    b.el.classList.toggle('heard', multi && b.index === s.audioTile);
    // The tally the source says it has (a switcher put it on program or preview).
    const t = s.showTally ? fd?.stats?.tally : undefined;
    b.el.classList.toggle('on-program', !!t?.program);
    b.el.classList.toggle('on-preview', !!t?.preview && !t.program);
    b.rel.el.hidden = !s.showReliability || !src;
    if (s.showReliability && src) {
      const q = reliability(fd);
      // Eased, so the bars move rather than jump.
      b.rel.shown = [b.rel.shown[0] + (q.audio - b.rel.shown[0]) * 0.2, b.rel.shown[1] + (q.video - b.rel.shown[1]) * 0.2];
      b.rel.a.style.width = `${(1 - b.rel.shown[0]) * 100}%`;
      b.rel.v.style.width = `${(1 - b.rel.shown[1]) * 100}%`;
    }
  }
  if (s.mode === 'single' || solo) layoutSingleOnce();
});

// Single: the boxes follow the picture's shape once it's known.
let singleSize = '';
function layoutSingleOnce(): void {
  const sz = single ? gl.size(single.key) : null;
  const k = sz ? `${sz.w}x${sz.h}` : '';
  if (k !== singleSize) { singleSize = k; layout(); }
}

/** One tile filling the window, until Esc or a double-click. */
function seeAlone(src: string): void {
  solo = src;
  rebuild();
  toast('Esc or double-click to go back to the multiviewer');
}

function status(): void {
  const multi = s.mode === 'multi' && !solo;
  const fd = multi ? null : single;
  const connecting = fd && !fd.stats?.connected;
  empty.hidden = !!(multi || (fd && !connecting));
  empty.textContent = multi ? '' : fd ? (connecting ? `Connecting to ${splitName(fd.source).name}…` : '') : sources().length ? 'Choose a source at the top.' : 'Looking for NDI sources on the network…';
  // Showing nothing, with web control on: its address, as NDI Studio Monitor does.
  if (!multi && !fd && webInfo?.on && webInfo.showUrl && webInfo.urls[0]) {
    const qr = h('div.idle-qr');
    qr.innerHTML = webInfo.qr;
    empty.append(h('div.idle-web', qr, h('div', h('div.s-dim', 'Web control'), h('div', webInfo.urls[0]))));
  }
  const showing = multi ? tileFeeds.filter(Boolean).length : fd ? 1 : 0;
  setStatus(showing ? (multi ? `Multiviewer, ${showing} sources` : `Showing ${splitName(fd!.source).name}`) : '');
}

onSources(() => status());
addEventListener('beforeunload', () => { out?.destroy(); feeds.dispose(gl); void player.close(); });
// Output › Show on a screen, full screen: again as the window opens.
if (s.display) void nt.call('showOnDisplay', s.display);
rebuild();
