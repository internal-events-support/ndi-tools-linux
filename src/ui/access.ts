// Access Manager: NDI's settings for this computer (~/.ndi/ndi-config.v1.json), for every NDI app on it — which
// groups sources are sent in and looked for in, discovery servers and other computers to look on, and how NDI uses
// the network. NDI apps read them when they start, so the page says to restart them after saving.
import { button, h, icon, popup, toggle, type Child } from '@neriftafu/app-core/ui/kit';
import type { Source } from '../shared/types';
import { call, frame, onSources, toast, windowTitle } from './common';

interface Form {
  sendGroups: string[]; recvGroups: string[]; remoteIps: string[]; discovery: string[]; adapters: string[];
  receiveMode: 'rudp' | 'multitcp' | 'udp' | 'tcp'; multicastReceive: boolean; multicastSend: boolean;
  multicastPrefix: string; multicastMask: string; multicastTtl: number;
}
interface Read { form: Form; file: string; exists: boolean; error: string; adapters: { name: string; address: string }[] }

document.title = windowTitle;
const f = frame('Access Manager');
let read = (await call<Read>('accessRead'))!;
let form: Form = structuredClone(read.form);
let pane = 'groups';
const changed = () => JSON.stringify(form) !== JSON.stringify(read.form);

const row = (label: Child, ctrl: Child | Child[], note: Child = '', top = false) => h('div.s-row' + (top ? '.top' : ''), h('div.s-label', h('div', label, note ? h('div.s-cap', note) : null)), h('div.s-ctrl', ...(Array.isArray(ctrl) ? ctrl : [ctrl])));
const section = (t: string, rows: Child[], sub = '') => h('section.s-section', h('div.s-head', h('h2', t), sub ? h('p', sub) : null), h('div.s-group', ...rows));

/** A list edited as chips: each one removable, a field to add more. */
function chips(list: string[], placeholder: string, clean: (v: string) => string = (v) => v.trim()): HTMLElement {
  const box = h('div.chips');
  const draw = () => {
    box.textContent = '';
    list.forEach((v, i) => {
      const x = h('button', { title: 'Remove' }, icon('x'));
      x.addEventListener('click', () => { list.splice(i, 1); draw(); update(); });
      box.append(h('span.chip', v, x));
    });
    const add = h('input.s-field', { placeholder, spellcheck: 'false' }) as HTMLInputElement;
    const commit = () => {
      for (const part of add.value.split(',')) {
        const v = clean(part);
        if (v && !list.includes(v)) list.push(v);
      }
      add.value = '';
      draw();
      update();
      (box.querySelector('input') as HTMLInputElement | null)?.focus();
    };
    add.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); commit(); } });
    add.addEventListener('blur', () => { if (add.value.trim()) commit(); });
    box.append(add);
  };
  draw();
  return box;
}

let found: Source[] = [];
const foundBox = h('div.found');
onSources((l) => {
  found = l;
  foundBox.replaceChildren(...(l.length ? l.map((s) => h('div', h('span', s.name), h('span', s.address))) : [h('div', h('span.s-dim', 'None found yet'))]));
});

