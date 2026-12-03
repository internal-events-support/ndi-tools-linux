// Webcam Input's system side: the virtual camera (a v4l2loopback device) and the virtual microphone (a PulseAudio /
// PipeWire sink whose sound comes out of a source called "NDI Webcam Audio").
//
// v4l2loopback is a kernel module from the distribution (v4l2loopback-dkms). Loading it needs an administrator, and
// with Secure Boot on, the first install asks for a key to be enrolled at the next start. The app loads it with the
// options it needs, and can make that happen at every start.
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { findOnPath } from '@neriftafu/app-core/main/platform';
import type { WebcamSystem } from '../shared/types';

export const CAMERA_LABEL = 'NDI Webcam';
const VIDEO_NR = 40;
export const SINK = 'ndi_webcam_audio';
export const MIC = 'ndi_webcam_mic';
export const MIC_LABEL = 'NDI Webcam Audio';
/** What the window plays into; its monitor is the microphone. */
export const MIC_SINK_LABEL = 'NDI Webcam Audio (to the microphone)';

/**
 * A module's name property. pactl hands the module one argument string, so a name with spaces is quoted inside the
 * property list, and the list itself quoted again: sink_properties="device.description='A name'".
 */
export function props(kind: 'sink' | 'source', description: string): string {
  return `${kind}_properties="device.description='${description.replace(/['"]/g, '')}'"`;
}

/** Unloads the PulseAudio modules that made sinks or sources with these names. */
export async function unloadNamed(...names: string[]): Promise<void> {
  const r = await run('pactl', ['list', 'short', 'modules']);
  if (!r.ok) return;
  for (const line of r.out.split('\n')) {
    const [id, , args = ''] = line.split('\t');
    if (names.some((n) => new RegExp(`(sink|source)_name=${n}(\\s|$)`).test(args))) await run('pactl', ['unload-module', id]);
  }
}

const run = (cmd: string, args: string[], timeout = 15e3): Promise<{ ok: boolean; out: string; code: number }> =>
  new Promise((res) => execFile(cmd, args, { timeout }, (e, out, err) => res({ ok: !e, out: String(out) + String(err), code: e ? Number((e as { code?: number }).code ?? 1) : 0 })));

type V4l2 = { list(): { path: string; name: string; driver: string; loopback: boolean }[] } | null;

export class Webcam {
  /** PulseAudio module numbers this app loaded, to unload at quit. */
  private modules: number[] = [];
  constructor(private v4l2: () => V4l2, private log: (level: 'info' | 'warn' | 'error', text: string) => void) {}

  async system(): Promise<WebcamSystem> {
    const modinfo = await run('modinfo', ['-n', 'v4l2loopback']);
    let devices: { path: string; name: string }[] = [];
    try { devices = (this.v4l2()?.list() ?? []).filter((d) => d.loopback).map((d) => ({ path: d.path, name: d.name })); } catch { /* none */ }
    const sb = await run('mokutil', ['--sb-state']);
    return {
      moduleInstalled: modinfo.ok || fs.existsSync('/sys/module/v4l2loopback'),
      devices,
      secureBoot: /SecureBoot enabled/i.test(sb.out),
      pactl: !!findOnPath('pactl'),
      mic: await this.micExists(),
    };
  }

  /**
   * Loads v4l2loopback with a camera called "NDI Webcam" (exclusive_caps, so browsers and call apps list it as a
   * camera), and when `always` is set, has the system do so at every start.
   */
  async setUp(always: boolean): Promise<void> {
    const opts = `devices=1 video_nr=${VIDEO_NR} card_label="${CAMERA_LABEL}" exclusive_caps=1`;
    const steps = [
      // Reloaded only when nothing is using it, so a camera in use isn't pulled away.
      `{ lsmod | grep -q '^v4l2loopback ' && modprobe -r v4l2loopback 2>/dev/null; true; }`,
      `modprobe v4l2loopback ${opts}`,
    ];
    if (always) {
      steps.push(`printf 'options v4l2loopback %s\\n' '${opts.replace(/'/g, '')}' > /etc/modprobe.d/ndi-webcam.conf`);
      steps.push(`echo v4l2loopback > /etc/modules-load.d/ndi-webcam.conf`);
    }
    const r = await run('pkexec', ['sh', '-c', steps.join(' && ')], 120e3);
    if (!r.ok) throw new Error(r.code === 126 ? 'Not changed: the password was not given' : `The virtual camera could not be set up: ${r.out.trim().split('\n').pop()}`);
    this.log('info', `Virtual camera set up${always ? ', and at every start' : ''}`);
  }

  private async micExists(): Promise<boolean> {
    if (!findOnPath('pactl')) return false;
    const r = await run('pactl', ['list', 'short', 'sources']);
    return r.ok && r.out.split('\n').some((l) => l.split('\t')[1] === MIC);
  }

  /** Makes the virtual microphone (for as long as the app runs), or removes it. */
  async setMic(on: boolean): Promise<void> {
    if (!findOnPath('pactl')) throw new Error('pactl is not installed (sudo apt install pulseaudio-utils)');
    if (!on) {
      for (const m of this.modules.splice(0).reverse()) await run('pactl', ['unload-module', String(m)]);
      return;
    }
    if (this.modules.length && await this.micExists()) return;
    // Left from a run that ended without tidying up: replaced, so its names are right.
    await unloadNamed(SINK, MIC);
    const load = async (args: string[]) => {
      const r = await run('pactl', ['load-module', ...args]);
      const n = Number(r.out.trim());
      if (!r.ok || !Number.isInteger(n)) throw new Error(`The virtual microphone could not be made: ${r.out.trim()}`);
      this.modules.push(n);
    };
    await load(['module-null-sink', `sink_name=${SINK}`, props('sink', MIC_SINK_LABEL), 'rate=48000', 'channels=2']);
    await load(['module-remap-source', `master=${SINK}.monitor`, `source_name=${MIC}`, props('source', MIC_LABEL)]);
    this.log('info', `Virtual microphone "${MIC_LABEL}" made`);
  }

  /** Takes away what the app made: call at quit. */
  async dispose(): Promise<void> {
    await this.setMic(false).catch(() => undefined);
  }

  /** The same, at once: used as the app ends, which mustn't wait. Each pactl call takes a few milliseconds. */
  disposeNow(): void {
    for (const m of this.modules.splice(0).reverse()) {
      try { execFileSync('pactl', ['unload-module', String(m)], { timeout: 3000, stdio: 'ignore' }); } catch { /* already gone */ }
    }
  }
}
