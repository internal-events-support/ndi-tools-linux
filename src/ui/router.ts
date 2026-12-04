// Router: NDI sources of our own ("outputs") that pass whoever watches them on to one of eight chosen sources, switched
// at will, like NDI Router. Nothing is re-encoded: NDI's routing moves the receivers across (see the addon's Router).
//
// A crosspoint grid: a row for each source (with a small live picture), a column for each output, and a point where
// they cross. The side panel has the chosen output (its picture, name and receivers) and the presets. The outputs
// exist while this window is open.
import { button, h, iconButton, textField } from '@neriftafu/app-core/ui/kit';
import type { NdiRouter } from '@neriftafu/app-core/main/ndi';
import { field, frame, onSources, sources, sourcePopup, splitName, toast, toolState, windowTitle } from './common';
import { nt } from './env';
import { ndi, Feeds, type Feed } from './receivers';
import { VideoGL } from './video';

const SOURCES = 8, OUTPUTS = 4;
interface Preset { name: string; routes: number[] }
interface State {
  /** The eight sources (full names), '' for an empty one. */
  sources: string[];
  /** Each output's name, and the source row it goes to (−1: nothing). */
  outputs: { name: string; route: number }[];
  presets: (Preset | number[] | null)[];
  selected: number;
}
const { state: s, save } = await toolState<State>({
  sources: Array(SOURCES).fill(''),
  outputs: Array.from({ length: OUTPUTS }, (_, i) => ({ name: `Router ${i + 1}`, route: -1 })),
  presets: [],
  selected: 0,
});
// Presets were six slots of routes; now a list with names.
s.presets = s.presets.flatMap((p, i) => (!p ? [] : Array.isArray(p) ? [{ name: `Preset ${i + 1}`, routes: p }] : [p]));
const presets = s.presets as Preset[];
document.title = windowTitle;
const ME = window.native.bridge.hostname();
/** An output's full NDI name, as NDI shows it (its machine name can be set apart from the computer's). */
const fullName = (name: string) => sources().find((x) => splitName(x.name).name === name && x.address.startsWith('127.'))?.name ?? `${ME} (${name})`;

const f = frame('Router');
const grid = h('div.rt-grid');
const side = h('aside.side');
const canvas = h('canvas.rt-canvas') as HTMLCanvasElement;
f.body.append(h('div.split', h('div.rt-main', grid), side), canvas);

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
/** Each output to its row's source, where that's changed. */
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

function route(out: number, row: number): void {
  s.outputs[out].route = row;
  save();
  applyRoutes();
  render();
}
function select(out: number): void { s.selected = out; save(); render(); }

// ---- the grid -------------------------------------------------------------------------------------------------------------
// Source popups are kept between renders, so an open one isn't pulled away as sources come and go.
const pickers = Array.from({ length: SOURCES }, (_, i) => sourcePopup(s.sources[i], (v) => {
  s.sources[i] = v;
  // Emptied: outputs on it go to nothing.
  if (!v) for (const o of s.outputs) if (o.route === i) o.route = -1;
  save();
  applyRoutes();
  render();
}, { none: 'Choose a source…', cls: 'rt-pick' }));

function render(): void {
  const here = new Set(sources().map((x) => x.name));
  const head = h('div.rt-row.rt-headrow',
    h('div.rt-srccol', 'Source'),
    ...s.outputs.map((o, i) => {
      const b = h('button.rt-outhead' + (i === s.selected ? '.on' : ''), { title: `${fullName(o.name)}\nClick for its settings` }, o.name);
      b.addEventListener('click', () => select(i));
      return b;
    }));
  const rows = s.sources.map((name, r) => {
    const away = !!name && !here.has(name);
    return h('div.rt-row' + (name ? '' : '.empty'),
      h('div.rt-srccol',
        h('span.rt-key', String(r + 1)),
        h('div.rt-thumb', { dataset: { src: name && !away ? name : '' } }),
        h('div.rt-src', pickers[r].el, away ? h('span.s-warn.rt-note', 'Not found now') : null)),
      ...s.outputs.map((o, i) => crosspoint(i, r, !name)));
  });
  const none = h('div.rt-row.rt-none',
    h('div.rt-srccol', h('span.rt-key'), h('span.s-dim', 'Nothing')),
    ...s.outputs.map((_, i) => crosspoint(i, -1, false)));
  grid.replaceChildren(head, ...rows, none);
  renderSide();
}

function crosspoint(out: number, row: number, disabled: boolean): HTMLElement {
  const o = s.outputs[out];
  const input = h('input', { type: 'radio', name: `out-${out}` }) as HTMLInputElement;
  input.checked = o.route === row;
  input.disabled = disabled;
  input.title = row < 0 ? `${o.name}: nothing` : `${o.name}: ${s.sources[row] ? splitName(s.sources[row]).name : 'empty'}`;
  input.addEventListener('change', () => route(out, row));
  const cell = h('label.rt-cell.radio' + (out === s.selected ? '.sel' : ''), input);
  return cell;
}

