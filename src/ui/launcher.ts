// The launcher: the six tools, what each open one is doing, and the NDI sources on the network.
import { button, h, icon, iconButton } from '@neriftafu/app-core/ui/kit';
import { TOOLS, type NdiInfo, type OpenTool, type Source } from '../shared/types';
import { call, frame, onSources, splitName } from './common';
import { nt } from './env';

const f = frame('NDI Tools for Linux', { right: [button([icon('gear'), 'Settings'], () => void call('openSettings'), 'pill')] });

const grid = h('section.tools');
const netList = h('div.net-list');
const netCount = h('span.caption');
f.body.append(grid, h('aside.net', h('div.net-head', h('h2', 'On the network'), netCount), netList));

let open: OpenTool[] = [];
function renderTools(): void {
  grid.textContent = '';
  for (const t of TOOLS) {
    const mine = open.filter((o) => o.tool === t.id);
    const openBtn = button(mine.length && !t.many ? 'Show' : mine.length ? 'Open another' : 'Open', () => void call('openTool', t.id), mine.length && t.many ? '' : 'primary');
    const list = h('div.tool-open', ...mine.map((o) => {
      const b = h('button', h(`span.dot${o.status ? '.ok' : ''}`), h('span', o.status || 'Open, not sending or showing anything'));
      b.addEventListener('click', () => void call('focusTool', o.key));
      return b;
    }));
    grid.append(h('article.tool-card', { dataset: { tool: t.id } },
      h('div.tool-head', h('div.tool-ico', icon(t.icon)), h('div.tool-name', t.name)),
      h('div.tool-blurb', t.blurb),
      mine.length ? list : null,
      h('div.tool-actions', openBtn)));
  }
}

function renderNet(list: Source[]): void {
  netCount.textContent = list.length ? `${list.length} source${list.length === 1 ? '' : 's'}` : '';
  netList.textContent = '';
  if (!list.length) {
    netList.append(h('div.net-empty', 'No NDI sources found yet. Sources on other computers appear here within a few seconds. If one doesn’t, check its groups and network in Access Manager.'));
    return;
  }
  const byMachine = new Map<string, Source[]>();
  for (const s of list) { const m = splitName(s.name).machine || 'Other'; byMachine.set(m, [...(byMachine.get(m) ?? []), s]); }
  for (const [m, l] of byMachine) {
    netList.append(h('div.net-machine', m));
    for (const s of l) {
      const watch = iconButton('monitor', () => void watchIt(s.name), 'Watch in Studio Monitor', 'plain');
      netList.append(h('div.net-src', { title: `${s.name}${s.address ? `\n${s.address}` : ''}` }, icon('ndiSource'), h('span.n', splitName(s.name).name), h('span.a', s.address.replace(/:\d+$/, '')), watch));
    }
  }
}

/** Opens a new monitor showing this source. */
async function watchIt(name: string): Promise<void> {
  await call('openTool', 'monitor', '', { mode: 'single', source: name });
}

function renderNdi(i: NdiInfo): void {
  f.status.replaceChildren(h('span.sb-item', h(`span.dot.${i.ok ? 'ok' : 'bad'}`), i.ok ? `NDI ${i.version}` : `NDI could not start: ${i.error}`));
}

nt.on('tools', ((t: OpenTool[]) => { open = t; renderTools(); }) as never);
void nt.call<OpenTool[]>('tools').then((t) => { open = t; renderTools(); });
void nt.call<NdiInfo>('ndi').then(renderNdi);
onSources(renderNet);
renderTools();
