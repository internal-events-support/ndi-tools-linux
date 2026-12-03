// What the preload gives every page: window.nt (the main process) and window.native (NDI and the V4L2 writer).
import type { Ndi } from '@neriftafu/app-core/main/ndi';
import type { Peer } from '../main/bridge-net';
export type { Peer };

export interface Nt {
  call<T = unknown>(name: string, ...args: unknown[]): Promise<T>;
  on(name: string, fn: (...a: never[]) => void): void;
  log(level: 'info' | 'warn' | 'error', text: string): void;
  version: string;
}

export interface V4l2Output {
  write(data: ArrayBuffer | Uint8Array, width: number, height: number, format: 'UYVY' | 'BGRA' | 'BGRX', mirror?: boolean): boolean;
  close(): void;
}
export interface V4l2 {
  list(): { path: string; name: string; driver: string; loopback: boolean }[];
  Output: new (path: string, width: number, height: number, fpsN?: number, fpsD?: number) => V4l2Output;
}

interface Native {
  ndi(): { ndi: Ndi | null; error: string };
  v4l2(): V4l2 | null;
  bridge: {
    host(port: number, passphrase: string, onPeer: (p: Peer) => void): Promise<{ stop(): void }>;
    join(address: string, port: number, passphrase: string): Peer;
    hostname(): string;
  };
}

declare global {
  interface Window {
    nt: Nt;
    native: Native;
  }
}

export const nt = window.nt;
export const native = window.native;
