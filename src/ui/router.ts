// Router: NDI sources of our own ("outputs") that pass whoever watches them on to one of eight chosen sources, switched
// at will, like NDI Router. Nothing is re-encoded: NDI's routing moves the receivers across (see the addon's Router).
// Pick an output, then a source to send it to. Presets keep every output's source, to recall in one click. The
// outputs exist while this window is open.
import { button, h, menu, textField, type MenuItem } from '@neriftafu/app-core/ui/kit';
import type { NdiRouter } from '@neriftafu/app-core/main/ndi';
import type { Source } from '../shared/types';
import { frame, onSources, sources, splitName, toast, toolState, windowTitle } from './common';
import { ndi, Feeds, type Feed } from './receivers';
import { VideoGL } from './video';

const SOURCES = 8, OUTPUTS = 4, PRESETS = 6;
interface State {
  /** The eight sources (full names), '' for an empty one. */
  sources: string[];
  /** Each output's name, and the source slot it goes to (−1: nowhere). */
  outputs: { name: string; route: number }[];
  presets: (number[] | null)[];
  selected: number;
}
const { state: s, save } = await toolState<State>({
  sources: Array(SOURCES).fill(''),
  outputs: Array.from({ length: OUTPUTS }, (_, i) => ({ name: `Router ${i + 1}`, route: -1 })),
  presets: Array(PRESETS).fill(null),
  selected: 0,
});
document.title = windowTitle;

const f = frame('Router');
const srcGrid = h('div.rt-sources');
const outGrid = h('div.rt-outputs');
const presetGrid = h('div.rt-presets');
const canvas = h('canvas.rt-preview-canvas') as HTMLCanvasElement;
const previewMsg = h('div.rt-preview-msg');
const previewName = h('div.rt-preview-name');
let storing = false;
const storeBtn = button('Store', () => { storing = !storing; render(); }, 'sm');
f.body.append(h('div.rt',
  h('section.rt-col', h('h2', 'Sources'), srcGrid),
  h('section.rt-preview', h('div.rt-preview-box', canvas, previewMsg), previewName),
  h('section.rt-col', h('h2', 'Outputs'), outGrid),
  h('section.rt-col.rt-presets-col', h('div.rt-head', h('h2', 'Presets'), storeBtn), presetGrid)));

// ---- the outputs: NDI routing sources ----------------------------------------------------------------------------------
const lib = ndi();
if (!lib.ndi) toast(`NDI could not start: ${lib.error}`, 'bad');
const routers: (NdiRouter | null)[] = [];
const routedTo: string[] = [];
function makeRouter(i: number): void {
  routers[i]?.destroy();
  routers[i] = null;
  routedTo[i] = '';
  if (!lib.ndi) return;
  try { routers[i] = new lib.ndi.Router(s.outputs[i].name.trim() || `Router ${i + 1}`); } catch (e) { toast((e as Error).message, 'bad'); }
}
/** Each output to its slot's source, where that's changed. */
function applyRoutes(): void {
  s.outputs.forEach((o, i) => {
    const r = routers[i];
    if (!r) return;
    const src = o.route >= 0 ? s.sources[o.route] ?? '' : '';
    if (src === routedTo[i]) return;
    routedTo[i] = src;
    if (src) r.change(src, sources().find((x) => x.name === src)?.address || undefined);
    else r.clear();
  });
}
for (let i = 0; i < OUTPUTS; i++) makeRouter(i);
applyRoutes();

// ---- what's shown -----------------------------------------------------------------------------------------------------
function chooseSource(slot: number, at: HTMLElement): void {
  const items: (MenuItem | null)[] = [];
  const byMachine = new Map<string, Source[]>();
  for (const x of sources()) { const m = splitName(x.name).machine || 'Other'; byMachine.set(m, [...(byMachine.get(m) ?? []), x]); }
  for (const [m, l] of [...byMachine].sort(([a], [b]) => a.localeCompare(b))) {
    items.push({ label: m, disabled: true });
    for (const x of l.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) items.push({ label: splitName(x.name).name, onClick: () => setSource(slot, x.name), shortcut: s.sources[slot] === x.name ? '✓' : undefined });
  }
  if (!byMachine.size) items.push({ label: 'No NDI sources found', disabled: true });
  if (s.sources[slot]) items.push(null, { label: 'Empty this slot', onClick: () => setSource(slot, '') });
  menu(at, items);
  const m = document.body.lastElementChild as HTMLElement;
  m.classList.add('src-menu');
  for (const b of m.querySelectorAll<HTMLButtonElement>('button')) if (b.disabled && byMachine.has(b.textContent ?? '')) b.classList.add('menu-head'); else if (!b.disabled && !b.textContent?.startsWith('Empty')) b.classList.add('menu-src');
}
function setSource(slot: number, name: string): void {
  s.sources[slot] = name;
  save();
  applyRoutes();
  render();
}
function route(slot: number): void {
  const o = s.outputs[s.selected];
  o.route = o.route === slot ? -1 : slot;
  save();
  applyRoutes();
  render();
}
function presetClick(i: number): void {
  if (storing) {
    s.presets[i] = s.outputs.map((o) => o.route);
    storing = false;
    toast(`Preset ${i + 1} stored`);
  } else {
    const p = s.presets[i];
    if (!p) { toast(`Preset ${i + 1} is empty. Press Store, then ${i + 1}, to keep the routing in it.`); return; }
    p.forEach((r, j) => { if (s.outputs[j]) s.outputs[j].route = r; });
    applyRoutes();
  }
  save();
  render();
}

