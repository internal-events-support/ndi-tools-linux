// NDI Tools for Linux: the launcher, Settings and the tool windows, and what they share — the list of NDI sources on
// the network, settings, the activity log and updates. Each tool runs in its own window, with NDI loaded there, so a
// busy monitor never slows a capture down.
import { app, BrowserWindow, desktopCapturer, dialog, ipcMain, Menu, nativeTheme, screen, session, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { appIcon, ownTitleBar, setAppId, useBundledNdi } from '@neriftafu/app-core/main/platform';
import { loadNdi, type NdiFinder } from '@neriftafu/app-core/main/ndi';
import { mayStart, releasesPage, Updater } from '@neriftafu/app-core/main/updater';
import { TOOLS, type LogLine, type NdiInfo, type OpenTool, type ScreenSource, type Settings, type Source, type ToolId } from '../shared/types';
import * as access from './access';
import { DiscoveryServer } from './discovery';
import { Recorder } from './record';
import { WebControl, type MonitorCommand, type MonitorReport } from './web';
import os from 'node:os';
import { disposeSystemSound, systemSound } from './sound';
import { Vlc } from './vlc';
import { Webcam } from './webcam';

if (!mayStart()) app.exit(0);

const ROOT = app.getAppPath();
const STATIC = path.join(ROOT, 'static');
const RELEASES = releasesPage('ndi-tools-linux');
const ICON = appIcon(STATIC);
process.env.NT_VERSION = `v${app.getVersion()}`;

setAppId('com.neriftafu.ndi-tools-linux', 'ndi-tools-linux');
app.setName('NDI Tools for Linux');
nativeTheme.themeSource = 'dark';
// libndi: the packages carry it in resources/ndi; from source, it's where fetch-sdk-linux.sh put it.
useBundledNdi(process.resourcesPath);
if (!process.env.NDI_RUNTIME_DIR_V6 && fs.existsSync(path.join(ROOT, 'ndi-runtime', 'libndi.so.6'))) process.env.NDI_RUNTIME_DIR_V6 = path.join(ROOT, 'ndi-runtime');
const ndiLib = process.env.NDI_RUNTIME_DIR_V6 ? path.join(process.env.NDI_RUNTIME_DIR_V6, 'libndi.so.6') : '';
// Capturing a screen on Wayland goes through the desktop's portal and PipeWire.
app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer');
// Without a usable graphics card (a virtual machine, say) pictures are still drawn, in software.
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

// The windows are X11 ones (XWayland) on Wayland too: Wayland doesn't let an app keep its window on top (Studio
// Monitor's "Always on top"), X11 does. Screen capture still goes through the portal, as the session is Wayland.
// Electron chooses before this code runs, so the menu entry passes --ozone-platform=x11; started any other way (a
// terminal, the AppImage itself) the app starts itself again with it, once.
const x11Restart = process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland' && !process.argv.some((a) => a.startsWith('--ozone-platform'));
if (x11Restart) {
  const args = [...process.argv.slice(1), '--ozone-platform=x11'];
  // An AppImage is started again as itself: Electron's own relaunch runs from the AppImage's mount, which goes as this
  // copy exits. Through a shell that first closes the files this copy has open, or the new one would hold them, and
  // with them this copy's mount, for as long as it runs.
  if (process.env.APPIMAGE) {
    const closeAndRun = 'for f in /proc/$$/fd/*; do n=${f##*/}; [ "$n" -gt 2 ] 2>/dev/null && eval "exec $n>&-"; done; exec "$0" "$@"';
    spawn('/bin/bash', ['-c', closeAndRun, process.env.APPIMAGE, ...args], { detached: true, stdio: 'ignore' }).unref();
  }
  else app.relaunch({ args });
  app.exit(0);
} else if (!app.requestSingleInstanceLock()) app.exit(0);

// ---- activity log ---------------------------------------------------------------------------------------------
const logs: LogLine[] = [];
function log(level: LogLine['level'], text: string, from = 'App'): void {
  const l: LogLine = { t: Date.now(), level, from, text };
  logs.push(l);
  if (logs.length > 2000) logs.splice(0, 500);
  broadcast('log', l);
  (level === 'error' ? console.error : console.log)(`${new Date(l.t).toLocaleTimeString('en-GB')}  [${from}] ${text}`);
}

// ---- settings -------------------------------------------------------------------------------------------------
const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json');
const DEFAULTS: Settings = { autoUpdate: true, reopen: [], tools: {} };
let settings: Settings = DEFAULTS;
try { settings = { ...DEFAULTS, ...(JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) as Partial<Settings>) }; } catch { /* first run */ }
// Webcam Input was one window ("webcam") before there were four cameras: it becomes camera 1.
if (settings.tools.webcam && !settings.tools['webcam-1']) settings.tools['webcam-1'] = settings.tools.webcam;
if (settings.tools['webcam:bounds'] && !settings.tools['webcam-1:bounds']) settings.tools['webcam-1:bounds'] = settings.tools['webcam:bounds'];
delete settings.tools.webcam;
delete settings.tools['webcam:bounds'];
settings.reopen = settings.reopen.map((r) => (r.key === 'webcam' ? { ...r, key: 'webcam-1' } : r));
let saveTimer: NodeJS.Timeout | undefined;
function save(): void {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
    fs.writeFileSync(SETTINGS_FILE + '.tmp', JSON.stringify(settings, null, 2));
    fs.renameSync(SETTINGS_FILE + '.tmp', SETTINGS_FILE);
  }, 300);
}
function saveNow(): void { if (saveTimer) { clearTimeout(saveTimer); saveTimer = undefined; fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true }); fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2)); } }

