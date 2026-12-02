// Settings (same layout as the other neriftafu apps): NDI, Activity and Updates. Every control saves straight away.
import { button, h, icon, toggle, type Child } from '@neriftafu/app-core/ui/kit';
import type { LogLine, NdiInfo, Settings, UpdateState } from '../shared/types';
import { call, params } from './common';
import { nt } from './env';

let s = (await call<Settings>('getSettings'))!;
let pane = params.get('pane') || 'ndi';

const row = (label: Child, ctrl: Child | Child[], note: Child = '') => h('div.s-row', h('div.s-label', h('div', label, note ? h('div.s-cap', note) : null)), h('div.s-ctrl', ...(Array.isArray(ctrl) ? ctrl : [ctrl])));
const section = (t: string, rows: Child[], sub = '') => h('section.s-section', h('div.s-head', h('h2', t), sub ? h('p', sub) : null), h('div.s-group', ...rows));
const sbtn = (label: string, fn: () => void) => { const b = h('button.s-btn', label) as HTMLButtonElement; b.addEventListener('click', fn); return b; };
const set = async (p: Partial<Settings>) => { const n = await call<Settings>('setSettings', p); if (n) s = n; };

// ---- activity ----------------------------------------------------------------------------------------------------
let addLog: ((l: LogLine) => void) | null = null;
nt.on('log', ((l: LogLine) => addLog?.(l)) as never);
async function activity(): Promise<HTMLElement[]> {
  const list = h('div.s-log-list');
  let only = false;
  const time = (t: number) => new Date(t).toLocaleTimeString('en-GB');
  const add = (l: LogLine) => {
    if (only && l.level === 'info') return;
    const stick = list.scrollTop + list.clientHeight > list.scrollHeight - 40;
    list.append(h(`div.s-log-row.${l.level}`, h('span.t', time(l.t)), h('span.g', l.from), h('span.m', l.text)));
    while (list.children.length > 1000) list.firstElementChild!.remove();
    if (stick) list.scrollTop = list.scrollHeight;
  };
  const all = async () => { list.textContent = ''; for (const l of (await call<LogLine[]>('logs')) ?? []) add(l); list.scrollTop = list.scrollHeight; };
  addLog = add;
  await all();
  return [h('section.s-logs', list, h('div.s-log-bar', h('span.spacer'), h('span.s-check', 'Problems only', toggle(false, (v) => { only = v; void all(); }, { cls: 'sm' }).el), button('Clear', () => { void call('clearLogs').then(all); }, 'sm')))];
}

const PANES: Record<string, { label: string; icon: string; build: () => Promise<HTMLElement[]> | HTMLElement[] }> = {
  ndi: { label: 'NDI', icon: 'ndiSource', build: async () => {
    const i = (await call<NdiInfo>('ndi'))!;
    return [
      section('NDI', [
        row('NDI library', h('span.s-dim', i.ok ? i.version : 'Not loaded'), i.ok ? 'Carried by the app. Linux has no NDI runtime to install.' : i.error),
        row('Groups, discovery servers and networks', sbtn('Open Access Manager', () => void call('openTool', 'access')), 'For every NDI app on this computer'),
        row('Apply changed NDI settings here', sbtn('Restart NDI Tools', () => void call('restart')), 'NDI reads its settings when an app starts. Tools that are open are opened again.'),
      ]),
    ];
  } },
  activity: { label: 'Activity', icon: 'list', build: activity },
  updates: { label: 'Updates', icon: 'download', build: async () => {
    const u = (await call<UpdateState>('update'))!;
    const at = new Date(u.checked).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
    const state = !u.installed ? 'This copy was not installed, so it cannot update itself'
      : u.activity === 'checking' ? 'Checking…' : u.activity === 'downloading' ? `Downloading… ${u.percent}%`
      : u.error || (u.ready ? `Version ${u.ready} is ready${s.autoUpdate ? '. It is installed when you quit' : ''}` : u.checked ? `Up to date, checked ${at}` : 'Not checked yet');
    const check = sbtn('Check for updates', () => void call('updateCheck'));
    check.disabled = !!u.activity;
    const page = sbtn(u.installed ? 'What’s new' : 'Get the installer', () => void call('updatePage'));
    return [section('Updates', [
      row(`NDI Tools for Linux ${u.version}`, u.installed ? [page, check, u.ready && !u.activity ? sbtn('Update now', () => void call('updateInstall')) : null] : page, state),
      u.installed ? row('Update automatically', toggle(s.autoUpdate, (v) => void set({ autoUpdate: v }).then(render), { cls: 's-switch' }).el, 'Downloads new versions in the background and installs them when you quit') : null,
    ], 'The app never updates while it is running or as it starts, only when you quit or press Update now. It doesn’t look for updates while a tool is sending or showing something.')];
  } },
};

nt.on('update', (() => { if (pane === 'updates') void render(); }) as never);
nt.on('settings', ((x: { pane?: string } & Partial<Settings>) => { if (x?.pane) { pane = x.pane; void render(); } }) as never);

const side = h('div.s-sidebar');
const scroll = h('div.s-scroll');
async function render(): Promise<void> {
  side.textContent = '';
  for (const [k, p] of Object.entries(PANES)) {
    const b = h('button.s-tab' + (k === pane ? '.active' : ''), icon(p.icon), p.label);
    b.addEventListener('click', () => { pane = k; void render(); });
    side.append(b);
  }
  if (pane !== 'activity') addLog = null;
  const els = await (PANES[pane] ?? PANES.ndi).build();
  scroll.classList.toggle('fill', pane === 'activity');
  scroll.replaceChildren(h('div.s-pane', ...els));
}
document.getElementById('app')!.append(h('div.titlebar', h('span.title', 'Settings')), h('div.s-window', side, h('div.s-content', scroll)));
await render();
