// Every window's link to the main process (window.nt), and for the tools the native addons (window.native): NDI, and
// the virtual webcam's writer. Tool windows only ever show the app's own pages, so they share the page's world and
// frames go straight from NDI into WebGL without copies through the main process.
import { ipcRenderer } from 'electron';
import path from 'node:path';
import { loadNdi } from '@neriftafu/app-core/main/ndi';
import fs from 'node:fs';
import os from 'node:os';
import * as bridgeNet from './main/bridge-net';

const CHANNELS = ['sources', 'ndi', 'log', 'tools', 'update', 'settings', 'access', 'vlc', 'webcam', 'discovery', 'record', 'web'];
const root = path.join(__dirname, '..');

/** This computer's name as NDI gives it: the machine name in NDI's settings if one is set, else the hostname. */
function machineName(): string {
  try {
    const file = path.join(process.env.NDI_CONFIG_DIR || path.join(os.homedir(), '.ndi'), 'ndi-config.v1.json');
    const name = (JSON.parse(fs.readFileSync(file, 'utf8')) as { ndi?: { machinename?: unknown } }).ndi?.machinename;
    if (typeof name === 'string' && name.trim()) return name.trim().toUpperCase();
  } catch { /* none set */ }
  return os.hostname().toUpperCase();
}

const nt = {
  call: <T = unknown>(name: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke('nt', name, ...args) as Promise<T>,
  on: (name: string, fn: (...a: unknown[]) => void) => {
    if (CHANNELS.includes(name)) ipcRenderer.on(name, (_e, ...a) => fn(...a));
  },
  /** Something worth seeing in Settings > Activity. */
  log: (level: 'info' | 'warn' | 'error', text: string) => ipcRenderer.send('log', level, text),
  version: process.env.NT_VERSION ?? '',
};

let ndi: ReturnType<typeof loadNdi> | null = null;
let v4l2: unknown = undefined;
const native = {
  /** The NDI addon, loaded on first use. */
  ndi: () => (ndi ??= loadNdi(root)),
  /** The V4L2 writer, or null. */
  v4l2: () => {
    if (v4l2 !== undefined) return v4l2;
    const candidates = [path.join(root, 'build', 'Release', 'ndi_tools_v4l2.node'), path.join(root.replace(/app\.asar$/, 'app.asar.unpacked'), 'build', 'Release', 'ndi_tools_v4l2.node')];
    v4l2 = null;
    for (const f of candidates) {
      try { v4l2 = (module.require ?? require)(f); break; } catch { /* next */ }
    }
    return v4l2;
  },
  /** Bridge's encrypted connections (the page can't open sockets itself). */
  bridge: { host: bridgeNet.host, join: bridgeNet.join, hostname: machineName },
};

Object.assign(window, { nt, native });