// ---- NDI: who is on the network ---------------------------------------------------------------------------------
let ndiInfo: NdiInfo = { ok: false, version: '', error: '' };
let finder: NdiFinder | null = null;
let sources: Source[] = [];
function startNdi(): void {
  const { ndi, error } = loadNdi(ROOT);
  if (!ndi) {
    ndiInfo = { ok: false, version: '', error };
    log('error', `NDI could not start: ${error}`, 'NDI');
    return;
  }
  const st = ndi.load();
  // "NDI SDK LINUX 14:01:53 Nov 17 2026 6.4.0.2": the number at the end.
  const version = /(\d+\.\d+(\.\d+)*)\s*$/.exec(st.version ?? '')?.[1] ?? st.version ?? '';
  ndiInfo = { ok: true, version, error: '' };
  log('info', `NDI ${version} ready`, 'NDI');
  finder = new ndi.Finder();
  let last = '';
  setInterval(() => {
    const list = (finder?.list?.() ?? finder?.sources().map((name) => ({ name, address: '' })) ?? []).sort((a, b) => a.name.localeCompare(b.name));
    const key = JSON.stringify(list);
    if (key === last) return;
    const before = new Set(sources.map((s) => s.name));
    const now = new Set(list.map((s) => s.name));
    for (const s of list) if (!before.has(s.name) && last) log('info', `Found ${s.name}${s.address ? ` at ${s.address}` : ''}`, 'NDI');
    for (const s of sources) if (!now.has(s.name)) log('info', `${s.name} went away`, 'NDI');
    last = key;
    sources = list;
    broadcast('sources', sources);
  }, 1000);
}

// ---- windows --------------------------------------------------------------------------------------------------
let launcher: BrowserWindow | null = null;
let settingsWin: BrowserWindow | null = null;
const tools = new Map<string, { win: BrowserWindow; tool: ToolId; status: string }>();
let quitting = false;
let updateNow = false;

function broadcast(channel: string, ...args: unknown[]): void {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, ...args);
}

const PRELOAD = path.join(ROOT, 'dist', 'preload.js');
function pageWindow(opts: Electron.BrowserWindowConstructorOptions, page: string, query: Record<string, string> = {}, media = false): BrowserWindow {
  const win = new BrowserWindow({
    backgroundColor: '#222222',
    icon: ICON,
    show: false,
    ...opts,
    webPreferences: {
      preload: PRELOAD,
      // The tools read NDI and write the virtual camera from the page, so it shares the preload's world. Only the
      // app's own pages are ever loaded (see will-navigate below).
      contextIsolation: false,
      sandbox: false,
      nodeIntegration: false,
      backgroundThrottling: !media,
    },
  });
  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => win.show());
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  void win.loadFile(path.join(STATIC, page), { query });
  return win;
}

function openLauncher(): void {
  if (launcher && !launcher.isDestroyed()) { if (launcher.isMinimized()) launcher.restore(); launcher.focus(); return; }
  launcher = pageWindow({ width: 1020, height: 680, minWidth: 760, minHeight: 520, title: 'NDI Tools for Linux', ...ownTitleBar(47) }, 'index.html');
  launcher.on('closed', () => {
    launcher = null;
    // With no tool open there's nothing left: the app ends. Otherwise the tools carry on.
    if (!tools.size) app.quit();
  });
}

