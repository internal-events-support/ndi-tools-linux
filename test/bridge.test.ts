import assert from 'node:assert/strict';
import test from 'node:test';
import { host, join, type Peer } from '../src/main/bridge-net';

const opened = (p: Peer) => new Promise<void>((res, rej) => { p.onOpen = () => res(); p.onClose = (r) => rej(new Error(r)); });
const message = (p: Peer) => new Promise<[number, Buffer]>((res) => { p.onMessage = (t, b) => res([t, Buffer.from(b)]); });

test('bridge: messages both ways with the same key, encrypted', async () => {
  let server!: Peer;
  const got = new Promise<Peer>((res) => { void host(0 + 47811, 'correct horse', (p) => { server = p; res(p); }).then((h) => (stop = h.stop)); });
  let stop = () => {};
  await new Promise((r) => setTimeout(r, 50));
  const client = join('127.0.0.1', 47811, 'correct horse');
  await opened(client);
  await got;
  const toServer = message(server);
  client.sendJson(1, { hello: 'there' });
  const [t, b] = await toServer;
  assert.equal(t, 1);
  assert.deepEqual(JSON.parse(b.toString()), { hello: 'there' });
  // A big binary message back.
  const big = Buffer.alloc(3_000_000, 7);
  const toClient = message(client);
  server.send(4, big);
  const [t2, b2] = await toClient;
  assert.equal(t2, 4);
  assert.equal(b2.length, big.length);
  assert.equal(b2[2_999_999], 7);
  client.close();
  stop();
});

test('bridge: a different key is refused', async () => {
  let reason = '';
  const h = await host(47812, 'right key', (p) => { p.onClose = (r) => { reason = r; }; });
  const client = join('127.0.0.1', 47812, 'wrong key');
  await new Promise<void>((res) => { client.onOpen = () => { client.sendJson(1, { hi: 1 }); }; client.onClose = () => res(); setTimeout(res, 3000); });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(reason, 'The key doesn’t match');
  h.stop();
});

test('bridge: nothing at the address', async () => {
  const client = join('127.0.0.1', 47813, 'k');
  const r = await new Promise<string>((res) => { client.onClose = res; });
  assert.equal(r, 'Nothing answered at that address and port');
});

test('bridge: the side with the wrong key is told so', async () => {
  const h = await host(47814, 'right key', () => undefined);
  const client = join('127.0.0.1', 47814, 'wrong key');
  const reason = await new Promise<string>((res) => { client.onOpen = () => { client.sendJson(1, { hi: 1 }); }; client.onClose = res; });
  assert.equal(reason, 'The key doesn’t match');
  h.stop();
});
