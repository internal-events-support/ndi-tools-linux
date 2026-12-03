// Discovery Server: runs NDI's own discovery server (ndi-discovery-server, from the NDI SDK, carried beside libndi),
// and follows what it says: the port it runs on, sources added and removed, and how many apps are listening.
//
// NDI apps that are pointed at it (Access Manager › Discovery) find sources through it instead of multicast DNS, for
// networks where sources aren't found on their own (other subnets, the cloud, networks that block multicast).
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';

export interface DiscoveryState {
  /** The server program is there. */
  available: boolean;
  running: boolean;
  /** The port it runs on (once it says so). */
  port: number;
  bind: string;
  sources: string[];
  /** Its counts, e.g. "Num of source (legacy) listeners" → 2. */
  counts: Record<string, number>;
  log: string[];
  error: string;
  startedAt: number;
}

/** What a line of the server's output says, if anything worth keeping. */
export function parseLine(line: string): { added?: string; removed?: string; port?: number; count?: [string, number] } {
  const text = line.replace(/^\s*\d+:\d{2}:\d{2}\s*:\s*/, '').trim();
  let m = /^Added Source\s*:\s*(.+)$/.exec(text);
  if (m) return { added: m[1].trim() };
  m = /^Removed Source\s*:\s*(.+)$/.exec(text);
  if (m) return { removed: m[1].trim() };
  m = /^Running server on port:\s*(\d+)/.exec(text);
  if (m) return { port: Number(m[1]) };
  m = /^(Num[^:]*?)\s*:\s*(\d+)$/.exec(text);
  if (m) return { count: [m[1].trim(), Number(m[2])] };
  return {};
}

/** Whether something already listens on the port (another discovery server, say). */
export function portFree(port: number, host = '0.0.0.0'): Promise<boolean> {
  return new Promise((res) => {
    const s = net.createServer();
    s.once('error', () => res(false));
    s.once('listening', () => s.close(() => res(true)));
    s.listen(port, host);
  });
}

export class DiscoveryServer {
  private child: ChildProcess | null = null;
  private s: DiscoveryState;

  constructor(private bin: string, private changed: (s: DiscoveryState) => void, private log: (level: 'info' | 'warn' | 'error', text: string) => void) {
    this.s = { available: fs.existsSync(bin), running: false, port: 0, bind: '', sources: [], counts: {}, log: [], error: '', startedAt: 0 };
  }

  state(): DiscoveryState { return this.s; }
  private set(p: Partial<DiscoveryState>): void { this.s = { ...this.s, ...p }; this.changed(this.s); }

  async start(port: number, bind: string): Promise<void> {
    if (this.child) await this.stop();
    if (!this.s.available) throw new Error('This copy of the app has no discovery server in it');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('The port is 1 to 65535');
    if (!(await portFree(port, bind || '0.0.0.0'))) {
      const error = `Port ${port} is in use${port === 5959 ? ': another discovery server may be running on this computer' : ''}`;
      this.set({ error });
      throw new Error(error);
    }
    const args = ['-port', String(port), ...(bind ? ['-bind', bind] : [])];
    const child = spawn(this.bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;
    this.set({ running: true, port, bind, sources: [], counts: {}, log: [], error: '', startedAt: Date.now() });
    this.log('info', `Discovery server started on port ${port}${bind ? ` (${bind})` : ''}`);
    let rest = '';
    const take = (chunk: Buffer) => {
      const lines = (rest + chunk.toString()).split('\n');
      rest = lines.pop() ?? '';
      for (const raw of lines) {
        const line = raw.replace(/\r/g, '').trimEnd();
        if (!line.trim()) continue;
        const p = parseLine(line);
        const log = [...this.s.log, line.trim()].slice(-300);
        const upd: Partial<DiscoveryState> = { log };
        if (p.port) upd.port = p.port;
        if (p.added && !this.s.sources.includes(p.added)) upd.sources = [...this.s.sources, p.added].sort();
        if (p.removed) upd.sources = this.s.sources.filter((x) => x !== p.removed);
        if (p.count) upd.counts = { ...this.s.counts, [p.count[0]]: p.count[1] };
        this.set(upd);
      }
    };
    child.stdout!.on('data', take);
    child.stderr!.on('data', take);
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      const stopped = signal === 'SIGTERM' || signal === 'SIGINT';
      const error = stopped ? '' : `The discovery server stopped (${signal ?? `code ${code}`})${this.s.log.length ? `: ${this.s.log[this.s.log.length - 1]}` : ''}`;
      if (error) this.log('error', error);
      this.set({ running: false, sources: [], counts: {}, error });
    });
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    await new Promise<void>((res) => {
      const t = setTimeout(() => { child.kill('SIGKILL'); res(); }, 3000);
      child.once('exit', () => { clearTimeout(t); res(); });
      child.kill('SIGTERM');
    });
    this.log('info', 'Discovery server stopped');
  }

  /** At once, as the app ends. */
  stopNow(): void { this.child?.kill('SIGTERM'); this.child = null; }
}
