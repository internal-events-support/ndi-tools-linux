// Discovery Server: runs NDI's discovery server while this window is open, and shows what to point other computers at,
// the sources registered with it, and what it says.
import { button, h, popup, type Child } from '@neriftafu/app-core/ui/kit';
import type { DiscoveryState } from '../main/discovery';
import { adapterKind, call, frame, setStatus, toast, toolState, windowTitle } from './common';
import { nt } from './env';

interface State { port: number; bind: string; running: boolean }
const { state: s, save } = await toolState<State>({ port: 5959, bind: '', running: true });
document.title = windowTitle;

const f = frame('Discovery Server');
const scroll = h('div.s-scroll');
f.body.append(h('div.page', h('div.s-content', scroll)));

const row = (label: Child, ctrl: Child | Child[], note: Child = '') => h('div.s-row', h('div.s-label', h('div', label, note ? h('div.s-cap', note) : null)), h('div.s-ctrl', ...(Array.isArray(ctrl) ? ctrl : [ctrl])));
const section = (t: string, rows: Child[], sub: Child = '') => h('section.s-section', h('div.s-head', h('h2', t), sub ? h('p', sub) : null), h('div.s-group', ...rows));

let ds = (await call<DiscoveryState>('discoveryState'))!;
let adapters = (await call<{ name: string; address: string }[]>('adapters')) ?? [];
let usedHere: string[] = (await call<string[]>('accessDiscovery')) ?? [];

async function start(): Promise<void> {
  s.running = true;
  save();
  await call('discoveryStart', s.port, s.bind);
}
async function stop(): Promise<void> {
  s.running = false;
  save();
  await call('discoveryStop');
}

function render(): void {
  const portField = h('input.s-field.num', { value: String(s.port), spellcheck: 'false', disabled: ds.running }) as HTMLInputElement;
  portField.addEventListener('change', () => {
    const p = Math.round(Number(portField.value));
    if (!Number.isInteger(p) || p < 1 || p > 65535) { portField.value = String(s.port); toast('The port is 1 to 65535', 'bad'); return; }
    s.port = p;
    save();
  });
  const adapter = popup([{ value: '', label: 'All network adapters' }, ...adapters.map((a) => ({ value: a.address, label: `${adapterKind(a.name)} (${a.address})` }))], s.bind, (v) => { s.bind = v; save(); }, { cls: 'inline', disabled: ds.running });
  const go = h(`button.btn.go.${ds.running ? 'on' : 'primary'}`, ds.running ? 'Stop the server' : 'Start the server') as HTMLButtonElement;
  go.style.width = '180px';
  go.addEventListener('click', () => void (ds.running ? stop() : start()));
  const status = !ds.available ? h('span.s-warn', 'This copy of the app has no discovery server in it')
    : ds.running ? h('span', `Running on port ${ds.port || s.port}`)
    : ds.error ? h('span.s-warn', ds.error) : h('span', 'Stopped');

  const port = ds.port || s.port;
  const addrs = (ds.bind ? adapters.filter((a) => a.address === ds.bind) : adapters).map((a) => ({ at: port === 5959 ? a.address : `${a.address}:${port}`, via: adapterKind(a.name) }));
  const here = port === 5959 ? '127.0.0.1' : `127.0.0.1:${port}`;
  const using = usedHere.includes(here);
  const copy = (text: string) => button('Copy', () => { void navigator.clipboard.writeText(text); toast(`Copied ${text}`); }, 'sm');

  const counts = Object.entries(ds.counts);
  scroll.replaceChildren(h('div.s-pane',
    section('Server', [
      row(status, go),
      row('Port', portField, 'Usually 5959'),
      row('Network adapter', adapter.el),
    ], 'Runs while this window is open.'),
    section('Addresses', [
      ...(addrs.length ? addrs.map((a) => row(h('span.s-code', a.at), copy(a.at), a.via)) : [row('This computer has no network address now', '')]),
      row('This computer', using ? h('span.s-dim', 'Uses this server') : button('Use it on this computer', () => void call<string[]>('discoveryUseHere', port).then((l) => {
        if (!l) return;
        usedHere = l;
        render();
        toast('Saved. Restart NDI apps to use it.');
      }), 'sm'), ''),
    ], 'Enter one in Access Manager › Discovery on each computer, then restart its NDI apps.'),
    section(`Sources registered (${ds.sources.length})`, ds.sources.length
      ? ds.sources.map((x) => row(x, ''))
      : [row(h('span.s-dim', ds.running ? 'None yet' : 'Server stopped'), '')],
      counts.length ? counts.map(([k, v]) => `${k.replace(/^Num( of)?\s*/i, '').replace(/\s*\(legacy\)/i, '').replace(/^./, (c) => c.toUpperCase())}: ${v}`).join('   ·   ') : ''),
    section('Log', [h('div.s-row', h('div.s-mono.ds-log', ...(ds.log.length ? ds.log.slice(-60).map((l) => h('div', l)) : [h('div', 'Nothing yet')])))]),
  ));
  const log = scroll.querySelector('.ds-log');
  if (log) log.scrollTop = log.scrollHeight;
  setStatus(ds.running ? `Discovery server on port ${port}` : '');
}

nt.on('discovery', ((x: DiscoveryState) => { ds = x; render(); }) as never);
nt.on('access', (() => void call<string[]>('accessDiscovery').then((l) => { usedHere = l ?? []; render(); })) as never);
render();
// It was running when the window was last open (or never set): start it again.
if (s.running && ds.available && !ds.running) void start();
// Network addresses can change (Wi-Fi, cables).
setInterval(() => void call<{ name: string; address: string }[]>('adapters').then((a) => { if (a && JSON.stringify(a) !== JSON.stringify(adapters)) { adapters = a; render(); } }), 10000);
