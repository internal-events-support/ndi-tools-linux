// Router: NDI sources of our own ("outputs") that pass whoever watches them on to one of eight chosen sources, switched
// at will, like NDI Router. Nothing is re-encoded: NDI's routing moves the receivers across (see the addon's Router).
//
// The outputs are along the top: choose one, then click a source to send it there. Sources show a live picture (NDI's
// small proxy). Presets keep every output's source, to recall in one click. The outputs exist while this window is
// open.
import { h, icon, iconButton, menu, textField, type MenuItem } from '@neriftafu/app-core/ui/kit';
import type { NdiRouter } from '@neriftafu/app-core/main/ndi';
import type { Source } from '../shared/types';
import { frame, onSources, sources, splitName, toast, toolState, windowTitle } from './common';
import { nt } from './env';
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
const ME = window.native.bridge.hostname();
/** An output's full NDI name, as NDI shows it (its machine name can be set apart from the computer's). */
const fullName = (name: string) => sources().find((x) => splitName(x.name).name === name && x.address.startsWith('127.'))?.name ?? `${ME} (${name})`;

const f = frame('Router');
const outGrid = h('div.rt-outputs');
const srcGrid = h('div.rt-sources');
const presetRow = h('div.rt-presets');
const srcHint = h('span.rt-hint');
const canvas = h('canvas.rt-canvas') as HTMLCanvasElement;
const page = h('div.rt',
  h('section.rt-sec', h('div.rt-head', h('h2', 'Outputs'), h('span.rt-hint', 'NDI sources of this computer: choose one, then a source for it')), outGrid),
  h('section.rt-sec', h('div.rt-head', h('h2', 'Sources'), srcHint), srcGrid),
  h('section.rt-sec', h('div.rt-head', h('h2', 'Presets'), h('span.rt-hint', 'Click an empty one to keep what’s routed now; click a kept one to bring it back; right-click to replace or clear')), presetRow));
f.body.append(page, canvas);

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

// ---- choosing and routing -----------------------------------------------------------------------------------------------
function chooseSource(slot: number, at: HTMLElement): void {
  const items: (MenuItem | null)[] = [];
  const byMachine = new Map<string, Source[]>();
  // Not this window's own outputs: a router sent to itself goes nowhere.
  const own = new Set(s.outputs.map((o) => fullName(o.name)));
  for (const x of sources().filter((x) => !own.has(x.name))) { const m = splitName(x.name).machine || 'Other'; byMachine.set(m, [...(byMachine.get(m) ?? []), x]); }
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
  // Empty: outputs sent there go nowhere.
  if (!name) for (const o of s.outputs) if (o.route === slot) o.route = -1;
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
const current = () => s.outputs.map((o) => o.route);
const same = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);
function savePreset(i: number): void { s.presets[i] = current(); save(); render(); toast(`Preset ${i + 1} kept`); }
function recall(i: number): void {
  const p = s.presets[i];
  if (!p) return;
  p.forEach((r, j) => { if (s.outputs[j]) s.outputs[j].route = r; });
  save();
  applyRoutes();
  render();
}

