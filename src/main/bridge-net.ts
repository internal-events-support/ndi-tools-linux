// Bridge's connection: messages between two copies of the app over one TCP connection, encrypted and checked with a
// key both sides were given (AES-256-GCM, a key for each direction made from the shared key and a nonce from each
// side). A side with the wrong key can't read or send anything; the other side closes on the first message that
// doesn't check out.
//
// On the wire: each side first sends "NTB1" and 16 random bytes. Then frames: a 4-byte length, then the message
// encrypted, then its 16-byte tag. A message is a type byte and its payload.
import crypto from 'node:crypto';
import net from 'node:net';

const MAGIC = Buffer.from('NTB1');
const MAX = 16 * 1024 * 1024;

/** The key from what people typed: slow to work out, so guessing it from traffic is slow too. */
const keys = new Map<string, Buffer>();
export function deriveKey(passphrase: string): Buffer {
  let k = keys.get(passphrase);
  if (!k) { k = crypto.scryptSync(passphrase, 'ndi-tools-linux bridge v1', 32, { N: 1 << 14 }); keys.set(passphrase, k); }
  return k;
}

export interface Peer {
  /** Sends a message; false if the connection is gone. */
  send(type: number, payload?: Uint8Array): boolean;
  sendJson(type: number, value: unknown): boolean;
  /** Bytes waiting to go out (to drop video when the line can't keep up). */
  buffered(): number;
  address(): string;
  close(reason?: string): void;
  onMessage: (type: number, payload: Buffer) => void;
  onOpen: () => void;
  onClose: (reason: string) => void;
}

/** Runs the handshake and framing on a connected socket. */
export function wrap(socket: net.Socket, passphrase: string): Peer {
  const key = deriveKey(passphrase);
  const mine = crypto.randomBytes(16);
  let theirs: Buffer | null = null;
  let sendKey: Buffer | null = null, recvKey: Buffer | null = null;
  let sendN = 0n, recvN = 0n;
  let buf: Buffer = Buffer.alloc(0);
  let open = false, closed = false, gotFirst = false;
  // Kept: once the socket closes it no longer knows.
  let addr = socket.remoteAddress ?? '';
  socket.once('connect', () => { addr = socket.remoteAddress ?? addr; });
  socket.setNoDelay(true);
  socket.setKeepAlive(true, 10_000);

  const iv = (n: bigint) => { const b = Buffer.alloc(12); b.writeBigUInt64BE(n, 4); return b; };
  const peer: Peer = {
    onMessage: () => undefined,
    onOpen: () => undefined,
    onClose: () => undefined,
    send(type, payload = new Uint8Array(0)) {
      if (!open || closed || !sendKey) return false;
      const c = crypto.createCipheriv('aes-256-gcm', sendKey, iv(sendN++));
      const body = Buffer.concat([c.update(Buffer.from([type])), c.update(payload), c.final(), c.getAuthTag()]);
      const len = Buffer.alloc(4);
      len.writeUInt32BE(body.length);
      socket.write(len);
      return socket.write(body) || true;
    },
    sendJson(type, value) { return peer.send(type, Buffer.from(JSON.stringify(value))); },
    buffered: () => socket.writableLength,
    address: () => (socket.remoteAddress ?? addr).replace(/^::ffff:/, ''),
    close(reason = 'Closed') {
      if (closed) return;
      closed = true;
      socket.destroy();
      peer.onClose(reason);
    },
  };

  const fail = (reason: string) => peer.close(reason);
  /** A frame length that can't happen: "your key was refused", so the other side can say why. Not secret. */
  const REFUSED = 0xffffffff;
  socket.on('data', (chunk: Buffer) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    if (!theirs) {
      if (buf.length < 20) return;
      if (!buf.subarray(0, 4).equals(MAGIC)) return fail('That isn’t an NDI Tools for Linux bridge');
      theirs = buf.subarray(4, 20);
      buf = buf.subarray(20);
      sendKey = crypto.createHmac('sha256', key).update('k|').update(mine).update(theirs).digest();
      recvKey = crypto.createHmac('sha256', key).update('k|').update(theirs).update(mine).digest();
      open = true;
      peer.onOpen();
    }
    while (buf.length >= 4) {
      const n = buf.readUInt32BE(0);
      if (n === REFUSED) return fail('The key doesn’t match');
      if (n < 17 || n > MAX) return fail('The connection sent something that doesn’t make sense');
      if (buf.length < 4 + n) break;
      const body = buf.subarray(4, 4 + n);
      buf = buf.subarray(4 + n);
      let plain: Buffer;
      try {
        const d = crypto.createDecipheriv('aes-256-gcm', recvKey!, iv(recvN++));
        d.setAuthTag(body.subarray(body.length - 16));
        plain = Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()]);
      } catch {
        if (!gotFirst) {
          // Told, so the other side knows it's the key and not the network.
          const m = Buffer.alloc(4);
          m.writeUInt32BE(REFUSED);
          socket.end(m);
        }
        return fail(gotFirst ? 'A message didn’t check out, so the connection was closed' : 'The key doesn’t match');
      }
      gotFirst = true;
      peer.onMessage(plain[0], plain.subarray(1));
      if (closed) return;
    }
  });
  socket.on('error', (e: NodeJS.ErrnoException) => fail(
    e.code === 'ECONNREFUSED' ? 'Nothing answered at that address and port'
      : e.code === 'ETIMEDOUT' || e.code === 'EHOSTUNREACH' ? 'That address can’t be reached'
      : e.code === 'ENOTFOUND' ? 'That address isn’t known' : e.message));
  socket.on('close', () => fail('The connection closed'));
  socket.write(Buffer.concat([MAGIC, mine]));
  return peer;
}

/** Listens for bridges joining. Resolves once listening; `stop` ends it and every connection. */
export function host(port: number, passphrase: string, onPeer: (p: Peer) => void): Promise<{ stop(): void }> {
  return new Promise((res, rej) => {
    const peers = new Set<Peer>();
    const server = net.createServer((socket) => {
      const p = wrap(socket, passphrase);
      peers.add(p);
      const close = p.onClose;
      p.onClose = (r) => { peers.delete(p); close(r); };
      onPeer(p);
    });
    server.once('error', (e: NodeJS.ErrnoException) => rej(new Error(e.code === 'EADDRINUSE' ? `Port ${port} is in use` : e.code === 'EACCES' ? `Port ${port} needs an administrator; use one above 1024` : e.message)));
    server.listen(port, '0.0.0.0', () => res({ stop() { server.close(); for (const p of [...peers]) p.close('The host stopped'); } }));
  });
}

/** Joins a host. The peer's onOpen fires once the handshake is done; onClose if it fails. */
export function join(address: string, port: number, passphrase: string): Peer {
  const socket = net.connect({ host: address, port, timeout: 10_000 });
  socket.once('timeout', () => socket.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
  socket.once('connect', () => socket.setTimeout(0));
  return wrap(socket, passphrase);
}