const PANES: Record<string, { label: string; icon: string; build: () => HTMLElement[] }> = {
  groups: { label: 'Groups', icon: 'people', build: () => [
    section('Groups', [
      row('Sources on this computer are in', chips(form.sendGroups, 'Add a group'), 'Only receivers looking in one of these groups see them', true),
      row('Receivers on this computer look in', chips(form.recvGroups, 'Add a group'), 'They only see sources in one of these groups', true),
    ], 'Groups split the NDI sources on a network, for example by room or show. Every computer starts in the group “Public”. A source in no group a receiver looks in stays hidden from it.'),
  ] },
  discovery: { label: 'Discovery', icon: 'database', build: () => [
    section('Discovery servers', [
      row('Servers', chips(form.discovery, 'Address or address:port'), 'Port 5959 unless given', true),
      row('Run a discovery server on this computer', button('Open Discovery Server', () => void call('openTool', 'discovery'), 'sm')),
    ], 'A discovery server lists the NDI sources on a network, for networks where sources aren’t found on their own (no multicast DNS). With one set, sources on this computer register with it, and receivers here find sources through it as well as on their own. Several can be given for redundancy.'),
  ] },
  find: { label: 'Other computers', icon: 'search', build: () => [
    section('Other computers', [row('Look for sources on', chips(form.remoteIps, 'Computer’s address'), 'Each computer is asked for its sources directly', true)],
      'For computers on other subnets, or where multicast DNS doesn’t reach. Their sources then appear as if they were on this network.'),
    section(`Sources found now (${found.length})`, [h('div.s-row', foundBox)], 'What NDI Tools sees with the settings it started with.'),
  ] },
  network: { label: 'Network', icon: 'globe', build: () => [
    section('Receiving', [
      row('Connection', popup([
        { value: 'rudp', label: 'Reliable UDP (recommended)' }, { value: 'multitcp', label: 'Multi-TCP' }, { value: 'udp', label: 'UDP' }, { value: 'tcp', label: 'Single TCP' },
      ], form.receiveMode, (v) => { form.receiveMode = v as Form['receiveMode']; update(); }, { cls: 'inline' }).el, 'How video comes to receivers on this computer. The source has to allow it too, or NDI uses what both can.'),
      row('Receive by multicast', toggle(form.multicastReceive, (v) => { form.multicastReceive = v; update(); }, { cls: 's-switch' }).el, 'When a sender on the same network offers it'),
    ]),
    section('Sending by multicast', [
      row('Send by multicast', toggle(form.multicastSend, (v) => { form.multicastSend = v; update(); render(); }, { cls: 's-switch' }).el, 'One stream for every receiver. Needs a network set up for multicast (IGMP snooping); otherwise leave it off.'),
      ...(form.multicastSend ? [
        row('Address prefix', input(form.multicastPrefix, (v) => (form.multicastPrefix = v))),
        row('Address mask', input(form.multicastMask, (v) => (form.multicastMask = v))),
        row('TTL', input(String(form.multicastTtl), (v) => (form.multicastTtl = Math.round(Number(v)) || 0), 'num'), 'How many routers the streams can cross. 1 = this network only'),
      ] : []),
    ]),
    section('Network adapters', [
      ...read.adapters.map((a) => row(h('span', a.name, h('span.s-dim', `  ${a.address}`)), toggle(form.adapters.includes(a.address), (v) => {
        form.adapters = v ? [...new Set([...form.adapters, a.address])] : form.adapters.filter((x) => x !== a.address);
        update();
      }, { cls: 's-switch' }).el)),
      ...form.adapters.filter((x) => !read.adapters.some((a) => a.address === x)).map((x) => row(h('span', x, h('span.s-dim', '  not on this computer now')), button('Remove', () => { form.adapters = form.adapters.filter((y) => y !== x); update(); render(); }, 'sm'))),
      read.adapters.length ? null : row('No network adapters found', ''),
    ], 'With none chosen NDI uses all of them, which is best for most computers. Choose some to keep NDI on those only.'),
  ] },
};

function input(v: string, set: (v: string) => void, cls = ''): HTMLInputElement {
  const i = h('input.s-field' + (cls ? `.${cls}` : ''), { spellcheck: 'false' }) as HTMLInputElement;
  i.value = v;
  i.addEventListener('input', () => { set(i.value.trim()); update(); });
  return i;
}

// ---- page ------------------------------------------------------------------------------------------------------------
const side = h('div.s-sidebar');
const scroll = h('div.s-scroll');
const msgEl = h('span.msg');
const revert = button('Revert', () => { form = structuredClone(read.form); render(); update(); });
const saveBtn = button('Save', () => void doSave(), 'primary');
const showFile = button('Show the file', () => void call('revealConfig'));
f.body.append(h('div.page', h('div.s-window', side, h('div.s-content', scroll)), h('div.page-foot', msgEl, showFile, revert, saveBtn)));

async function update(): Promise<void> {
  const why = changed() ? await call<string>('accessCheck', form) : '';
  revert.disabled = !changed();
  saveBtn.disabled = !changed() || !!why;
  msgEl.className = `msg${why || read.error ? ' bad' : ''}`;
  msgEl.textContent = why || read.error || (changed() ? 'Not saved yet' : read.exists ? `Saved in ${read.file}` : 'NDI uses its own settings: nothing has been changed on this computer');
  showFile.hidden = !read.exists;
}

async function doSave(): Promise<void> {
  if (!(await call<boolean>('accessSave', form))) return;
  read = (await call<Read>('accessRead'))!;
  form = structuredClone(read.form);
  render();
  await update();
  toast('Saved. NDI apps that are open use it once they’re restarted.');
  f.status.replaceChildren(h('span', 'Saved. Restart NDI apps to use it.  '), button('Restart NDI Tools', () => void call('restart'), 'sm'));
}

function render(): void {
  side.textContent = '';
  for (const [k, p] of Object.entries(PANES)) {
    const b = h('button.s-tab' + (k === pane ? '.active' : ''), icon(p.icon), p.label);
    b.addEventListener('click', () => { pane = k; render(); });
    side.append(b);
  }
  scroll.replaceChildren(h('div.s-pane', ...PANES[pane].build()));
}
f.status.textContent = 'These settings are for every NDI app on this computer.';
render();
void update();