function render(): void {
  const here = new Set(sources().map((x) => x.name));
  srcGrid.replaceChildren(...s.sources.map((name, i) => {
    const to = s.outputs.map((o, j) => (o.route === i ? j : -1)).filter((j) => j >= 0);
    const b = h('button.rt-src' + (s.outputs[s.selected]?.route === i ? '.on' : '') + (name && !here.has(name) ? '.away' : ''),
      h('span.rt-num', String(i + 1)),
      h('span.rt-name', name ? splitName(name).name : 'Empty'),
      h('span.rt-machine', name ? (here.has(name) ? splitName(name).machine : 'Not found now') : 'Right-click to choose'),
      to.length ? h('span.rt-to', ...to.map((j) => h('i', String(j + 1)))) : null);
    b.title = name ? `${name}\nClick: send ${s.outputs[s.selected]?.name} here. Right-click: change the source.` : 'Right-click (or click) to choose a source';
    b.addEventListener('click', () => (name ? route(i) : chooseSource(i, b)));
    b.addEventListener('contextmenu', (e) => { e.preventDefault(); chooseSource(i, b); });
    return b;
  }));
  outGrid.replaceChildren(...s.outputs.map((o, i) => {
    const src = o.route >= 0 ? s.sources[o.route] : '';
    const n = routers[i]?.connections() ?? 0;
    const name = textField(o.name, (v) => { o.name = v.trim() || `Router ${i + 1}`; save(); makeRouter(i); applyRoutes(); render(); }, { cls: 'rt-out-name' });
    const card = h('div.rt-out' + (i === s.selected ? '.on' : ''),
      h('div.rt-out-top', h('span.rt-num', String(i + 1)), name.el),
      h('div.rt-out-src', src ? `→ ${splitName(src).name}` : 'Not routed'),
      h('div.rt-out-n', `${n} receiver${n === 1 ? '' : 's'}`));
    card.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('input')) return; s.selected = i; save(); render(); });
    return card;
  }));
  storeBtn.classList.toggle('primary', storing);
  storeBtn.textContent = storing ? 'Choose one…' : 'Store';
  presetGrid.replaceChildren(...s.presets.map((p, i) => {
    const b = h('button.rt-preset' + (p ? '.set' : '') + (storing ? '.storing' : ''), String(i + 1));
    b.title = p ? s.outputs.map((o, j) => `${o.name}: ${p[j] >= 0 && s.sources[p[j]] ? splitName(s.sources[p[j]]).name : 'not routed'}`).join('\n') : 'Empty';
    b.addEventListener('click', () => presetClick(i));
    return b;
  }));
  showPreview();
}

// ---- the preview: what the chosen output sends ---------------------------------------------------------------------------
let gl: VideoGL | null = null;
try { gl = new VideoGL(canvas); } catch { previewMsg.textContent = 'No preview here'; }
const feeds = new Feeds(windowTitle);
let preview: Feed | null = null;
function showPreview(): void {
  const o = s.outputs[s.selected];
  const src = o && o.route >= 0 ? s.sources[o.route] : '';
  if ((preview?.source ?? '') !== src) {
    feeds.release(preview, gl ?? undefined);
    preview = src && gl ? feeds.get(src, true) : null;
  }
  previewName.textContent = o ? `${o.name}${src ? `  →  ${src}` : ''}` : '';
  previewMsg.textContent = gl ? (src ? '' : 'This output isn’t routed. Click a source to send it there.') : previewMsg.textContent;
}
setInterval(() => {
  if (!gl) return;
  feeds.pump(gl, performance.now());
  gl.draw(preview ? [{ slot: preview.key, rect: { x: 0, y: 0, w: canvas.clientWidth, h: canvas.clientHeight } }] : []);
}, 40);
// How many receivers each output has, once a second.
setInterval(() => {
  for (let i = 0; i < s.outputs.length; i++) {
    const el = outGrid.children[i]?.querySelector('.rt-out-n');
    const n = routers[i]?.connections() ?? 0;
    if (el) el.textContent = `${n} receiver${n === 1 ? '' : 's'}`;
  }
}, 1000);

// Keys: 1–8 send the chosen output to that source; F1–F4 (or Shift+1–4) choose the output.
addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).closest('input')) return;
  const n = Number(e.key);
  if (e.shiftKey && /^Digit[1-4]$/.test(e.code)) { s.selected = Number(e.code.slice(5)) - 1; save(); render(); return; }
  if (Number.isInteger(n) && n >= 1 && n <= SOURCES && s.sources[n - 1]) route(n - 1);
});

onSources(() => { applyRoutes(); render(); });
addEventListener('beforeunload', () => { for (const r of routers) r?.destroy(); feeds.dispose(gl ?? undefined); });
render();