function openSettings(pane = ''): void {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.focus(); if (pane) settingsWin.webContents.send('settings', { pane }); return; }
  settingsWin = pageWindow({ width: 860, height: 620, minWidth: 700, minHeight: 440, title: 'Settings', ...ownTitleBar(37) }, 'settings.html', pane ? { pane } : {});
  settingsWin.on('closed', () => (settingsWin = null));
}

const SIZES: Record<ToolId, [number, number, number, number]> = {
  monitor: [1100, 680, 480, 300],
  capture: [920, 640, 720, 500],
  patterns: [980, 680, 760, 520],
  webcam: [900, 620, 720, 480],
  access: [820, 640, 680, 480],
  vlc: [700, 560, 600, 420],
  discovery: [860, 660, 680, 480],
  router: [1080, 640, 900, 480],
  bridge: [820, 680, 680, 480],
};

/** Windows closing only to be opened again (Studio Monitor's border): nothing of theirs is tidied away. */
const reopening = new Set<string>();

/** Opens a tool. Tools there can be several of get a new window (and key) each time unless `key` names one. */
function openTool(tool: ToolId, key = '', init?: Record<string, unknown>): string {
  const info = TOOLS.find((t) => t.id === tool);
  if (!info) throw new Error(`No tool "${tool}"`);
  if (!key && !info.many) key = tool;
  if (!key) {
    // The first free number, so "Studio Monitor 2" keeps its settings from last time.
    let n = 1;
    while (tools.has(`${tool}-${n}`)) n++;
    if (info.max && n > info.max) {
      // All of them are open: the last one comes to the front.
      const last = tools.get(`${tool}-${info.max}`)?.win;
      if (last && !last.isDestroyed()) last.focus();
      throw new Error(`All ${info.max} ${info.name} windows are open`);
    }
    key = `${tool}-${n}`;
  }
  // Settings to start a new window with, over what it had last time (e.g. the source to show).
  if (init) { settings.tools[key] = { ...(settings.tools[key] as object | undefined), ...init }; save(); }
  const open = tools.get(key);
  if (open && !open.win.isDestroyed()) { if (open.win.isMinimized()) open.win.restore(); open.win.focus(); return key; }
  const [w, h, mw, mh] = SIZES[tool];
  const n = key.match(/-(\d+)$/)?.[1];
  const title = info.many && n && n !== '1' ? `${info.name} ${n}` : info.name;
  const bounds = (settings.tools[`${key}:bounds`] as Electron.Rectangle | undefined) ?? undefined;
  const visible = bounds && screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return bounds.x < a.x + a.width - 40 && bounds.x + bounds.width > a.x + 40 && bounds.y < a.y + a.height - 40 && bounds.y + bounds.height > a.y;
  });
  // Studio Monitor's "Hide window border": a window without the desktop's frame (and the page draws its own close).
  const borderless = tool === 'monitor' && !!(settings.tools[key] as { hideBorder?: boolean } | undefined)?.hideBorder;
  const win = pageWindow({ width: w, height: h, minWidth: mw, minHeight: mh, title, ...(visible ? bounds : {}), ...(borderless ? { frame: false } : ownTitleBar(47)) }, `${tool}.html`, { key, title, ...(borderless ? { borderless: '1' } : {}) }, true);
  tools.set(key, { win, tool, status: '' });
  const keep = () => { if (!win.isDestroyed() && !win.isFullScreen() && !win.isMaximized()) { settings.tools[`${key}:bounds`] = win.getBounds(); save(); } };
  win.on('resize', keep);
  win.on('move', keep);
  win.on('closed', () => {
    tools.delete(key);
    // The virtual microphone is Webcam Input's: it goes when the window does.
    if (tool === 'webcam' && !quitting) void webcam.setMic(Number(n ?? 1), false);
    if (tool === 'monitor' && !reopening.has(key)) monitorReports.delete(key);
    // A monitor's recording ends with its window (closed properly).
    if (tool === 'monitor' && !reopening.has(key)) void recorder.stop(key);
    // The discovery server runs while its window is open.
    if (tool === 'discovery' && !quitting) void discovery.stop();
    if (!quitting && !reopening.has(key)) { settings.reopen = settings.reopen.filter((r) => r.key !== key); save(); }
    broadcastTools();
    if (!tools.size && !launcher && !reopening.has(key)) app.quit();
  });
  if (!settings.reopen.some((r) => r.key === key)) { settings.reopen.push({ tool, key }); save(); }
  broadcastTools();
  return key;
}

