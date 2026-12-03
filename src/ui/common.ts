// The parts every window is built from: the top bar (the title bar on Windows-style frames, under the desktop's own on
// Linux), the status bar with the version, the NDI source list, toasts and each tool window's saved settings.
import { esc, h, icon, nativeFrame, type Child, type OptList } from '@neriftafu/app-core/ui/kit';
import type { Source } from '../shared/types';
import { nt } from './env';

export const params = new URLSearchParams(location.search);
export const windowKey = params.get('key') ?? '';
export const windowTitle = params.get('title') ?? document.title;

/** The window's frame: top bar, body and status bar. Returns the parts to fill. */
/** The page's bars: a top bar (left out where the desktop draws the title and there's nothing to put in it), and a status bar along the bottom only where `statusBar` is set. */
export function frame(title: string, opts: { center?: Child; right?: Child[]; left?: Child[]; statusBar?: boolean } = {}) {
  const left = h('div.topbar-left', h('span.app-title', title), ...(opts.left ?? []));
  const center = h('div.topbar-center', opts.center ?? null);
  const right = h('div.topbar-right', ...(opts.right ?? []));
  const top = h('header.topbar', left, center, right);
  const body = h('main.body');
  const status = h('div.sb-left');
  const statusRight = h('div.sb-right');
  const bar = h('footer.statusbar', status, h('span.spacer'), statusRight, h('span.sb-version', nt.version));
  // Where the desktop draws the title bar and the page has nothing to put in its own, the page has none.
  const app = document.getElementById('app')!;
  const noTop = nativeFrame && !opts.center && !opts.right?.length && !opts.left?.length;
  app.classList.toggle('no-top', noTop);
  app.classList.toggle('no-bar', !opts.statusBar);
  app.append(...(noTop ? [] : [top]), body, ...(opts.statusBar ? [bar] : []));
  return { top, left, center, right, body, status, statusRight, bar };
}

let toastBox: HTMLElement | null = null;
export function toast(text: string, kind: 'ok' | 'bad' = 'ok'): void {
  // Problems are kept in Settings > Activity too, for after the toast has gone.
  if (kind === 'bad') nt.log('warn', text);
  toastBox ??= document.body.appendChild(h('div.toasts'));
  const t = h(`div.toast.${kind}`, icon(kind === 'bad' ? 'warn' : 'checkCircle'), h('span', text));
  toastBox.append(t);
  setTimeout(() => t.classList.add('gone'), kind === 'bad' ? 6000 : 3000);
  setTimeout(() => t.remove(), kind === 'bad' ? 6400 : 3400);
}

/** nt.call that shows what went wrong. */
export async function call<T = unknown>(name: string, ...args: unknown[]): Promise<T | undefined> {
  try { return await nt.call<T>(name, ...args); } catch (e) {
    toast(String((e as Error).message).replace(/^Error invoking remote method 'nt': (Error: )?/, ''), 'bad');
    return undefined;
  }
}

// ---- the sources on the network -----------------------------------------------------------------------------------
let current: Source[] = [];
const listeners = new Set<(s: Source[]) => void>();
nt.on('sources', ((s: Source[]) => { current = s; for (const fn of listeners) fn(s); }) as never);
void nt.call<Source[]>('sources').then((s) => { current = s; for (const fn of listeners) fn(s); });
export function onSources(fn: (s: Source[]) => void): void { listeners.add(fn); fn(current); }
export const sources = (): Source[] => current;

/** A network adapter's everyday name from its Linux one: wlp11s0 → Wi-Fi, enp3s0 → Ethernet. */
export function adapterKind(name: string): string {
  if (/^(wl|wlan|ath|ra)/.test(name)) return 'Wi-Fi';
  if (/^(en|eth|em)/.test(name)) return 'Ethernet';
  if (/^(ww|wwan|usb|rmnet)/.test(name)) return 'Mobile broadband';
  if (/^(docker|br-|veth|virbr|vnet|lxc|lxd|podman|cni)/.test(name)) return 'Virtual (containers or VMs)';
  if (/^(tun|tap|wg|tailscale|zt|ppp|ipsec|nordlynx|proton)/.test(name)) return 'VPN';
  if (/^(br|bond|team)/.test(name)) return 'Bridge';
  return name;
}

