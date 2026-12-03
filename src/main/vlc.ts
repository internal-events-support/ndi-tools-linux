// NDI for VLC: the plugin (vlc/ndi_vlc.c) in VLC's plugin folder, and VLC's preferences.
//
// The .deb puts the plugin into VLC when it installs. From the AppImage, or after VLC was installed later, the app
// installs it itself, asking for an administrator's password (pkexec). Making NDI VLC's default output is a user
// preference, in ~/.config/vlc/vlcrc.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findOnPath } from '@neriftafu/app-core/main/platform';
import type { VlcState } from '../shared/types';

const PLUGIN = 'libndi_plugin.so';
/** Where the plugin looks for libndi when NDI Tools for Linux isn't in /opt (the AppImage). */
export const SHARED_LIB_DIR = '/usr/local/lib/ndi-tools-linux';

const pluginDirs = (): string[] => {
  const dirs: string[] = [];
  for (const base of ['/usr/lib', '/usr/lib64']) {
    try {
      for (const d of fs.readdirSync(base)) {
        const p = path.join(base, d, 'vlc', 'plugins');
        if (fs.existsSync(p)) dirs.push(p);
      }
    } catch { /* no such folder */ }
    if (fs.existsSync(path.join(base, 'vlc', 'plugins'))) dirs.push(path.join(base, 'vlc', 'plugins'));
  }
  return dirs;
};

export const vlcrc = (): string => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'vlc', 'vlcrc');

/** The value of a setting in vlcrc text, or '' when it's unset or commented out. */
export function rcGet(text: string, key: string): string {
  const m = new RegExp(`^${key}=(.*)$`, 'm').exec(text);
  return m ? m[1].trim() : '';
}

/** vlcrc text with a setting set (value '' comments it out, so VLC uses its default). */
export function rcSet(text: string, key: string, value: string): string {
  const line = value ? `${key}=${value}` : `#${key}=`;
  const re = new RegExp(`^#?${key}=.*$`, 'm');
  if (re.test(text)) return text.replace(re, line);
  return `${text}${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`;
}

export class Vlc {
  private version = '';
  constructor(private bundled: string, private log: (level: 'info' | 'warn' | 'error', text: string) => void) {}

  async state(): Promise<VlcState> {
    const vlc = findOnPath('vlc') ?? '';
    let real = vlc;
    try { real = vlc ? fs.realpathSync(vlc) : ''; } catch { /* keep it */ }
    const snap = real.startsWith('/snap/');
    if (vlc && !this.version) this.version = await new Promise<string>((res) => execFile(vlc, ['--version'], { timeout: 8000 }, (_e, out) => res((/VLC (?:media player )?version ([\w.~-]+)/i.exec(String(out)) ?? [])[1] ?? '')));
    let rc = '';
    try { rc = fs.readFileSync(vlcrc(), 'utf8'); } catch { /* VLC hasn't saved preferences yet */ }
    return {
      vlc,
      version: this.version,
      snap,
      installed: pluginDirs().some((d) => fs.existsSync(path.join(d, 'video_output', PLUGIN))),
      bundled: fs.existsSync(this.bundled) ? this.bundled : '',
      isDefault: rcGet(rc, 'vout') === 'ndi' && rcGet(rc, 'aout') === 'ndi',
      name: rcGet(rc, 'ndi-name') || 'VLC',
    };
  }

  /** Puts the plugin into VLC (and libndi where the plugin finds it), after the system asks for a password. */
  async install(ndiLib: string): Promise<void> {
    const dirs = pluginDirs();
    if (!dirs.length) throw new Error('VLC is not installed. Install it from Software or with: sudo apt install vlc');
    if (!fs.existsSync(this.bundled)) throw new Error('This copy of the app has no VLC plugin in it');
    const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
    const steps: string[] = [];
    for (const d of dirs) {
      steps.push(`install -D -m 0644 ${q(this.bundled)} ${q(path.join(d, 'video_output', PLUGIN))}`);
      steps.push(`{ [ -x ${q(path.join(path.dirname(d), 'vlc-cache-gen'))} ] && ${q(path.join(path.dirname(d), 'vlc-cache-gen'))} ${q(d)} || true; }`);
    }
    // Outside /opt (the AppImage), libndi goes where the plugin looks for it.
    if (ndiLib && !ndiLib.startsWith('/opt/')) steps.push(`install -D -m 0644 ${q(fs.realpathSync(ndiLib))} ${q(path.join(SHARED_LIB_DIR, 'libndi.so.6'))}`);
    await this.root(steps.join(' && '));
    this.log('info', 'NDI for VLC installed');
  }

  async uninstall(): Promise<void> {
    const steps = pluginDirs().filter((d) => fs.existsSync(path.join(d, 'video_output', PLUGIN))).map((d) => {
      const cache = path.join(path.dirname(d), 'vlc-cache-gen');
      return `rm -f '${path.join(d, 'video_output', PLUGIN)}' && { [ -x '${cache}' ] && '${cache}' '${d}' || true; }`;
    });
    // The copy of libndi put there for the AppImage.
    if (fs.existsSync(SHARED_LIB_DIR)) steps.push(`rm -rf '${SHARED_LIB_DIR}'`);
    if (!steps.length) return;
    await this.root(steps.join(' && '));
    this.log('info', 'NDI for VLC removed');
  }

  private root(script: string): Promise<void> {
    return new Promise((res, rej) => execFile('pkexec', ['sh', '-c', script], { timeout: 120e3 }, (e, _o, err) => {
      if (!e) return res();
      // 126: the password was refused or the dialog closed.
      rej(new Error((e as NodeJS.ErrnoException & { code?: number }).code === 126 ? 'Not changed: the password was not given' : String(err || e.message).trim().split('\n').pop()));
    }));
  }

  /** Makes NDI VLC's video and audio output, or puts VLC's own back. */
  setDefault(on: boolean, name: string): void {
    const file = vlcrc();
    let rc = '';
    try { rc = fs.readFileSync(file, 'utf8'); } catch { /* new */ }
    rc = rcSet(rc, 'vout', on ? 'ndi' : '');
    rc = rcSet(rc, 'aout', on ? 'ndi' : '');
    rc = rcSet(rc, 'ndi-name', name.trim() && name.trim() !== 'VLC' ? name.trim() : '');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, rc);
  }

  /** Plays files in a new VLC that sends to NDI, whatever its preferences say. */
  play(files: string[], name: string, env: NodeJS.ProcessEnv): void {
    const vlc = findOnPath('vlc');
    if (!vlc) throw new Error('VLC is not installed');
    const args = ['--vout=ndi', '--aout=ndi', `--ndi-name=${name.trim() || 'VLC'}`, ...files];
    spawn(vlc, args, { detached: true, stdio: 'ignore', env }).unref();
    const what = !files.length ? 'what it plays' : files.length === 1 ? path.basename(files[0]) : `${files.length} files`;
    this.log('info', `VLC sending ${what} as "${name || 'VLC'}"`);
  }
}