function openTools(): OpenTool[] {
  return [...tools.entries()].map(([key, t]) => ({ key, tool: t.tool, status: t.status }));
}
function broadcastTools(): void { broadcast('tools', openTools()); }

// ---- screen capture: which screen or window -----------------------------------------------------------------------
let chosenScreen: Electron.DesktopCapturerSource | null = null;
let screenList: Electron.DesktopCapturerSource[] = [];
async function screens(): Promise<ScreenSource[]> {
  // On Wayland the desktop asks which screen or window to share, and this lists just the one chosen.
  screenList = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 }, fetchWindowIcons: false });
  return screenList.map((s) => ({ id: s.id, name: s.name, thumbnail: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL() }));
}

// ---- the rest ---------------------------------------------------------------------------------------------------
const vlc = new Vlc(app.isPackaged ? path.join(process.resourcesPath, 'vlc', 'libndi_plugin.so') : path.join(ROOT, 'vlc', 'out', 'libndi_plugin.so'), (l, t) => log(l, t, 'VLC'));
let v4l2Mod: unknown;
const v4l2 = () => {
  if (v4l2Mod !== undefined) return v4l2Mod as never;
  v4l2Mod = null;
  for (const f of [path.join(ROOT, 'build', 'Release', 'ndi_tools_v4l2.node'), path.join(ROOT.replace(/app\.asar$/, 'app.asar.unpacked'), 'build', 'Release', 'ndi_tools_v4l2.node')]) {
    try { v4l2Mod = (module.require ?? require)(f); break; } catch { /* next */ }
  }
  return v4l2Mod as never;
};
const webcam = new Webcam(v4l2, (l, t) => log(l, t, 'Webcam'));
const discovery = new DiscoveryServer(
  app.isPackaged ? path.join(process.resourcesPath, 'ndi', 'ndi-discovery-server') : path.join(ROOT, 'ndi-runtime', 'ndi-discovery-server'),
  (s) => broadcast('discovery', s), (l, t) => log(l, t, 'Discovery Server'));
// Studio Monitor's recordings, each told to its own window.
const recorder = new Recorder(
  app.isPackaged ? path.join(process.resourcesPath, 'ndi', 'ndi-record') : path.join(ROOT, 'ndi-runtime', 'ndi-record'),
  (key, st) => { const w = tools.get(key)?.win; if (w && !w.isDestroyed()) w.webContents.send('record', st); }, (l, t) => log(l, t, 'Recording'));
const recordFolder = () => settings.recordFolder || path.join(app.getPath('videos'), 'NDI Recordings');
// Web control of the Studio Monitors: each monitor reports itself; commands from the page go to its window.
const monitorReports = new Map<string, MonitorReport>();
const web = new WebControl(
  () => [...monitorReports.values()].filter((m) => tools.has(m.key)),
  () => sources.map((x) => x.name),
  (key: string, c: MonitorCommand) => { const w = tools.get(key)?.win; if (!w || w.isDestroyed() || tools.get(key)?.tool !== 'monitor') return false; w.webContents.send('web', c); return true; },
  (l, t) => log(l, t, 'Web control'),
  os.hostname(),
);
const webSettings = () => ({ on: false, port: 8090, showUrl: true, ...(settings.webControl ?? {}) });
async function webInfo(): Promise<{ on: boolean; port: number; showUrl: boolean; urls: string[]; error: string; qr: string }> {
  const i = web.info();
  return { ...webSettings(), ...i, on: i.on, qr: i.urls[0] ? await web.qr(i.urls[0]) : '' };
}
async function applyWeb(): Promise<void> {
  const w = webSettings();
  if (w.on) await web.start(w.port); else web.stop();
  broadcast('web', { info: await webInfo() });
}

let updater: Updater;