/** "COMPUTER (name)" as its two parts. */
export function splitName(full: string): { machine: string; name: string } {
  const m = /^(.*?) \((.*)\)$/.exec(full);
  return m ? { machine: m[1], name: m[2] } : { machine: '', name: full };
}

/**
 * A source popup, grouped by computer, that keeps a chosen source listed while it's away. It follows the sources as
 * they come and go, focused or not (the kit's popup leaves a focused one alone), and looks again as it's clicked.
 * Only while its list is open is it left alone, so the list doesn't change under the pointer.
 */
export function sourcePopup(value: string, onChange: (v: string) => void, opts: { none?: string; cls?: string } = {}) {
  let v = value;
  const select = h('select');
  const el = h('label.popup', select);
  if (opts.cls) el.className += ' ' + opts.cls;
  let open = false;
  const render = (list: Source[]) => {
    if (open) return;
    const byMachine = new Map<string, Source[]>();
    for (const s of list) {
      const m = splitName(s.name).machine || 'Other';
      byMachine.set(m, [...(byMachine.get(m) ?? []), s]);
    }
    const opt: OptList = [{ value: '', label: opts.none ?? 'None' }];
    if (v && !list.some((s) => s.name === v)) opt.push({ value: v, label: `${v} (not found)` });
    for (const [m, l] of byMachine) opt.push({ group: m, options: l.map((s) => ({ value: s.name, label: splitName(s.name).name })) });
    const html = opt.map((o) => 'group' in o
      ? `<optgroup label="${esc(o.group)}">${o.options.map((x) => `<option value="${esc(x.value)}">${esc(x.label)}</option>`).join('')}</optgroup>`
      : `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('');
    if (select.dataset.html !== html) { select.innerHTML = html; select.dataset.html = html; }
    select.value = v;
  };
  // Clicked (or opened from the keyboard): the newest list first, then it opens.
  const opening = () => { open = false; render(current); open = true; };
  select.addEventListener('mousedown', opening);
  select.addEventListener('keydown', (e) => { if ([' ', 'Enter', 'ArrowDown', 'ArrowUp'].includes(e.key) && !open) opening(); });
  const closed = () => { if (open) { open = false; render(current); } };
  select.addEventListener('change', () => { v = select.value; open = false; onChange(v); render(current); });
  select.addEventListener('blur', closed);
  // Closed without choosing (Esc, or a click elsewhere): the list may be stale by then.
  select.addEventListener('keyup', (e) => { if (e.key === 'Escape') closed(); });
  addEventListener('mousedown', (e) => { if (e.target !== select) closed(); }, true);
  onSources(render);
  return { el, set: (x: string) => { v = x; render(current); } };
}

// ---- each tool window's own settings ------------------------------------------------------------------------------
/** This window's saved settings over the defaults, and a function that saves changes to them. */
export async function toolState<T extends object>(defaults: T): Promise<{ state: T; save: () => void }> {
  const saved = (await nt.call<Partial<T> | null>('toolState')) ?? {};
  const state = { ...defaults, ...saved } as T;
  let timer = 0;
  const save = () => { clearTimeout(timer); timer = window.setTimeout(() => void nt.call('setToolState', state), 250); };
  return { state, save };
}

/** Tells the launcher what this window is doing ('' = nothing). */
export function setStatus(s: string): void { void nt.call('setStatus', s); }

/** A labelled control for the side panels: label above, control below. */
export function field(label: string, ...ctrl: Child[]): HTMLElement {
  return h('label.fld', h('span.fld-label', label), ...ctrl);
}

/** dB from a 0..1 peak, for meters' captions. */
export const dbfs = (peak: number): string => (peak <= 0.00001 ? '−∞' : (20 * Math.log10(peak)).toFixed(1));
