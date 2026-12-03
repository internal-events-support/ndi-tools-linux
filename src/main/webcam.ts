// Webcam Input's system side: four virtual cameras ("NDI Webcam 1" to "4", v4l2loopback devices) and a virtual
// microphone for each ("NDI Webcam Audio 1" to "4": a PulseAudio / PipeWire sink whose sound comes out of a source).
//
// v4l2loopback is a kernel module from the distribution (v4l2loopback-dkms). Loading it needs an administrator, and
// with Secure Boot on, the first install asks for a key to be enrolled at the next start. The app loads it with the
// options it needs, and can make that happen at every start.
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { findOnPath } from '@neriftafu/app-core/main/platform';
import type { WebcamSystem } from '../shared/types';

/** How many cameras there are, one per Webcam Input window. */
export const CAMERAS = 4;
const VIDEO_NR = 40;
export const cameraLabel = (n: number) => `NDI Webcam ${n}`;
export const cameraPath = (n: number) => `/dev/video${VIDEO_NR + n - 1}`;
/** Before there were four: one camera and microphone, without a number. */
export const OLD_CAMERA_LABEL = 'NDI Webcam';
const OLD_SINK = 'ndi_webcam_audio', OLD_MIC = 'ndi_webcam_mic';
export const sinkName = (n: number) => `ndi_webcam_audio_${n}`;
export const micName = (n: number) => `ndi_webcam_mic_${n}`;
export const micLabel = (n: number) => `NDI Webcam Audio ${n}`;
/** What a window plays into; its monitor is the microphone. */
export const micSinkLabel = (n: number) => `NDI Webcam Audio ${n} (to the microphone)`;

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
  /** PulseAudio module numbers this app loaded for each camera's microphone, to unload when it goes. */
  private modules = new Map<number, number[]>();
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
      mics: await this.micsThere(),
    };
  }

  /**
   * Loads v4l2loopback with four cameras, "NDI Webcam 1" to "4" (exclusive_caps, so browsers and call apps list them
   * as cameras), and when `always` is set, has the system do so at every start.
   */
  async setUp(always: boolean): Promise<void> {
    const n = Array.from({ length: CAMERAS }, (_, i) => i + 1);
    const opts = `devices=${CAMERAS} video_nr=${n.map((i) => VIDEO_NR + i - 1).join(',')} card_label="${n.map(cameraLabel).join(',')}" exclusive_caps=${n.map(() => 1).join(',')}`;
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
    if (!r.ok) throw new Error(r.code === 126 ? 'Not changed: the password was not given' : /in use/i.test(r.out) ? 'A virtual camera is in use: close the apps using it, then try again' : `The virtual cameras could not be set up: ${r.out.trim().split('\n').pop()}`);
    this.log('info', `${CAMERAS} virtual cameras set up${always ? ', and at every start' : ''}`);
  }

  private async micsThere(): Promise<number[]> {
    if (!findOnPath('pactl')) return [];
    const r = await run('pactl', ['list', 'short', 'sources']);
    if (!r.ok) return [];
    const names = new Set(r.out.split('\n').map((l) => l.split('\t')[1]));
    return Array.from({ length: CAMERAS }, (_, i) => i + 1).filter((n) => names.has(micName(n)));
  }

  /** Makes camera n's virtual microphone (for as long as its window is open), or removes it. */
  async setMic(n: number, on: boolean): Promise<void> {
    if (!findOnPath('pactl')) throw new Error('pactl is not installed (sudo apt install pulseaudio-utils)');
    if (!on) {
      for (const m of (this.modules.get(n) ?? []).reverse()) await run('pactl', ['unload-module', String(m)]);
      this.modules.delete(n);
      return;
    }
    if (this.modules.get(n)?.length && (await this.micsThere()).includes(n)) return;
    // Left from a run that ended without tidying up (or from before there were four): replaced, so the names are right.
    await unloadNamed(sinkName(n), micName(n), ...(n === 1 ? [OLD_SINK, OLD_MIC] : []));
    const mods: number[] = [];
    this.modules.set(n, mods);
    const load = async (args: string[]) => {
      const r = await run('pactl', ['load-module', ...args]);
      const id = Number(r.out.trim());
      if (!r.ok || !Number.isInteger(id)) throw new Error(`The virtual microphone could not be made: ${r.out.trim()}`);
      mods.push(id);
    };
    await load(['module-null-sink', `sink_name=${sinkName(n)}`, props('sink', micSinkLabel(n)), 'rate=48000', 'channels=2']);
    await load(['module-remap-source', `master=${sinkName(n)}.monitor`, `source_name=${micName(n)}`, props('source', micLabel(n))]);
    this.log('info', `Virtual microphone "${micLabel(n)}" made`);
  }

  /** Takes away what the app made: call at quit. */
  async dispose(): Promise<void> {
    for (const n of [...this.modules.keys()]) await this.setMic(n, false).catch(() => undefined);
  }

  /** The same, at once: used as the app ends, which mustn't wait. Each pactl call takes a few milliseconds. */
  disposeNow(): void {
    for (const mods of this.modules.values()) for (const m of [...mods].reverse()) {
      try { execFileSync('pactl', ['unload-module', String(m)], { timeout: 3000, stdio: 'ignore' }); } catch { /* already gone */ }
    }
    this.modules.clear();
  }
}
