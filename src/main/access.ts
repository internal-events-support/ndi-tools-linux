// NDI's settings for this computer, as NDI Access Manager sets them: ~/.ndi/ndi-config.v1.json, which every NDI app
// reads when it starts (unless it's pointed at another folder with NDI_CONFIG_DIR). Settings the form doesn't show
// are kept as they are.
//
// From the NDI SDK manual (Configuration files):
//   groups.send / groups.recv        the groups senders are in, and the groups receivers look in ("Public")
//   networks.ips                     extra computers to find sources on, without mDNS
//   networks.discovery               discovery servers, comma separated, with :port if not 5959
//   adapters.allowed                 the network adapters NDI uses, by address; empty = NDI chooses
//   rudp / tcp / unicast .recv.enable  how this computer receives: Reliable UDP when allowed (the default), else
//                                    multi-TCP when allowed, else unicast UDP when allowed, else one TCP connection
//   multicast.recv.enable            receive by multicast when a sender offers it
//   multicast.send.{enable, netprefix, netmask, ttl}  send by multicast
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normaliseDiscovery } from '@neriftafu/app-core/main/ndi';

export type ReceiveMode = 'rudp' | 'multitcp' | 'udp' | 'tcp';

export interface AccessForm {
  sendGroups: string[];
  recvGroups: string[];
  remoteIps: string[];
  discovery: string[];
  adapters: string[];
  receiveMode: ReceiveMode;
  multicastReceive: boolean;
  multicastSend: boolean;
  multicastPrefix: string;
  multicastMask: string;
  multicastTtl: number;
}

type Json = Record<string, unknown>;

export const CONFIG_NAME = 'ndi-config.v1.json';
export const configFile = (): string => path.join(process.env.NDI_CONFIG_DIR || path.join(os.homedir(), '.ndi'), CONFIG_NAME);

const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const list = (v: unknown): string[] => (typeof v === 'string' ? v.split(',') : Array.isArray(v) ? v.map(String) : []).map((s) => s.trim()).filter(Boolean);
const flag = (v: unknown, dflt: boolean): boolean => (typeof v === 'boolean' ? v : dflt);
const at = (o: Json, ...keys: string[]): unknown => keys.reduce<unknown>((x, k) => obj(x)[k], o);

/** The form's view of a config (NDI's defaults where it says nothing). */
export function toForm(config: Json): AccessForm {
  const ndi = obj(config.ndi);
  const rudp = flag(at(ndi, 'rudp', 'recv', 'enable'), true);
  const tcp = flag(at(ndi, 'tcp', 'recv', 'enable'), false);
  const udp = flag(at(ndi, 'unicast', 'recv', 'enable'), true);
  const send = obj(at(ndi, 'multicast', 'send'));
  const ttl = Number(send.ttl);
  const groups = (k: string) => { const g = list(at(ndi, 'groups', k)); return g.length ? g : ['Public']; };
  return {
    sendGroups: groups('send'),
    recvGroups: groups('recv'),
    remoteIps: list(at(ndi, 'networks', 'ips')),
    discovery: list(at(ndi, 'networks', 'discovery')),
    adapters: list(at(ndi, 'adapters', 'allowed')),
    receiveMode: rudp ? 'rudp' : tcp ? 'multitcp' : udp ? 'udp' : 'tcp',
    multicastReceive: flag(at(ndi, 'multicast', 'recv', 'enable'), true),
    multicastSend: flag(send.enable, false),
    multicastPrefix: typeof send.netprefix === 'string' ? send.netprefix : '239.255.0.0',
    multicastMask: typeof send.netmask === 'string' ? send.netmask : '255.255.0.0',
    multicastTtl: Number.isInteger(ttl) && ttl > 0 ? ttl : 1,
  };
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/;

/** What's wrong with a form, or '' if nothing. */
export function check(f: AccessForm): string {
  const bad = (g: string) => /[,]/.test(g) || g.length > 64;
  if (f.sendGroups.some(bad) || f.recvGroups.some(bad)) return 'A group name is too long or has a comma in it';
  for (const ip of f.remoteIps) if (!IPV4.test(ip) && !HOST.test(ip)) return `"${ip}" is not an address`;
  if (f.discovery.length && normaliseDiscovery(f.discovery.join(',')) === null) return 'A discovery server is not an address, or its port is wrong';
  for (const a of f.adapters) if (!IPV4.test(a)) return `"${a}" is not a network adapter's address`;
  if (!IPV4.test(f.multicastPrefix)) return 'The multicast prefix is not an address';
  if (!IPV4.test(f.multicastMask)) return 'The multicast mask is not an address';
  if (!Number.isInteger(f.multicastTtl) || f.multicastTtl < 1 || f.multicastTtl > 255) return 'The multicast TTL is 1 to 255';
  return '';
}

/** The config with the form's settings in it; everything else in it is kept. */
export function applyForm(config: Json, f: AccessForm): Json {
  const out = structuredClone(config);
  const ndi = (out.ndi = obj(out.ndi));
  const sub = (o: Json, k: string): Json => (o[k] = obj(o[k]));
  const groups = sub(ndi, 'groups');
  groups.send = (f.sendGroups.length ? f.sendGroups : ['Public']).join(',');
  groups.recv = (f.recvGroups.length ? f.recvGroups : ['Public']).join(',');
  const networks = sub(ndi, 'networks');
  networks.ips = f.remoteIps.join(',');
  networks.discovery = f.discovery.length ? normaliseDiscovery(f.discovery.join(',')) ?? '' : '';
  sub(ndi, 'adapters').allowed = [...f.adapters];
  const recv = (k: string, on: boolean) => { sub(sub(ndi, k), 'recv').enable = on; };
  recv('rudp', f.receiveMode === 'rudp');
  recv('tcp', f.receiveMode === 'multitcp');
  // With Reliable UDP on it's used anyway; unicast UDP stays allowed as its fallback, as NDI has it by default.
  recv('unicast', f.receiveMode === 'rudp' || f.receiveMode === 'udp');
  const mc = sub(ndi, 'multicast');
  sub(mc, 'recv').enable = f.multicastReceive;
  Object.assign(sub(mc, 'send'), { enable: f.multicastSend, netprefix: f.multicastPrefix, netmask: f.multicastMask, ttl: f.multicastTtl });
  return out;
}

/** The config file, or {} if there isn't one. Throws if it's there but isn't JSON (so it isn't written over). */
export function readConfig(file = configFile()): Json {
  if (!fs.existsSync(file)) return {};
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  return obj(parsed);
}

/** Writes the form into the config file, keeping a copy of what was there as .bak. */
export function save(f: AccessForm, file = configFile()): void {
  const why = check(f);
  if (why) throw new Error(why);
  let before: Json = {};
  try { before = readConfig(file); } catch { /* not JSON: replaced, after the copy below */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak');
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(applyForm(before, f), null, 2) + '\n');
  fs.renameSync(tmp, file);
}

/** This computer's IPv4 network adapters, for choosing which NDI uses. */
export function adapters(): { name: string; address: string }[] {
  const out: { name: string; address: string }[] = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs ?? []) if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address });
  }
  return out;
}