type Handler = (e: Electron.IpcMainInvokeEvent, ...a: never[]) => unknown;
const keyOf = (e: Electron.IpcMainInvokeEvent): string => [...tools.entries()].find(([, t]) => t.win.webContents === e.sender)?.[0] ?? '';
const HANDLERS: Record<string, Handler> = {
  getSettings: () => settings,
  setSettings: (_e, p: Partial<Settings>) => { settings = { ...settings, ...p }; save(); broadcast('settings', settings); return settings; },
  /** The calling tool window's own settings. */
  toolState: (e) => settings.tools[keyOf(e)] ?? null,
  setToolState: (e, v: unknown) => { const k = keyOf(e); if (k) { settings.tools[k] = v; save(); } },
  /** What a tool window is doing, for the launcher. */
  setStatus: (e, s: string) => { const t = tools.get(keyOf(e)); if (t && t.status !== s) { t.status = s; broadcastTools(); } },
  sources: () => sources,
  ndi: () => ndiInfo,
  tools: () => openTools(),
  openTool: (_e, tool: ToolId, key?: string, init?: Record<string, unknown>) => openTool(tool, key ?? '', init),
  focusTool: (_e, key: string) => { const t = tools.get(key); if (t) { if (t.win.isMinimized()) t.win.restore(); t.win.focus(); } },
  openSettings: (_e, pane?: string) => openSettings(pane),
  openLauncher: () => openLauncher(),
  logs: () => logs,
  clearLogs: () => { logs.length = 0; },
  openExternal: (_e, url: string) => { if (/^https:\/\//.test(url) || /^http:\/\/[\d.]+(:\d+)?\//.test(url)) void shell.openExternal(url); },
  setFullScreen: (e, on: boolean) => BrowserWindow.fromWebContents(e.sender)?.setFullScreen(on),
  isFullScreen: (e) => BrowserWindow.fromWebContents(e.sender)?.isFullScreen() ?? false,
  setOnTop: (e, on: boolean) => BrowserWindow.fromWebContents(e.sender)?.setAlwaysOnTop(on, 'floating'),
  // Studio Monitor's output: which screen, which quarter of it, and the window's border.
  displays: () => screen.getAllDisplays().map((d, i) => ({ id: String(d.id), label: `${d.label || `Screen ${i + 1}`}  ${d.size.width}×${d.size.height}${d.id === screen.getPrimaryDisplay().id ? ' (main)' : ''}` })),
  showOnDisplay: (e, id: string) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win) return;
    const d = screen.getAllDisplays().find((x) => String(x.id) === id);
    if (!d) { win.setFullScreen(false); return; }
    // Onto that screen first, then full screen there.
    if (win.isFullScreen()) win.setFullScreen(false);
    win.setBounds({ x: d.workArea.x + 40, y: d.workArea.y + 40, width: Math.min(win.getBounds().width, d.workArea.width - 80), height: Math.min(win.getBounds().height, d.workArea.height - 80) });
    setTimeout(() => { if (!win.isDestroyed()) win.setFullScreen(true); }, 150);
  },
  moveToQuadrant: (e, q: 'tl' | 'tr' | 'bl' | 'br') => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win) return;
    if (win.isFullScreen()) win.setFullScreen(false);
    if (win.isMaximized()) win.unmaximize();
    const a = screen.getDisplayMatching(win.getBounds()).workArea;
    const w = Math.floor(a.width / 2), h = Math.floor(a.height / 2);
    win.setBounds({ x: a.x + (q.endsWith('r') ? w : 0), y: a.y + (q.startsWith('b') ? h : 0), width: w, height: h });
  },
  setBorder: (e, hidden: boolean) => {
    // A window's frame can't change while it's open: it's opened again in the same place.
    const key = keyOf(e);
    const t = key ? tools.get(key) : null;
    if (!key || !t) return;
    settings.tools[key] = { ...(settings.tools[key] as object | undefined), hideBorder: hidden };
    settings.tools[`${key}:bounds`] = t.win.getBounds();
    saveNow();
    reopening.add(key);
    t.win.once('closed', () => { reopening.delete(key); openTool(t.tool, key); });
    t.win.close();
  },
  setTitle: (e, t: string) => BrowserWindow.fromWebContents(e.sender)?.setTitle(t),
  closeWindow: (e) => BrowserWindow.fromWebContents(e.sender)?.close(),
  restart: () => { quitting = true; app.relaunch(); app.quit(); },
  // Access Manager
  accessRead: () => {
    const exists = fs.existsSync(access.configFile());
    try { return { form: access.toForm(access.readConfig()), file: access.configFile(), exists, error: '', adapters: access.adapters() }; } catch (err) {
      return { form: access.toForm({}), file: access.configFile(), exists, error: `The settings file can't be read (${(err as Error).message}). Saving replaces it; a copy is kept as ${access.CONFIG_NAME}.bak.`, adapters: access.adapters() };
    }
  },
  accessSave: (_e, f: access.AccessForm) => { access.save(f); log('info', `NDI settings saved to ${access.configFile()}`, 'Access Manager'); broadcast('access'); return true; },
  accessCheck: (_e, f: access.AccessForm) => access.check(f),
  // NDI for VLC
  vlcState: () => vlc.state(),
  vlcInstall: async () => { await vlc.install(ndiLib); broadcast('vlc'); },
  vlcUninstall: async () => { await vlc.uninstall(); broadcast('vlc'); },
  vlcDefault: (_e, on: boolean, name: string) => { vlc.setDefault(on, name); log('info', on ? `VLC now sends to NDI as "${name || 'VLC'}"` : 'VLC uses its own outputs again', 'VLC'); broadcast('vlc'); },
  /** The launcher's NDI for VLC: VLC, sending to NDI. Without the plugin, the page that installs it. */
  vlcOpen: async () => {
    const st = await vlc.state();
    if (!st.vlc || !st.installed || st.snap) { openTool('vlc'); return 'setup'; }
    vlc.play([], st.name, process.env);
    return 'vlc';
  },
  vlcPlay: async (e, name: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)!;
    const r = await dialog.showOpenDialog(win, { title: 'Play in VLC as NDI', properties: ['openFile', 'multiSelections'] });
    if (r.canceled || !r.filePaths.length) return false;
    vlc.play(r.filePaths, name, process.env);
    return true;
  },
  // Test Patterns: a picture to send.
  pickPicture: async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const r = await dialog.showOpenDialog(win!, { title: 'Choose a picture', properties: ['openFile'], filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'avif'] }] });
    return r.canceled ? '' : r.filePaths[0] ?? '';
  },
  readPicture: (_e, file: string) => {
    if (!/\.(png|jpe?g|webp|gif|bmp|svg|avif)$/i.test(file)) throw new Error('That isn’t a picture');
    try { return fs.readFileSync(file); } catch { throw new Error(`The picture ${path.basename(file)} can’t be found`); }
  },
  // Webcam Input
  webcamSystem: () => webcam.system(),
  webcamSetUp: async (_e, always: boolean) => {
    // The windows let go of their cameras first: v4l2loopback can't be loaded again while one is open.
    broadcast('webcam', { release: true });
    await new Promise((r) => setTimeout(r, 500));
    try { await webcam.setUp(always); } finally { broadcast('webcam'); }
  },
  webcamMic: async (_e, n: number, on: boolean) => { await webcam.setMic(n, on); broadcast('webcam'); },
  // Discovery Server
  // Studio Monitor: recording.
  recordState: (e) => ({ available: recorder.available(), folder: recordFolder(), state: recorder.state(keyOf(e)) }),
  recordStart: (e, source: string) => recorder.start(keyOf(e), source, recordFolder()),
  recordStop: (e) => recorder.stop(keyOf(e)),
  recordFolderPick: async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const r = await dialog.showOpenDialog(win!, { title: 'Record into', defaultPath: recordFolder(), properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return recordFolder();
    settings.recordFolder = r.filePaths[0];
    save();
    return recordFolder();
  },
  recordShow: (_e, file: string) => { if (file && fs.existsSync(file)) shell.showItemInFolder(file); else void shell.openPath(recordFolder()); },
  // Web control
  monitorReport: (e, r: Omit<MonitorReport, 'key'>) => { const key = keyOf(e); if (key) monitorReports.set(key, { ...r, key }); },
  webInfo: () => webInfo(),
  webSet: async (_e, p: Partial<{ on: boolean; port: number; showUrl: boolean }>) => {
    const port = p.port !== undefined ? Math.round(Number(p.port)) : undefined;
    if (port !== undefined && (!Number.isInteger(port) || port < 1024 || port > 65535)) throw new Error('The port is 1024 to 65535');
    settings.webControl = { ...webSettings(), ...p, ...(port !== undefined ? { port } : {}) };
    save();
    await applyWeb();
    return webInfo();
  },
  discoveryState: () => discovery.state(),
  discoveryStart: (_e, port: number, bind: string) => discovery.start(port, bind),
  discoveryStop: () => discovery.stop(),
  /** Points this computer's NDI at the server (Access Manager's discovery setting). */
  discoveryUseHere: (_e, port: number) => {
    let config = {};
    try { config = access.readConfig(); } catch { /* replaced by save */ }
    const f = access.toForm(config);
    const here = port === 5959 ? '127.0.0.1' : `127.0.0.1:${port}`;
    if (!f.discovery.includes(here)) f.discovery = [here, ...f.discovery];
    access.save(f);
    log('info', `This computer's NDI now uses the discovery server at ${here}`, 'Discovery Server');
    broadcast('access');
    return f.discovery;
  },
  accessDiscovery: () => { try { return access.toForm(access.readConfig()).discovery; } catch { return []; } },
  adapters: () => access.adapters(),
  // Screen Capture
  screens: () => screens(),
  chooseScreen: (_e, id: string) => { chosenScreen = screenList.find((s) => s.id === id) ?? null; return !!chosenScreen; },
  systemSound: () => systemSound(),
  // Updates
  update: () => updater.state(),
  updateCheck: () => updater.check(),
  updatePage: () => shell.openExternal(updater.state().ready ? `${RELEASES}/tag/v${updater.state().ready}` : `${RELEASES}/latest`),
  updateInstall: () => { if (!updater.state().ready) throw new Error('There is no update to install'); updateNow = quitting = true; app.quit(); },
};

