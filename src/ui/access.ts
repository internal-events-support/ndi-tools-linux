// Access Manager: NDI's settings for this computer (~/.ndi/ndi-config.v1.json), for every NDI app on it — which
// groups sources are sent in and looked for in, discovery servers and other computers to look on, and how NDI uses
// the network. Changes save as they're made; NDI apps read them when they start, so the page says to restart them.
import { button, h, icon, popup, toggle, type Child } from '@neriftafu/app-core/ui/kit';
import type { Source } from '../shared/types';
import { adapterKind, call, frame, onSources, windowTitle } from './common';
import { nt } from './env';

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

/**
 * A list as rows, one per item with a Remove button, and a row below to add more (Enter or Add; commas add several).
 * `none` says what an empty list means.
 */
function listRows(key: string, list: string[], placeholder: string, none: string, clean: (v: string) => string = (v) => v.trim()): HTMLElement[] {
  const items = list.map((v, i) => row(v, button('Remove', () => { list.splice(i, 1); update(); render(); }, 'sm')));
  const field = h('input.s-field.list-add', { placeholder, spellcheck: 'false', dataset: { list: key } }) as HTMLInputElement;
  const add = button('Add', () => commit(), 'sm');
  add.disabled = true;
  const commit = () => {
    let added = false;
    for (const part of field.value.split(',')) {
      const v = clean(part);
      if (v && !list.includes(v)) { list.push(v); added = true; }
    }
    field.value = '';
    add.disabled = true;
    if (!added) return;
    update();
    render();
    (scroll.querySelector(`input[data-list="${key}"]`) as HTMLInputElement | null)?.focus();
  };
  field.addEventListener('input', () => { add.disabled = !field.value.trim(); });
  field.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } });
  // Typed but not added: added when the field is left, so it isn't lost.
  field.addEventListener('change', () => { if (field.value.trim()) commit(); });
  return [...(items.length ? items : [row(h('span.s-dim', none), '')]), h('div.s-row.list-add-row', field, add)];
}

let found: Source[] = [];
const foundBox = h('div.found');
onSources((l) => {
  found = l;
  foundBox.replaceChildren(...(l.length ? l.map((s) => h('div', h('span', s.name), h('span', s.address))) : [h('div', h('span.s-dim', 'None found yet'))]));
});

const PANES: Record<string, { label: string; icon: string; build: () => HTMLElement[] }> = {
  groups: { label: 'Groups', icon: 'people', build: () => [
    section('Sources on this computer are in', listRows('send', form.sendGroups, 'Group name', 'None, so “Public”')),
    section('Receivers on this computer look in', listRows('recv', form.recvGroups, 'Group name', 'None, so “Public”')),
  ] },
  discovery: { label: 'Discovery', icon: 'database', build: () => [
    section('Discovery servers', listRows('discovery', form.discovery, 'Address or address:port', 'None')),
  ] },
  find: { label: 'Other computers', icon: 'search', build: () => [
    section('Look for sources on', listRows('find', form.remoteIps, 'Computer’s address', 'None')),
    section(`Sources found now (${found.length})`, [h('div.s-row', foundBox)]),
  ] },
  network: { label: 'Network', icon: 'globe', build: () => [
    section('Receiving', [
      row('Connection', popup([
        { value: 'rudp', label: 'Reliable UDP (recommended)' }, { value: 'multitcp', label: 'Multi-TCP' }, { value: 'udp', label: 'UDP' }, { value: 'tcp', label: 'Single TCP' },
      ], form.receiveMode, (v) => { form.receiveMode = v as Form['receiveMode']; update(); }, { cls: 'inline' }).el),
      row('Receive by multicast', toggle(form.multicastReceive, (v) => { form.multicastReceive = v; update(); }, { cls: 's-switch' }).el),
    ]),
    section('Sending by multicast', [
      row('Send by multicast', toggle(form.multicastSend, (v) => { form.multicastSend = v; update(); render(); }, { cls: 's-switch' }).el, 'Needs a network set up for multicast'),
      ...(form.multicastSend ? [
        row('Address prefix', input(form.multicastPrefix, (v) => (form.multicastPrefix = v))),
        row('Address mask', input(form.multicastMask, (v) => (form.multicastMask = v))),
        row('TTL', input(String(form.multicastTtl), (v) => (form.multicastTtl = Math.round(Number(v)) || 0), 'num'), '1 = this network only'),
      ] : []),
    ]),
    section('Network adapters', [
      ...read.adapters.map((a) => row(adapterKind(a.name), toggle(form.adapters.includes(a.address), (v) => {
        form.adapters = v ? [...new Set([...form.adapters, a.address])] : form.adapters.filter((x) => x !== a.address);
        update();
      }, { cls: 's-switch' }).el, `${a.address}  ·  ${a.name}`)),
      ...form.adapters.filter((x) => !read.adapters.some((a) => a.address === x)).map((x) => row(x, button('Remove', () => { form.adapters = form.adapters.filter((y) => y !== x); update(); render(); }, 'sm'), 'Not on this computer now')),
      read.adapters.length ? null : row('No network adapters found', ''),
    ], 'With none on, NDI uses all of them.'),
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
// Only there when something is wrong, or just after a save.
let saved = false;
const restartBtn = button('Restart NDI Tools', () => void call('restart'), 'sm');
const foot = h('div.page-foot', msgEl, restartBtn);
f.body.append(h('div.page', h('div.s-window', side, h('div.s-content', scroll)), foot));

// Changes save themselves, a moment after the last one (typing in a field makes many).
let saveTimer: ReturnType<typeof setTimeout> | undefined;
async function update(): Promise<void> {
  clearTimeout(saveTimer);
  const why = changed() ? await call<string>('accessCheck', form) : '';
  msgEl.className = `msg${why || read.error ? ' bad' : ''}`;
  msgEl.textContent = why || read.error || (saved ? 'Saved. Restart NDI apps to use it.' : '');
  restartBtn.hidden = !saved || !!why;
  foot.hidden = !msgEl.textContent;
  if (changed() && !why) saveTimer = setTimeout(() => void doSave(), 600);
}

async function doSave(): Promise<void> {
  saveTimer = undefined;
  const saving = structuredClone(form);
  if (!(await call<boolean>('accessSave', saving))) return;
  // Not drawn again, so a field being typed in keeps its place.
  read = { ...read, form: saving, exists: true, error: '' };
  saved = true;
  await update();
}
// A change made just before the window closes is still saved.
window.addEventListener('beforeunload', () => { if (saveTimer && changed()) void nt.call('accessSave', form); });

function render(): void {
  side.textContent = '';
  for (const [k, p] of Object.entries(PANES)) {
    const b = h('button.s-tab' + (k === pane ? '.active' : ''), icon(p.icon), p.label);
    b.addEventListener('click', () => { pane = k; render(); });
    side.append(b);
  }
  scroll.replaceChildren(h('div.s-pane', ...PANES[pane].build()));
}
render();
void update();
