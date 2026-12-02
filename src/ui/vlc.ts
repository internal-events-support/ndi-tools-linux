// NDI for VLC: whether VLC has the NDI plugin, putting it in, making NDI VLC's output, and playing files as NDI.
import { h, toggle, type Child } from '@neriftafu/app-core/ui/kit';
import type { VlcState } from '../shared/types';
import { call, frame, setStatus, windowTitle } from './common';
import { nt } from './env';

document.title = windowTitle;
const f = frame('NDI for VLC');
const scroll = h('div.s-scroll');
f.body.append(h('div.page', h('div.s-content', scroll)));

const row = (label: Child, ctrl: Child | Child[], note: Child = '') => h('div.s-row', h('div.s-label', h('div', label, note ? h('div.s-cap', note) : null)), h('div.s-ctrl', ...(Array.isArray(ctrl) ? ctrl : [ctrl])));
const section = (t: string, rows: Child[], sub: Child = '') => h('section.s-section', h('div.s-head', h('h2', t), sub ? h('p', sub) : null), h('div.s-group', ...rows));
const sbtn = (label: string, fn: () => unknown, primary = false) => { const b = h('button.s-btn' + (primary ? '.primary' : ''), label) as HTMLButtonElement; b.addEventListener('click', async () => { b.disabled = true; try { await fn(); } finally { b.disabled = false; } }); return b; };

let name = '';
async function render(): Promise<void> {
  const v = (await call<VlcState>('vlcState'))!;
  name ||= v.name;
  const nameField = h('input.s-field.wide', { value: name, spellcheck: 'false', placeholder: 'VLC' }) as HTMLInputElement;
  nameField.addEventListener('change', () => { name = nameField.value.trim() || 'VLC'; if (v.isDefault) void call('vlcDefault', true, name); });
  const ok = (on: boolean, text: string) => h('span', h(`span.dot.${on ? 'ok' : 'bad'}`), `  ${text}`);
  const parts: HTMLElement[] = [];
  parts.push(section('VLC', [
    row('VLC', v.vlc ? ok(true, `VLC ${v.version}`) : ok(false, 'Not installed'), v.vlc ? v.vlc : h('span', 'Install it from Software, or in a terminal: ', h('code', 'sudo apt install vlc'))),
    v.snap ? row('VLC from the Snap store', '', 'It can’t load plugins from outside. Install VLC with apt instead (sudo snap remove vlc && sudo apt install vlc).') : null,
    row('NDI plugin', v.installed ? [ok(true, 'Installed'), sbtn('Remove', () => call('vlcUninstall'))] : [ok(false, 'Not installed'), sbtn('Install', () => call('vlcInstall'), true)],
      v.installed ? 'VLC has an NDI video output and an NDI audio output' : v.bundled ? 'Asks for your password' : 'This copy of the app has no plugin in it'),
  ], 'The NDI plugin sends what VLC plays — picture and sound — as an NDI source, at the time VLC shows it.'));
  if (v.installed) {
    parts.push(section('Sending', [
      row('NDI source name', nameField, 'Other NDI apps see it after this computer’s name'),
      row('Always send to NDI', toggle(v.isDefault, (on) => void call('vlcDefault', on, name).then(render), { cls: 's-switch' }).el,
        v.isDefault ? 'VLC sends everything it plays to NDI instead of the screen and speakers. Restart VLC after changing this.' : 'Off: VLC plays on this computer, as usual'),
      row('Play files as NDI', sbtn('Choose files…', () => call('vlcPlay', name || 'VLC'), true), 'Opens a new VLC that sends them to NDI, whatever its settings'),
    ], h('span', 'Or in VLC: Tools › Preferences › Show all › Video › Output modules › “NDI video output”, and Audio › Output modules › “NDI audio output”. From a terminal: ', h('code', `vlc --vout=ndi --aout=ndi --ndi-name="${name || 'VLC'}" file.mp4`))));
  }
  scroll.replaceChildren(h('div.s-pane', ...parts));
  f.status.textContent = v.installed ? (v.isDefault ? `VLC sends to NDI as “${name}”` : 'The plugin is installed') : 'The plugin is not installed';
  setStatus('');
}
nt.on('vlc', (() => void render()) as never);
void render();
