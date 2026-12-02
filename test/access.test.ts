import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyForm, check, readConfig, save, toForm, type AccessForm } from '../src/main/access';

test('no settings file means NDI’s defaults', () => {
  const f = toForm({});
  assert.deepEqual(f.sendGroups, ['Public']);
  assert.deepEqual(f.recvGroups, ['Public']);
  assert.equal(f.receiveMode, 'rudp');
  assert.equal(f.multicastReceive, true);
  assert.equal(f.multicastSend, false);
  assert.equal(f.multicastPrefix, '239.255.0.0');
  assert.equal(f.multicastTtl, 1);
  assert.deepEqual(f.remoteIps, []);
});

test('the form reads what NDI Access Manager writes', () => {
  const f = toForm({ ndi: {
    groups: { send: 'Studio A,Public', recv: 'Studio A' },
    networks: { ips: '10.0.0.5, 10.0.0.6,', discovery: '10.0.0.1:5959' },
    adapters: { allowed: ['192.168.1.20'] },
    rudp: { recv: { enable: false } }, tcp: { recv: { enable: true } },
    multicast: { send: { enable: true, netprefix: '239.1.0.0', netmask: '255.255.0.0', ttl: 4 }, recv: { enable: false } },
  } });
  assert.deepEqual(f.sendGroups, ['Studio A', 'Public']);
  assert.deepEqual(f.recvGroups, ['Studio A']);
  assert.deepEqual(f.remoteIps, ['10.0.0.5', '10.0.0.6']);
  assert.deepEqual(f.discovery, ['10.0.0.1:5959']);
  assert.deepEqual(f.adapters, ['192.168.1.20']);
  assert.equal(f.receiveMode, 'multitcp');
  assert.equal(f.multicastReceive, false);
  assert.equal(f.multicastSend, true);
  assert.equal(f.multicastTtl, 4);
});

test('the receive modes follow NDI’s order: RUDP, then multi-TCP, then UDP, then one TCP connection', () => {
  const mode = (rudp: boolean, tcp: boolean, unicast: boolean) => toForm({ ndi: { rudp: { recv: { enable: rudp } }, tcp: { recv: { enable: tcp } }, unicast: { recv: { enable: unicast } } } }).receiveMode;
  assert.equal(mode(true, true, true), 'rudp');
  assert.equal(mode(false, true, true), 'multitcp');
  assert.equal(mode(false, false, true), 'udp');
  assert.equal(mode(false, false, false), 'tcp');
  for (const m of ['rudp', 'multitcp', 'udp', 'tcp'] as const) {
    assert.equal(toForm(applyForm({}, { ...toForm({}), receiveMode: m })).receiveMode, m, m);
  }
});

test('saving keeps settings the form doesn’t show', () => {
  const before = { ndi: { machinename: 'X', sourcefilter: { regex: 'A.*' }, codec: { shq: { quality: 150 } }, groups: { send: 'Public' } }, other: 1 };
  const after = applyForm(before, { ...toForm(before), sendGroups: ['Studio B'] });
  const ndi = after.ndi as Record<string, unknown>;
  assert.equal(ndi.machinename, 'X');
  assert.deepEqual(ndi.sourcefilter, { regex: 'A.*' });
  assert.deepEqual(ndi.codec, { shq: { quality: 150 } });
  assert.equal(after.other, 1);
  assert.deepEqual(ndi.groups, { send: 'Studio B', recv: 'Public' });
  // The original is untouched.
  assert.deepEqual(before.ndi.groups, { send: 'Public' });
});

test('values are checked before saving', () => {
  const ok = toForm({});
  assert.equal(check(ok), '');
  const bad = (p: Partial<AccessForm>) => check({ ...ok, ...p });
  assert.match(bad({ remoteIps: ['not an address!'] }), /not an address/);
  assert.match(bad({ discovery: ['10.0.0.1:99999'] }), /discovery/);
  assert.match(bad({ adapters: ['eth0'] }), /adapter/);
  assert.match(bad({ multicastTtl: 0 }), /TTL/);
  assert.match(bad({ sendGroups: ['a,b'] }), /comma/);
  assert.equal(bad({ remoteIps: ['studio-pc.local', '10.1.2.3'], discovery: ['disco:5959', '10.0.0.2'] }), '');
});

test('save writes the file, keeps a copy of the old one, and refuses bad values', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-access-'));
  const file = path.join(dir, '.ndi', 'ndi-config.v1.json');
  save({ ...toForm({}), recvGroups: ['Public', 'Studio A'] }, file);
  assert.deepEqual(toForm(readConfig(file)).recvGroups, ['Public', 'Studio A']);
  save({ ...toForm(readConfig(file)), discovery: ['10.0.0.9'] }, file);
  assert.ok(fs.existsSync(file + '.bak'));
  assert.deepEqual(toForm(readConfig(file + '.bak')).discovery, []);
  assert.deepEqual(toForm(readConfig(file)).discovery, ['10.0.0.9']);
  assert.throws(() => save({ ...toForm({}), multicastTtl: 999 }, file), /TTL/);
  assert.deepEqual(toForm(readConfig(file)).discovery, ['10.0.0.9']);
  fs.rmSync(dir, { recursive: true, force: true });
});
