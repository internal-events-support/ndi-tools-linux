// Studio Monitor's recording: NDI's own recorder (ndi-record, from the NDI SDK, carried beside libndi) writes the
// source to a QuickTime file as it comes, without re-encoding. One recording per monitor window.
//
// It's stopped with <exit/> on its input, which closes the file properly: a recorder that's killed leaves a file
// without its index. So the app waits for recordings to finish before it ends.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface RecordState {
  recording: boolean;
  /** Recording has begun writing (the source's first audio and video have come). */
  started: boolean;
  source: string;
  file: string;
  frames: number;
  /** Seconds recorded. */
  seconds: number;
  vuDb: number;
  error: string;
}

/** A file name for a recording of `source` now: "<source> 2026-12-03 16.20.05.mov". */
export function recordFile(folder: string, source: string, now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}.${p(now.getMinutes())}.${p(now.getSeconds())}`;
  const name = source.replace(/[/\\:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'NDI';
  return path.join(folder, `${name} ${stamp}.mov`);
}

/** What a line of the recorder's output says. */
export function parseRecordLine(line: string): Partial<RecordState> & { stopped?: boolean; rate?: number } {
  const attr = (name: string) => new RegExp(`${name}="([^"]*)"`).exec(line)?.[1];
  if (line.includes('<record_started')) {
    const n = Number(attr('frame_rate_n')), d = Number(attr('frame_rate_d'));
    return { started: true, file: attr('filename') ?? undefined, rate: n && d ? n / d : undefined };
  }
  if (line.includes('<recording ')) {
    const out: Partial<RecordState> = {};
    const f = attr('no_frames'), vu = attr('vu_dB');
    if (f !== undefined) out.frames = Number(f);
    if (vu !== undefined) out.vuDb = Number(vu);
    return out;
  }
  if (line.includes('<record_stopped')) return { stopped: true, frames: Number(attr('no_frames') ?? 0) };
  return {};
}

interface Rec { child: ChildProcess; state: RecordState; rate: number }

export class Recorder {
  private recs = new Map<string, Rec>();

  constructor(private bin: string, private changed: (key: string, s: RecordState) => void, private log: (level: 'info' | 'warn' | 'error', text: string) => void) {}

  available(): boolean { return fs.existsSync(this.bin); }
  state(key: string): RecordState | null { return this.recs.get(key)?.state ?? null; }
  active(): number { return this.recs.size; }

  start(key: string, source: string, folder: string): RecordState {
    if (this.recs.has(key)) return this.recs.get(key)!.state;
    if (!this.available()) throw new Error('This copy of the app has no NDI recorder in it');
    if (!source) throw new Error('Choose a source to record');
    fs.mkdirSync(folder, { recursive: true });
    const file = recordFile(folder, source);
    // -nothumbnail: just the .mov (and NDI's small index beside it), no proxy file.
    const child = spawn(this.bin, ['-i', source, '-o', file, '-nothumbnail'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const rec: Rec = { child, rate: 0, state: { recording: true, started: false, source, file, frames: 0, seconds: 0, vuDb: -100, error: '' } };
    this.recs.set(key, rec);
    this.log('info', `Recording ${source} to ${file}`);
    let rest = '';
    let lastSent = 0;
    child.stdout!.on('data', (chunk: Buffer) => {
      const lines = (rest + chunk.toString()).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) {
        const p = parseRecordLine(line);
        if (p.rate) rec.rate = p.rate;
        const { stopped, rate: _rate, ...upd } = p;
        Object.assign(rec.state, upd);
        if (rec.rate) rec.state.seconds = rec.state.frames / rec.rate;
        // Each frame says so; the window hears about it a few times a second.
        const now = Date.now();
        if (stopped || p.started || now - lastSent > 250) { lastSent = now; this.changed(key, { ...rec.state }); }
      }
    });
    // Its notes go to stderr; the last ones explain a failure.
    let notes = '';
    child.stderr!.on('data', (c: Buffer) => { notes = (notes + c.toString()).slice(-2000); });
    child.on('exit', (code, signal) => {
      if (this.recs.get(key) !== rec) return;
      this.recs.delete(key);
      const ok = code === 0 || rec.state.started;
      const error = ok ? '' : `The recording stopped (${signal ?? `code ${code}`})${notes.trim() ? `: ${notes.trim().split('\n').pop()}` : ''}`;
      if (error) this.log('error', error);
      else this.log('info', `Recorded ${rec.state.file} (${Math.round(rec.state.seconds)} s)`);
      this.changed(key, { ...rec.state, recording: false, error });
    });
    return rec.state;
  }

  /** Stops a recording, closing its file properly; resolves once it's on disk. */
  stop(key: string): Promise<void> {
    const rec = this.recs.get(key);
    if (!rec) return Promise.resolve();
    return new Promise((res) => {
      const t = setTimeout(() => { rec.child.kill('SIGTERM'); res(); }, 15000);
      rec.child.once('exit', () => { clearTimeout(t); res(); });
      // <exit/> stops it and closes the file; it ends once its input is closed too.
      try { rec.child.stdin!.end('<exit/>\n'); } catch { rec.child.kill('SIGTERM'); }
    });
  }

  stopAll(): Promise<void> { return Promise.all([...this.recs.keys()].map((k) => this.stop(k))).then(() => undefined); }
}
