// "This computer's sound" for Screen Capture: a PulseAudio / PipeWire source that carries whatever is playing (the
// default output's monitor), which the capture window then records like a microphone. It exists while the app runs.
import { execFile, execFileSync } from 'node:child_process';
import { findOnPath } from '@neriftafu/app-core/main/platform';
import { props, unloadNamed } from './webcam';

export const SYSTEM_SOUND = 'ndi_tools_system_sound';
export const SYSTEM_SOUND_LABEL = 'NDI Tools: this computer’s sound';

const pactl = (args: string[]): Promise<{ ok: boolean; out: string }> =>
  new Promise((res) => execFile('pactl', args, { timeout: 10e3 }, (e, out, err) => res({ ok: !e, out: String(out) + String(err) })));

let module = 0;

/** Makes the source (once). Returns its label, which the window finds among its microphones. */
export async function systemSound(): Promise<string> {
  if (!findOnPath('pactl')) throw new Error('pactl is not installed (sudo apt install pulseaudio-utils)');
  const have = await pactl(['list', 'short', 'sources']);
  if (module && have.ok && have.out.split('\n').some((l) => l.split('\t')[1] === SYSTEM_SOUND)) return SYSTEM_SOUND_LABEL;
  await unloadNamed(SYSTEM_SOUND);
  const r = await pactl(['load-module', 'module-remap-source', 'master=@DEFAULT_MONITOR@', `source_name=${SYSTEM_SOUND}`, props('source', SYSTEM_SOUND_LABEL)]);
  const n = Number(r.out.trim());
  if (!r.ok || !Number.isInteger(n)) throw new Error(`This computer's sound could not be captured: ${r.out.trim()}`);
  module = n;
  return SYSTEM_SOUND_LABEL;
}

/** Removes the source, at once: used as the app ends, which mustn't wait. */
export function disposeSystemSound(): void {
  if (module) {
    try { execFileSync('pactl', ['unload-module', String(module)], { timeout: 3000, stdio: 'ignore' }); } catch { /* already gone */ }
  }
  module = 0;
}
