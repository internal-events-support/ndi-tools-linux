// Studio Monitor: one NDI source full size with its sound, or a multiviewer of many. Each window is its own monitor
// and remembers its sources, layout and options.
//
// Single: the source fills the window. Double-click or F11 for full screen; Esc leaves it.
// Multiviewer: tiles in a layout. Click a tile to hear it, double-click to see it alone (full quality), right-click
// to choose its source. The tiles use NDI's small proxy pictures unless "Full quality tiles" is on.
import { ICONS, everyFrame, h, icon, iconButton, menu, popover, popup, segmented, toggle, slider, type MenuItem } from '@neriftafu/app-core/ui/kit';
import { call, frame, onSources, setStatus, sourcePopup, sources, splitName, toast, toolState, windowTitle } from './common';
import { AudioPlayer, outputs } from './audio';
import { nt } from './env';
import { cells, LAYOUTS, stage } from './layouts';
import { ndi, Feeds, reliability, type Feed } from './receivers';
import { VideoGL } from './video';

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
  safeAreas: boolean;
  centreCross: boolean;
  showReliability: boolean;
  onTop: boolean;
  fullTiles: boolean;
  tally: boolean;
}

const { state: s, save } = await toolState<State>({
  mode: 'single', source: '', layout: '2x2', tiles: [], audioTile: 0, output: '', volume: 1, muted: false,
  showName: true, showMeters: true, showInfo: false, safeAreas: false, centreCross: false, showReliability: false, onTop: false, fullTiles: false, tally: false,
});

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
const f = frame('Studio Monitor', {
  center: h('div.center-ctl', srcPopup.el, layoutPopup.el),
  right: [mode.el, soundBtn, viewBtn, settingsBtn, iconButton('fullScreen', () => setFs(true), 'Full screen (F11)')],
});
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
let tileFeeds: (Feed | null)[] = [];
let heard: Feed | null = null;

function rebuild(): void {
  const singleSrc = s.mode === 'single' ? s.source : solo;
  srcPopup.el.hidden = s.mode !== 'single';
  layoutPopup.el.hidden = s.mode !== 'multi' || !!solo;
  // Single (or a tile alone): one full-quality feed.
  const want = singleSrc ? `H|${singleSrc}` : '';
  if (single?.key !== want) {
    feeds.release(single, gl);
    single = singleSrc ? feeds.get(singleSrc, false) : null;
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
  for (const fd of feeds.all()) fd.rx.setTally(s.tally && (fd === single || tileFeeds.includes(fd)), false);
  void nt.call('setOnTop', s.onTop);
  buildOverlay();
  status();
}

// ---- overlays: names, meters, safe areas -----------------------------------------------------------------------------
interface Box { el: HTMLElement; name: HTMLElement; info: HTMLElement; meters: HTMLElement; msg: HTMLElement; rel: { el: HTMLElement; a: HTMLElement; v: HTMLElement; shown: [number, number] }; feed: () => Feed | null; index: number }
let boxes: Box[] = [];

function meterEls(el: HTMLElement, levels: number[]): void {
  const n = Math.max(2, Math.min(8, levels.length));
  while (el.children.length < n) el.append(h('div.mtr', h('i')));
  while (el.children.length > n) el.lastElementChild!.remove();
  for (let i = 0; i < n; i++) {
    const v = Math.min(1, Math.max(0, levels[i] ?? 0));
    // -60 dBFS at the bottom, 0 at the top.
    const db = v > 0.001 ? 20 * Math.log10(v) : -60;
    const bar = (el.children[i] as HTMLElement).firstElementChild as HTMLElement;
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
    if (s.safeAreas) el.append(h('div.safe.action'), h('div.safe.title'));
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
    const r = VideoGL.fit({ x: 0, y: 0, w: W, h: H }, sz?.w ?? 16, sz?.h ?? 9);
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
    t('Connection reliability', 'showReliability'), t('Safe areas', 'safeAreas', 'Single only: 93% action, 90% graphics'), t('Centre cross', 'centreCross', 'Single only'),
    h('div.pop-title', 'Window'), t('Always on top', 'onTop'),
    h('div.pop-title', 'Sources'), t('Full quality tiles', 'fullTiles', 'Multiviewer: uses more network and CPU'), t('Light their tally', 'tally', 'Tells the sources they’re on program')), { width: 320, align: 'end' });
}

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
  if (e.key === 'F11' || (e.key === 'f' && !e.ctrlKey)) { e.preventDefault(); setFs(!fs); }
  else if (e.key === 'Escape') { if (solo) { solo = ''; rebuild(); } else if (fs) setFs(false); }
  else if (e.key === 'm') { s.muted = !s.muted; save(); player.setVolume(s.volume, s.muted); soundBtn.replaceChildren(icon(s.muted ? 'mute' : 'speaker')); }
  else if (s.mode === 'multi' && /^[1-9]$/.test(e.key) && Number(e.key) <= tileFeeds.length) { s.audioTile = Number(e.key) - 1; save(); rebuild(); }
});
f.body.addEventListener('dblclick', () => { if (s.mode === 'single') setFs(!fs); else if (solo) { solo = ''; rebuild(); } });
let idle = 0;
addEventListener('mousemove', () => { document.body.classList.remove('idle'); clearTimeout(idle); idle = window.setTimeout(() => document.body.classList.add('idle'), 2500); });

// ---- the frame loop -----------------------------------------------------------------------------------------------
let lastStats = 0;
everyFrame(() => {
  const now = performance.now();
  feeds.pump(gl, now);
  if (heard) { for (let a = heard.rx.readAudio?.(); a; a = null) player.push(a); }
  if (now - lastStats > 1000) { lastStats = now; feeds.refreshStats(); status(); }
  // Draw.
  const W = f.body.clientWidth, H = f.body.clientHeight;
  if (s.mode === 'single' || solo) {
    gl.draw(single ? [{ slot: single.key, rect: { x: 0, y: 0, w: W, h: H } }] : []);
  } else {
    const st = stage(W, H);
    const cs = cells(s.layout);
    gl.draw(tileFeeds.map((fd, i) => fd ? { slot: fd.key, rect: { x: st.x + cs[i].x * st.w, y: st.y + cs[i].y * st.h, w: cs[i].w * st.w, h: cs[i].h * st.h } } : null).filter((x): x is NonNullable<typeof x> => !!x));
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
    if (fd && s.showMeters) meterEls(b.meters, fd.meters);
    const st = fd?.stats;
    b.info.textContent = s.showInfo && st?.width ? `${st.width}×${st.height}  ${st.fps ? st.fps.toFixed(2) : '–'} fps${st.channels ? `  ${st.channels} ch` : ''}` : '';
    b.el.classList.toggle('heard', multi && b.index === s.audioTile);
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
  const showing = multi ? tileFeeds.filter(Boolean).length : fd ? 1 : 0;
  setStatus(showing ? (multi ? `Multiviewer, ${showing} sources` : `Showing ${splitName(fd!.source).name}`) : '');
}

onSources(() => status());
addEventListener('beforeunload', () => { feeds.dispose(gl); void player.close(); });
rebuild();