ipcMain.handle('nt', async (e, name: string, ...args: unknown[]) => {
  const fn = HANDLERS[name];
  if (!fn) throw new Error(`Unknown call ${name}`);
  return fn(e, ...(args as never[]));
});
ipcMain.on('log', (e, level: LogLine['level'], text: string) => {
  const t = [...tools.values()].find((x) => x.win.webContents === e.sender);
  log(level, String(text).slice(0, 2000), t ? t.win.getTitle() : 'App');
});

app.on('second-instance', () => openLauncher());
app.on('window-all-closed', () => app.quit());
let cleaned = false;
let exitTimer: NodeJS.Timeout | undefined;
let recordingsClosed = false;
app.on('before-quit', (e) => {
  // Recordings are closed properly first (a killed recorder leaves a file that won't play); then quitting goes on.
  if (recorder.active() && !recordingsClosed) {
    e.preventDefault();
    recordingsClosed = true;
    log('info', 'Finishing recordings before quitting');
    void recorder.stopAll().then(() => app.quit());
    return;
  }
  quitting = true;
  saveNow();
  // If anything holds the quit up (a screen chosen in the desktop's dialog but never used can), it ends anyway.
  exitTimer ??= setTimeout(() => {
    log('warn', 'The app did not end by itself after quitting; ending it');
    tidy();
    app.exit(0);
  }, 5000);
});
/**
 * The virtual microphone and system-sound source go with the app. Done at once, without holding the quit up: once
 * will-quit has been held back, Electron ignores quitting again, and the update (installed on 'quit') never would be.
 */