// ---- drawing the page ---------------------------------------------------------------------------------------------------
const srcLabel = (name: string) => (name ? splitName(name).name : '');
function render(): void {
  const here = new Set(sources().map((x) => x.name));
  const sel = s.outputs[s.selected];
  srcHint.textContent = `Click one to send ${sel?.name ?? 'the output'} there (or press 1–8)`;

  outGrid.replaceChildren(...s.outputs.map((o, i) => {
    const src = o.route >= 0 ? s.sources[o.route] : '';
    const n = routers[i]?.connections() ?? 0;
    const name = textField(o.name, (v) => {
      const nv = v.trim() || `Router ${i + 1}`;
      if (s.outputs.some((x, j) => j !== i && x.name === nv)) { toast('Another output has that name', 'bad'); render(); return; }
      o.name = nv; save(); makeRouter(i); applyRoutes(); render();
    }, { cls: 'rt-out-name' });
    (name.el as HTMLInputElement).title = 'Rename';
    const card = h('div.rt-out' + (i === s.selected ? '.on' : ''),
      h('div.rt-thumb', { dataset: { src } }, src ? null : h('span', 'Not routed')),
      h('div.rt-out-body',
        h('div.rt-out-top', h('span.rt-num', String(i + 1)), name.el, h('span.rt-n', { title: 'Receivers watching it' }, icon('eye'), String(n))),
        h('div.rt-out-src', src ? h('span', '→ ', h('b', srcLabel(src)), h('span.s-dim', `  ${splitName(src).machine}`)) : h('span.s-dim', 'Goes nowhere')),
        h('div.rt-out-ndi', fullName(o.name))));
    card.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('input')) return; s.selected = i; save(); render(); });
    return card;
  }));

  srcGrid.replaceChildren(...s.sources.map((name, i) => {
    const to = s.outputs.map((o, j) => (o.route === i ? j : -1)).filter((j) => j >= 0);
    const away = !!name && !here.has(name);
    const change = iconButton('chevronDown', (e) => { e.stopPropagation(); chooseSource(i, change); }, name ? 'Change the source' : 'Choose a source', 'plain');
    const tile = h('div.rt-src' + (sel?.route === i ? '.on' : '') + (name ? '' : '.empty') + (away ? '.away' : ''),
      h('div.rt-thumb', { dataset: { src: away ? '' : name } }, name ? (away ? h('span', 'Not found now') : null) : h('span.rt-add', icon('plus'), 'Choose a source')),
      h('div.rt-src-foot',
        h('span.rt-num', String(i + 1)),
        h('span.rt-src-text', h('span.rt-name', name ? srcLabel(name) : 'Empty'), name ? h('span.rt-machine', splitName(name).machine) : null),
        to.length ? h('span.rt-to', ...to.map((j) => h('i', { title: s.outputs[j].name }, String(j + 1)))) : null,
        change));
    tile.title = name ? `${name}\nClick: send ${sel?.name} here` : '';
    tile.addEventListener('click', () => (name ? route(i) : chooseSource(i, change)));
    tile.addEventListener('contextmenu', (e) => { e.preventDefault(); chooseSource(i, change); });
    return tile;
  }));

  const now = current();
  presetRow.replaceChildren(...s.presets.map((p, i) => {
    const on = !!p && same(p, now);
    const b = h('button.rt-preset' + (p ? '.set' : '') + (on ? '.on' : ''),
      h('b', String(i + 1)),
      h('span', p ? p.map((r) => (r >= 0 && s.sources[r] ? srcLabel(s.sources[r]) : '–')).join(' · ') : 'Keep what’s routed'));
    b.title = p ? s.outputs.map((o, j) => `${o.name} → ${p[j] >= 0 && s.sources[p[j]] ? s.sources[p[j]] : 'nowhere'}`).join('\n') : `Keep what’s routed now as preset ${i + 1}`;
    b.addEventListener('click', () => (p ? recall(i) : savePreset(i)));
    b.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      menu({ x: e.clientX, y: e.clientY }, [{ label: `Keep what’s routed now as preset ${i + 1}`, onClick: () => savePreset(i) }, { label: 'Clear', disabled: !p, onClick: () => { s.presets[i] = null; save(); render(); } }]);
    });
    return b;
  }));
  syncFeeds();
}

// ---- live pictures: NDI's proxies, drawn into each tile's picture box on one canvas over the page ------------------------
let gl: VideoGL | null = null;
try { gl = new VideoGL(canvas, true); } catch { nt.log('warn', 'Router: no pictures here (no WebGL2)'); }
const feeds = new Feeds(windowTitle);
const shown = new Map<string, Feed | null>();
/** A proxy feed for each source in a slot (shared by the outputs' pictures). */
function syncFeeds(): void {
  if (!gl) return;
  const want = new Set(s.sources.filter(Boolean));
  for (const [name, fd] of shown) if (!want.has(name)) { feeds.release(fd, gl); shown.delete(name); }
  for (const name of want) if (!shown.has(name)) shown.set(name, feeds.get(name, true));
}
setInterval(() => {
  if (!gl || document.visibilityState !== 'visible') return;
  feeds.pump(gl, performance.now());
  const base = f.body.getBoundingClientRect();
  const items: { slot: string; rect: { x: number; y: number; w: number; h: number } }[] = [];
  for (const el of page.querySelectorAll<HTMLElement>('.rt-thumb')) {
    const fd = el.dataset.src ? shown.get(el.dataset.src) : null;
    if (!fd) continue;
    const r = el.getBoundingClientRect();
    // Only what's in view (the page scrolls under the canvas).
    const top = Math.max(r.top, base.top), bottom = Math.min(r.bottom, base.bottom);
    if (bottom <= top) continue;
    items.push({ slot: fd.key, rect: { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height } });
  }
  gl.draw(items);
}, 40);
// How many receivers each output has, once a second.
setInterval(() => {
  s.outputs.forEach((_, i) => {
    const el = outGrid.children[i]?.querySelector('.rt-n');
    if (el) el.lastChild!.textContent = String(routers[i]?.connections() ?? 0);
  });
}, 1000);

// Keys: 1–8 send the chosen output to that source; Shift+1–4 choose the output.
addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).closest('input')) return;
  if (e.shiftKey && /^Digit[1-4]$/.test(e.code)) { s.selected = Number(e.code.slice(5)) - 1; save(); render(); return; }
  const n = Number(e.key);
  if (Number.isInteger(n) && n >= 1 && n <= SOURCES && s.sources[n - 1]) route(n - 1);
});

onSources(() => { applyRoutes(); if (!(document.activeElement as HTMLElement | null)?.closest('input')) render(); });
addEventListener('beforeunload', () => { for (const r of routers) r?.destroy(); feeds.dispose(gl ?? undefined); });
render();
