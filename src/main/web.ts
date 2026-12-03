// Web control: a small web server that lets a browser on the network (a phone, another computer) see and control the
// open Studio Monitors: which source, single or multiviewer, sound, recording and full screen. Like NDI Studio
// Monitor's web control. Off until it's turned on (Studio Monitor › settings › Web control); anyone who can reach the
// port can use it, so it's for networks you trust.
import http from 'node:http';
import os from 'node:os';
import QRCode from 'qrcode';

/** What a monitor window tells the web page about itself. */
export interface MonitorReport {
  key: string;
  title: string;
  mode: 'single' | 'multi';
  source: string;
  layout: string;
  tiles: string[];
  tileCount: number;
  layouts: { id: string; label: string }[];
  audioTile: number;
  muted: boolean;
  volume: number;
  recording: boolean;
  recordSeconds: number;
  fullscreen: boolean;
}

/** What the page can ask a monitor to do. */
export interface MonitorCommand {
  source?: string;
  mode?: 'single' | 'multi';
  layout?: string;
  tile?: { index: number; source: string };
  audioTile?: number;
  muted?: boolean;
  volume?: number;
  record?: boolean;
  fullscreen?: boolean;
}

/** This computer's network addresses, for the page's address. */
export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const addrs of Object.values(os.networkInterfaces())) for (const a of addrs ?? []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  return out;
}

/** A command from the page, checked: only known fields, of the right kinds. */
export function cleanCommand(x: unknown): MonitorCommand {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const c: MonitorCommand = {};
  if (typeof o.source === 'string') c.source = o.source.slice(0, 300);
  if (o.mode === 'single' || o.mode === 'multi') c.mode = o.mode;
  if (typeof o.layout === 'string') c.layout = o.layout.slice(0, 40);
  const t = o.tile as Record<string, unknown> | undefined;
  if (t && Number.isInteger(t.index) && (t.index as number) >= 0 && (t.index as number) < 64 && typeof t.source === 'string') c.tile = { index: t.index as number, source: t.source.slice(0, 300) };
  if (Number.isInteger(o.audioTile) && (o.audioTile as number) >= 0 && (o.audioTile as number) < 64) c.audioTile = o.audioTile as number;
  if (typeof o.muted === 'boolean') c.muted = o.muted;
  if (typeof o.volume === 'number' && Number.isFinite(o.volume)) c.volume = Math.max(0, Math.min(1, o.volume));
  if (typeof o.record === 'boolean') c.record = o.record;
  if (typeof o.fullscreen === 'boolean') c.fullscreen = o.fullscreen;
  return c;
}

export class WebControl {
  private server: http.Server | null = null;
  private port = 0;
  private error = '';

  constructor(
    private monitors: () => MonitorReport[],
    private sources: () => string[],
    private command: (key: string, c: MonitorCommand) => boolean,
    private log: (level: 'info' | 'warn' | 'error', text: string) => void,
    private appName: string,
  ) {}

  /** The addresses the page is at, while it runs. */
  urls(): string[] { return this.server ? lanAddresses().map((a) => `http://${a}:${this.port}/`) : []; }
  info(): { on: boolean; port: number; urls: string[]; error: string } { return { on: !!this.server, port: this.port, urls: this.urls(), error: this.error }; }
  async qr(url: string): Promise<string> { return QRCode.toString(url, { type: 'svg', margin: 1, color: { dark: '#000000', light: '#ffffff' } }); }