// ---- the side panel: the chosen output, and presets -------------------------------------------------------------------
const outName = textField('', (v) => {
  const i = s.selected;
  const nv = v.trim() || `Router ${i + 1}`;
  if (s.outputs.some((x, j) => j !== i && x.name === nv)) { toast('Another output has that name', 'bad'); outName.set(s.outputs[i].name); return; }
  s.outputs[i].name = nv;
  save();
  makeRouter(i);
  applyRoutes();
  render();
}, { placeholder: 'Router 1' });
const receivers = h('span');

function renderSide(): void {
  const o = s.outputs[s.selected];
  const src = o.route >= 0 ? s.sources[o.route] : '';
  outName.set(o.name);
  receivers.textContent = String(routers[s.selected]?.connections() ?? 0);
  const now = s.outputs.map((x) => x.route);
  const presetRows = presets.map((p, i) => {
    const on = p.routes.length === now.length && p.routes.every((r, j) => r === now[j]);
    const what = s.outputs.map((x, j) => `${x.name}: ${p.routes[j] >= 0 && s.sources[p.routes[j]] ? splitName(s.sources[p.routes[j]]).name : 'nothing'}`).join('\n');
    const recall = button(on ? 'On now' : 'Recall', () => {
      p.routes.forEach((r, j) => { if (s.outputs[j]) s.outputs[j].route = r; });
      save(); applyRoutes(); render();
    }, 'sm');
    recall.disabled = on;
    const del = iconButton('x', () => { presets.splice(i, 1); save(); render(); }, 'Delete', 'plain');
    return h('div.line.rt-preset', { title: what }, h('span', p.name), h('span.rt-preset-btns', recall, del));
  });
  side.replaceChildren(
    h('div.side-group',
      h('h3', 'Output'),
      h('div.rt-preview', { dataset: { src: src || '' } }, src ? null : h('span', 'Nothing')),
      field('Name', outName.el),
      h('div.line', h('span.s-dim', 'NDI source'), h('span.rt-ndi', fullName(o.name))),
      h('div.line', h('span.s-dim', 'Showing'), h('span', src ? splitName(src).name : 'Nothing')),
      h('div.line', h('span.s-dim', 'Receivers'), receivers)),
    h('div.side-group',
      h('h3', 'Presets'),
      ...(presetRows.length ? presetRows : [h('p.note', 'None yet.')]),
      button('Keep the current routing', () => {
        presets.push({ name: `Preset ${presets.length + 1}`, routes: s.outputs.map((x) => x.route) });
        save(); render();
      })),
    h('p.note', 'Keys: 1–8 send the chosen output to that source, 0 to nothing. Shift+1–4 choose the output.'));
}

// ---- live pictures: NDI's proxies, drawn on one canvas over the page ----------------------------------------------------
let gl: VideoGL | null = null;
try { gl = new VideoGL(canvas, true); } catch { nt.log('warn', 'Router: no pictures here (no WebGL2)'); }
const feeds = new Feeds(windowTitle);
const shown = new Map<string, Feed | null>();
setInterval(() => {
  if (!gl || document.visibilityState !== 'visible') return;
  const want = new Set(s.sources.filter(Boolean));
  for (const [name, fd] of shown) if (!want.has(name)) { feeds.release(fd, gl); shown.delete(name); }
  for (const name of want) if (!shown.has(name)) shown.set(name, feeds.get(name, true));
  feeds.pump(gl, performance.now());
  const base = f.body.getBoundingClientRect();
  const items: { slot: string; rect: { x: number; y: number; w: number; h: number } }[] = [];
  for (const el of f.body.querySelectorAll<HTMLElement>('[data-src]')) {
    const fd = el.dataset.src ? shown.get(el.dataset.src) : null;
    if (!fd) continue;
    const r = el.getBoundingClientRect();
    // Only what's in view (the grid and the side panel scroll under the canvas).
    const scroller = el.closest('.rt-main, .side')!.getBoundingClientRect();
    if (r.bottom <= scroller.top || r.top >= scroller.bottom) continue;
    items.push({ slot: fd.key, rect: { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height } });
  }
  gl.draw(items);
}, 40);
setInterval(() => { receivers.textContent = String(routers[s.selected]?.connections() ?? 0); }, 1000);

addEventListener('keydown', (e) => {
  if (e.target instanceof Element && e.target.closest('input:not([type=radio]), select')) return;
  if (e.shiftKey && /^Digit[1-4]$/.test(e.code)) { select(Number(e.code.slice(5)) - 1); return; }
  const n = Number(e.key);
  if (e.key === '0') route(s.selected, -1);
  else if (Number.isInteger(n) && n >= 1 && n <= SOURCES && s.sources[n - 1]) route(s.selected, n - 1);
});

onSources(() => { applyRoutes(); if (!(document.activeElement as HTMLElement | null)?.closest('input, select')) render(); });
addEventListener('beforeunload', () => { for (const r of routers) r?.destroy(); feeds.dispose(gl ?? undefined); });
render();
