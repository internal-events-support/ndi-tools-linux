// The launcher: the tools, and what each open one is doing.
import { button, h, icon } from '@neriftafu/app-core/ui/kit';
import { TOOLS, type NdiInfo, type OpenTool } from '../shared/types';
import { call, frame } from './common';
import { nt } from './env';

const f = frame('NDI Tools for Linux', { right: [button([icon('gear'), 'Settings'], () => void call('openSettings'), 'pill')], statusBar: true });

const grid = h('section.tools');
f.body.append(grid);

let open: OpenTool[] = [];
function renderTools(): void {
  grid.textContent = '';
  for (const t of TOOLS) {
    const mine = open.filter((o) => o.tool === t.id);
    const openBtn = button(mine.length && t.many ? 'Open another' : 'Open', () => void call('openTool', t.id), mine.length && t.many ? '' : 'primary');
    // NDI for VLC opens VLC itself, sending to NDI; its page (installing the plugin, the source's name) is a click away.
    const actions = t.id === 'vlc'
      ? [button('Open VLC', () => void call('vlcOpen'), 'primary'), button('Settings', () => void call('openTool', 'vlc'))]
      : [openBtn];
    grid.append(h('article.tool-card', { dataset: { tool: t.id } },
      h('div.tool-head', h('div.tool-ico', icon(t.icon)), h('div.tool-name', t.name)),
      h('div.tool-blurb', t.blurb),
      h('div.tool-actions', ...actions)));
  }
}

function renderNdi(i: NdiInfo): void {
  // Only said when something is wrong.
  f.status.textContent = i.ok ? '' : `NDI could not start: ${i.error}`;
}

nt.on('tools', ((t: OpenTool[]) => { open = t; renderTools(); }) as never);
void nt.call<OpenTool[]>('tools').then((t) => { open = t; renderTools(); });
void nt.call<NdiInfo>('ndi').then(renderNdi);
renderTools();