  async start(port: number): Promise<void> {
    if (this.server && this.port === port) return;
    this.stop();
    this.error = '';
    const server = http.createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => {
      server.once('error', (e: NodeJS.ErrnoException) => {
        this.error = e.code === 'EADDRINUSE' ? `Port ${port} is in use` : e.code === 'EACCES' ? `Port ${port} needs an administrator; use one above 1024` : e.message;
        this.log('error', `Web control could not start: ${this.error}`);
        resolve();
      });
      server.listen(port, '0.0.0.0', () => {
        this.server = server;
        this.port = port;
        this.log('info', `Web control on ${this.urls().join(', ') || `port ${port}`}`);
        resolve();
      });
    });
  }

  stop(): void {
    if (!this.server) return;
    this.server.close();
    this.server.closeAllConnections?.();
    this.server = null;
    this.log('info', 'Web control stopped');
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x');
    const send = (code: number, type: string, body: string) => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' });
      res.end(body);
    };
    try {
      if (req.method === 'GET' && url.pathname === '/') return send(200, 'text/html; charset=utf-8', page(this.appName));
      if (req.method === 'GET' && url.pathname === '/api/state') return send(200, 'application/json', JSON.stringify({ monitors: this.monitors(), sources: this.sources() }));
      const m = /^\/api\/monitor\/([\w-]+)$/.exec(url.pathname);
      if (req.method === 'POST' && m) {
        // Only JSON from the page itself: a form posted from another site can't set this header.
        if (!/^application\/json/.test(req.headers['content-type'] ?? '')) return send(415, 'text/plain', 'JSON only');
        let body = '';
        for await (const chunk of req) { body += chunk; if (body.length > 10000) return send(413, 'text/plain', 'Too big'); }
        const ok = this.command(m[1], cleanCommand(JSON.parse(body || '{}')));
        return send(ok ? 200 : 404, 'application/json', JSON.stringify({ ok }));
      }
      send(404, 'text/plain', 'Not found');
    } catch (e) {
      send(400, 'text/plain', (e as Error).message);
    }
  }
}