function tidy(): void {
  if (cleaned) return;
  cleaned = true;
  webcam.disposeNow();
  disposeSystemSound();
  discovery.stopNow();
  web.stop();
}
app.on('will-quit', () => {
  log('info', 'Quitting');
  tidy();
});
// Ended by the system (logging out, shutting down, kill): the same way as quitting, so the virtual devices go too.
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(sig, () => app.quit());
app.on('quit', (_e, code) => { if (!code) try { updater?.quit(updateNow); } catch { /* it is still there for next time */ } });

void app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(['media', 'display-capture', 'fullscreen', 'speaker-selection'].includes(permission)));
  session.defaultSession.setPermissionCheckHandler(() => true);
  session.defaultSession.setDisplayMediaRequestHandler((_req, cb) => {
    // The screen or window chosen in the capture window (on Wayland, in the desktop's own dialog).
    const s = chosenScreen;
    chosenScreen = null;
    if (s) cb({ video: s });
    else cb({});
  });
  startNdi();
  void applyWeb();
  updater = new Updater({
    automatic: () => settings.autoUpdate,
    // Not while a tool is sending or showing something (it says what in its status).
    busy: () => [...tools.values()].some((t) => t.status),
    changed: (s) => broadcast('update', s),
    log: (level, text) => log(level === 'err' ? 'error' : 'info', text, 'Updates'),
  }, { testFeedEnv: 'NT_UPDATE_FEED' });
  updater.start();
  openLauncher();
  // The tools that were open last time.
  const again = settings.reopen.slice();
  settings.reopen = [];
  for (const r of again) if (TOOLS.some((t) => t.id === r.tool)) openTool(r.tool, r.key);
});
