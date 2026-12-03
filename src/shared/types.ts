// What the main process and the windows share.
import type { UpdateState } from '@neriftafu/app-core/shared/update';

export type { UpdateState };

export type ToolId = 'monitor' | 'capture' | 'patterns' | 'webcam' | 'access' | 'vlc' | 'discovery' | 'router' | 'bridge';

export interface ToolInfo {
  id: ToolId;
  name: string;
  /** One line on the launcher. */
  blurb: string;
  icon: string;
  /** Several windows of it can be open, each its own source or monitor. */
  many: boolean;
  /** At most this many of them. */
  max?: number;
}

export const TOOLS: ToolInfo[] = [
  { id: 'monitor', name: 'Studio Monitor', blurb: 'Watch and listen to NDI sources, one at a time or as a multiviewer.', icon: 'monitor', many: true },
  { id: 'capture', name: 'Screen Capture', blurb: 'Send a screen, a window or a camera on this computer as an NDI source.', icon: 'screen', many: true },
  { id: 'patterns', name: 'Test Patterns', blurb: 'Send colour bars, grids and tone as an NDI source.', icon: 'palette', many: true },
  { id: 'webcam', name: 'Webcam Input', blurb: 'Use NDI sources as up to four webcams and microphones in video-call apps.', icon: 'videoCam', many: true, max: 4 },
  { id: 'access', name: 'Access Manager', blurb: 'Choose which groups and networks NDI uses on this computer.', icon: 'people', many: false },
  { id: 'vlc', name: 'NDI for VLC', blurb: 'Opens VLC sending what it plays as an NDI source.', icon: 'film', many: false },
  { id: 'discovery', name: 'Discovery Server', blurb: 'Run an NDI discovery server, for networks where sources aren’t found on their own.', icon: 'database', many: false },
  { id: 'bridge', name: 'Bridge', blurb: 'NDI sources to and from another NDI Tools for Linux, over the internet.', icon: 'share', many: false },
  { id: 'router', name: 'Router', blurb: 'NDI sources of your own, each switched to any of eight others.', icon: 'route', many: false },
];

export interface Settings {
  autoUpdate: boolean;
  /** Tool windows that were open, opened again at start. */
  reopen: { tool: ToolId; key: string }[];
  /** Each tool window's own settings, by its key (e.g. "monitor-2"). */
  tools: Record<string, unknown>;
  /** Where Studio Monitor records; empty for Videos/NDI Recordings. */
  recordFolder?: string;
  /** Control of Studio Monitors from a web browser. */
  webControl?: { on: boolean; port: number; showUrl: boolean };
}

export interface Source {
  /** The full NDI name: "COMPUTER (name)". */
  name: string;
  address: string;
}

export interface NdiInfo {
  ok: boolean;
  version: string;
  error: string;
}

export interface LogLine {
  t: number;
  level: 'info' | 'warn' | 'error';
  from: string;
  text: string;
}

/** A tool window that is open, for the launcher. */
export interface OpenTool {
  tool: ToolId;
  key: string;
  /** What it's doing, e.g. "Sending SCREEN 1". */
  status: string;
}

export interface VlcState {
  /** Where VLC is, or '' when it isn't installed. */
  vlc: string;
  version: string;
  /** VLC from the Snap store: it can't load outside plugins. */
  snap: boolean;
  /** The plugin is in VLC's plugin folder. */
  installed: boolean;
  /** The plugin the app carries, to install from. */
  bundled: string;
  /** VLC sends to NDI by default (its preferences say so). */
  isDefault: boolean;
  name: string;
}

export interface WebcamSystem {
  /** v4l2loopback is installed (the module exists). */
  moduleInstalled: boolean;
  /** It's loaded and has a device. */
  devices: { path: string; name: string }[];
  secureBoot: boolean;
  /** pactl is there, for the virtual microphone. */
  pactl: boolean;
  /** The virtual microphones that exist now, by camera number. */
  mics: number[];
}

export interface ScreenSource {
  id: string;
  name: string;
  thumbnail: string;
}