/** The control page: one card per monitor, updated every second. */
function page(appName: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Studio Monitor · ${appName}</title>
<style>
:root { color-scheme: dark; --bg: #1e1e1e; --panel: #2a2a2a; --line: rgba(255,255,255,.08); --text: #ececec; --dim: #9a9a9a; --blue: #3a86f0; --red: #e5281e; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 14px/1.4 system-ui, -apple-system, "Segoe UI", Ubuntu, sans-serif; }
header { padding: 16px; border-bottom: 1px solid var(--line); display: flex; align-items: baseline; gap: 10px; }
header h1 { margin: 0; font-size: 17px; }
header span { color: var(--dim); font-size: 13px; }
main { padding: 16px; display: grid; gap: 14px; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); max-width: 1100px; }
.card { background: var(--panel); border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
.card h2 { margin: 0; font-size: 15px; display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.row > span { color: var(--dim); font-size: 13px; }
select, button, input[type=range] { font: inherit; }
select { background: #3a3a3a; color: var(--text); border: 1px solid #4a4a4a; border-radius: 6px; padding: 6px 8px; max-width: 220px; width: 100%; }
button { background: #3a3a3a; color: var(--text); border: 0; border-radius: 6px; padding: 7px 12px; cursor: pointer; }
button.on { background: var(--blue); }
button.rec.on { background: var(--red); }
.seg { display: inline-flex; background: #3a3a3a; border-radius: 7px; padding: 2px; }
.seg button { background: transparent; padding: 5px 10px; }
.seg button.on { background: #5a5a5a; }
.tiles { display: grid; gap: 6px; }
.tiles .row select { max-width: 200px; }
.empty { color: var(--dim); padding: 20px 16px; }
.time { font-variant-numeric: tabular-nums; color: #ff7a70; font-size: 13px; }
</style></head>
<body><header><h1>Studio Monitor</h1><span>${appName}</span></header><main id="list"><div class="empty">Loading…</div></main>
<script>
const list = document.getElementById('list');
let state = { monitors: [], sources: [] };
let busy = false;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const split = (n) => { const m = /^(.*?) \\((.*)\\)$/.exec(n); return m ? [m[1], m[2]] : ['', n]; };
function options(value, none) {
  const by = {};
  for (const s of state.sources) { const [m] = split(s); (by[m || 'Other'] ??= []).push(s); }
  let h = '<option value="">' + esc(none) + '</option>';
  if (value && !state.sources.includes(value)) h += '<option value="' + esc(value) + '">' + esc(value) + ' (not found)</option>';
  for (const [m, l] of Object.entries(by)) h += '<optgroup label="' + esc(m) + '">' + l.map((s) => '<option value="' + esc(s) + '"' + (s === value ? ' selected' : '') + '>' + esc(split(s)[1]) + '</option>').join('') + '</optgroup>';
  return h;
}
const hms = (t) => { t = Math.floor(t); const p = (n) => String(n).padStart(2, '0'); return p(Math.floor(t / 3600)) + ':' + p(Math.floor(t / 60) % 60) + ':' + p(t % 60); };
async function send(key, cmd) {
  busy = true;
  try { await fetch('api/monitor/' + encodeURIComponent(key), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) }); } catch {}
  busy = false;
  await refresh();
}
function render() {
  if (document.activeElement && document.activeElement.tagName === 'SELECT') return;
  if (!state.monitors.length) { list.innerHTML = '<div class="empty">No Studio Monitor is open.</div>'; return; }
  list.innerHTML = state.monitors.map((m) => {
    const tiles = m.mode === 'multi' ? '<div class="tiles">' + Array.from({ length: m.tileCount }, (_, i) =>
      '<div class="row"><span>' + (i === m.audioTile ? '🔊 ' : '') + 'Tile ' + (i + 1) + '</span><select data-k="' + esc(m.key) + '" data-tile="' + i + '">' + options(m.tiles[i] || '', 'Empty') + '</select></div>').join('') + '</div>' : '';
    return '<section class="card"><h2>' + esc(m.title) + (m.recording ? '<span class="time">● ' + hms(m.recordSeconds) + '</span>' : '') + '</h2>' +
      '<div class="row"><div class="seg"><button data-k="' + esc(m.key) + '" data-mode="single" class="' + (m.mode === 'single' ? 'on' : '') + '">Single</button><button data-k="' + esc(m.key) + '" data-mode="multi" class="' + (m.mode === 'multi' ? 'on' : '') + '">Multiviewer</button></div>' +
      (m.mode === 'multi' ? '<select data-k="' + esc(m.key) + '" data-layout style="max-width:120px">' + m.layouts.map((l) => '<option value="' + esc(l.id) + '"' + (l.id === m.layout ? ' selected' : '') + '>' + esc(l.label) + '</option>').join('') + '</select>' : '') + '</div>' +
      (m.mode === 'single' ? '<div class="row"><span>Source</span><select data-k="' + esc(m.key) + '" data-source>' + options(m.source, 'None') + '</select></div>' : tiles) +
      '<div class="row"><span>Sound</span><span style="display:flex;gap:8px;align-items:center"><input type="range" min="0" max="1" step="0.01" value="' + m.volume + '" data-k="' + esc(m.key) + '" data-volume><button data-k="' + esc(m.key) + '" data-mute class="' + (m.muted ? 'on' : '') + '">' + (m.muted ? 'Muted' : 'Mute') + '</button></span></div>' +
      '<div class="row"><button data-k="' + esc(m.key) + '" data-record class="rec ' + (m.recording ? 'on' : '') + '">' + (m.recording ? 'Stop recording' : 'Record') + '</button><button data-k="' + esc(m.key) + '" data-fs class="' + (m.fullscreen ? 'on' : '') + '">Full screen</button></div></section>';
  }).join('');
}
list.addEventListener('change', (e) => {
  const t = e.target, k = t.dataset.k; if (!k) return;
  if ('source' in t.dataset) send(k, { source: t.value });
  else if ('tile' in t.dataset) send(k, { tile: { index: Number(t.dataset.tile), source: t.value } });
  else if ('layout' in t.dataset) send(k, { layout: t.value });
  else if ('volume' in t.dataset) send(k, { volume: Number(t.value) });
});
list.addEventListener('click', (e) => {
  const t = e.target.closest('button'); if (!t) return;
  const k = t.dataset.k, m = state.monitors.find((x) => x.key === k); if (!m) return;
  if (t.dataset.mode) send(k, { mode: t.dataset.mode });
  else if ('mute' in t.dataset) send(k, { muted: !m.muted });
  else if ('record' in t.dataset) send(k, { record: !m.recording });
  else if ('fs' in t.dataset) send(k, { fullscreen: !m.fullscreen });
});
async function refresh() {
  try { const r = await fetch('api/state', { cache: 'no-store' }); state = await r.json(); render(); } catch { list.innerHTML = '<div class="empty">Can’t reach the app.</div>'; }
}
setInterval(() => { if (!busy) refresh(); }, 1000);
refresh();
</script></body></html>`;
}
