// Webcam Input's system side: the virtual camera (a v4l2loopback device) and the virtual microphone (a PulseAudio /
// PipeWire sink whose sound comes out of a source called "NDI Webcam Audio").
//
// v4l2loopback is a kernel module from the distribution (v4l2loopback-dkms). Loading it needs an administrator, and
// with Secure Boot on, the first install asks for a key to be enrolled at the next start. The app loads it with the
// options it needs, and can make that happen at every start.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { findOnPath } from '@neriftafu/app-core/main/platform';
import type { WebcamSystem } from '../shared/types';

export const CAMERA_LABEL = 'NDI Webcam';
const VIDEO_NR = 40;
export const SINK = 'ndi_webcam_audio';
export const MIC = 'ndi_webcam_mic';
export const MIC_LABEL = 'NDI Webcam Audio';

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
    if (await this.micExists()) return;
    const load = async (args: string[]) => {
      const r = await run('pactl', ['load-module', ...args]);
      const n = Number(r.out.trim());
      if (!r.ok || !Number.isInteger(n)) throw new Error(`The virtual microphone could not be made: ${r.out.trim()}`);
      this.modules.push(n);
    };
    const desc = (s: string) => `device.description="${s}"`;
    await load(['module-null-sink', `sink_name=${SINK}`, `sink_properties=${desc(`${MIC_LABEL} (to the microphone)`)}`, 'rate=48000', 'channels=2']);
    await load(['module-remap-source', `master=${SINK}.monitor`, `source_name=${MIC}`, `source_properties=${desc(MIC_LABEL)}`]);
    this.log('info', `Virtual microphone "${MIC_LABEL}" made`);
  }

  /** Takes away what the app made: call at quit. */
  async dispose(): Promise<void> {
    await this.setMic(false).catch(() => undefined);
  }
}
