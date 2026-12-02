// Test patterns and test tones: drawing a pattern on a 2D canvas, the overlays drawn over it each frame, and the
// sound. Kept apart from the window so they can be tested.

export type PatternId = 'smpte' | 'bars100' | 'ebu' | 'ramp' | 'grid' | 'checker' | 'zone' | 'solid';

export const PATTERNS: { id: PatternId; label: string }[] = [
  { id: 'smpte', label: 'SMPTE bars (75%)' },
  { id: 'ebu', label: 'EBU bars (100/0/75/0)' },
  { id: 'bars100', label: '100% bars' },
  { id: 'ramp', label: 'Grey ramp and steps' },
  { id: 'grid', label: 'Crosshatch' },
  { id: 'checker', label: 'Checkerboard' },
  { id: 'zone', label: 'Zone plate' },
  { id: 'solid', label: 'Solid colour' },
];

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type RGB = [number, number, number];

const rgb = (c: RGB) => `rgb(${c[0]},${c[1]},${c[2]})`;
/** The seven bars at a level (0..255): white, yellow, cyan, green, magenta, red, blue. */
export function bars(level: number, white = level): RGB[] {
  const l = level;
  return [[white, white, white], [l, l, 0], [0, l, l], [0, l, 0], [l, 0, l], [l, 0, 0], [0, 0, l]];
}

/** Columns of equal width that add up to exactly `w` (no gaps from rounding). */
export function columns(w: number, n: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = Math.round((i * w) / n), b = Math.round(((i + 1) * w) / n);
    out.push([a, b - a]);
  }
  return out;
}

function fillBars(ctx: Ctx, cols: RGB[], y: number, w: number, h: number): void {
  columns(w, cols.length).forEach(([x, cw], i) => { ctx.fillStyle = rgb(cols[i]); ctx.fillRect(x, y, cw, h); });
}

/** Draws a pattern over the whole w×h canvas. */
export function drawPattern(ctx: Ctx, id: PatternId, w: number, h: number, color = '#808080'): void {
  ctx.save();
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  switch (id) {
    case 'smpte': {
      // After SMPTE EG 1: 75% bars, a strip of the reverse blue bars, then -I, white, +Q, black and PLUGE.
      const top = Math.round(h * 0.67), mid = Math.round(h * 0.075);
      fillBars(ctx, bars(191), 0, w, top);
      fillBars(ctx, [[0, 0, 191], [19, 19, 19], [191, 0, 191], [19, 19, 19], [0, 191, 191], [19, 19, 19], [191, 191, 191]], top, w, mid);
      const y = top + mid, bh = h - y;
      const c = columns(w, 7);
      const quarter = c[0][1] * 5 / 4;
      const parts: [number, RGB][] = [[quarter, [0, 33, 76]], [quarter, [255, 255, 255]], [quarter, [50, 0, 106]], [c[0][1] * 5 / 4, [19, 19, 19]]];
      let x = 0;
      for (const [pw, col] of parts) { ctx.fillStyle = rgb(col); ctx.fillRect(Math.round(x), y, Math.round(x + pw) - Math.round(x), bh); x += pw; }
      // PLUGE under the red bar: blacker than black (as near as RGB gets), black, a little brighter than black.
      const [px, pw] = c[5];
      const third = pw / 3;
      for (const [i, v] of [[0, 9], [1, 19], [2, 29]] as const) { ctx.fillStyle = rgb([v, v, v]); ctx.fillRect(Math.round(px + i * third), y, Math.ceil(third), bh); }
      ctx.fillStyle = rgb([19, 19, 19]);
      ctx.fillRect(Math.round(x), y, px - Math.round(x), bh);
      ctx.fillRect(c[6][0], y, c[6][1], bh);
      break;
    }
    case 'ebu': fillBars(ctx, [...bars(191, 255), [0, 0, 0]], 0, w, h); break;
    case 'bars100': fillBars(ctx, [...bars(255), [0, 0, 0]], 0, w, h); break;
    case 'ramp': {
      const g = ctx.createLinearGradient(0, 0, w, 0);
      g.addColorStop(0, '#000');
      g.addColorStop(1, '#fff');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, Math.round(h / 2));
      // Eleven steps, 0% to 100%.
      const steps = Array.from({ length: 11 }, (_, i) => Math.round((i * 255) / 10));
      fillBars(ctx, steps.map((v) => [v, v, v] as RGB), Math.round(h / 2), w, h - Math.round(h / 2));
      break;
    }
    case 'grid': {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = Math.max(1, Math.round(h / 540));
      const n = 16, m = 9, cw = w / n, ch = h / m;
      ctx.beginPath();
      for (let i = 0; i <= n; i++) { const x = Math.min(w - 0.5, Math.round(i * cw) + 0.5); ctx.moveTo(x, 0); ctx.lineTo(x, h); }
      for (let j = 0; j <= m; j++) { const y = Math.min(h - 0.5, Math.round(j * ch) + 0.5); ctx.moveTo(0, y); ctx.lineTo(w, y); }
      ctx.stroke();
      // A circle shows if the picture is stretched; the diagonals find the centre.
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, h * 0.45, 0, Math.PI * 2);
      ctx.moveTo(0, 0); ctx.lineTo(w, h); ctx.moveTo(w, 0); ctx.lineTo(0, h);
      ctx.stroke();
      break;
    }
    case 'checker': {
      const n = 16, m = 9;
      for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) {
        if ((i + j) % 2) continue;
        const x0 = Math.round((i * w) / n), y0 = Math.round((j * h) / m);
        ctx.fillStyle = '#fff';
        ctx.fillRect(x0, y0, Math.round(((i + 1) * w) / n) - x0, Math.round(((j + 1) * h) / m) - y0);
      }
      break;
    }
    case 'zone': {
      // Circles getting closer towards the edges: shows scaling and compression trouble.
      const img = ctx.createImageData(w, h);
      const k = Math.PI / (2 * Math.max(w, h));
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const dx = x - w / 2, dy = y - h / 2;
        const v = Math.round(127.5 + 127.5 * Math.cos(k * (dx * dx + dy * dy)));
        const o = (y * w + x) * 4;
        img.data[o] = img.data[o + 1] = img.data[o + 2] = v;
        img.data[o + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      break;
    }
    case 'solid': ctx.fillStyle = color; ctx.fillRect(0, 0, w, h); break;
  }
  ctx.restore();
}

/** HH:MM:SS:FF for a frame number at fps (whole-frame counting; 29.97 and 59.94 count as 30 and 60). */
export function timecode(frame: number, fps: number): string {
  const f = Math.max(1, Math.round(fps));
  const ff = frame % f;
  const s = Math.floor(frame / f);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600) % 24)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}:${p(ff)}`;
}

export interface Overlays {
  name: string;
  showName: boolean;
  clock: boolean;
  counter: boolean;
  motion: boolean;
  /** A white box for the first frame of each second, with the sync beep. */
  flash: boolean;
}

/** Draws the overlays for frame number `frame`, which starts `t` seconds after midnight. */
export function drawOverlays(ctx: Ctx, w: number, h: number, frame: number, fps: number, o: Overlays, t = frame / fps): void {
  const u = h / 1080;
  const f = Math.max(1, Math.round(fps));
  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  const label = (text: string, y: number, size: number) => {
    ctx.font = `600 ${Math.round(size * u)}px "SF Mono", ui-monospace, monospace`;
    const tw = ctx.measureText(text).width;
    const pad = 18 * u, bh = size * 1.5 * u;
    ctx.fillStyle = 'rgba(0,0,0,0.78)';
    ctx.fillRect(w / 2 - tw / 2 - pad, y - bh / 2, tw + pad * 2, bh);
    ctx.fillStyle = '#fff';
    ctx.fillText(text, w / 2, y);
  };
  if (o.showName && o.name) label(o.name, h * 0.18, 64);
  const lines: string[] = [];
  if (o.clock) lines.push(timecode(frame, fps));
  if (o.counter) lines.push(`Frame ${String(frame % 100000).padStart(5, '0')}`);
  lines.forEach((t, i) => label(t, h * 0.5 + (i - (lines.length - 1) / 2) * 110 * u, 72));
  if (o.motion) {
    // A box crossing the picture every two seconds, one step a frame: any judder or dropped frame shows.
    const steps = f * 2;
    const bw = 60 * u;
    const x = ((frame % steps) / steps) * (w - bw);
    ctx.fillStyle = '#fff';
    ctx.fillRect(Math.round(x), Math.round(h * 0.82), Math.round(bw), Math.round(bw));
  }
  // The frame each whole second falls in (by the clock, like the beep, so it holds at 29.97 and 59.94 too).
  if (o.flash && t % 1 < 1 / fps) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(Math.round(w * 0.4), Math.round(h * 0.68), Math.round(w * 0.2), Math.round(h * 0.1));
  }
  ctx.restore();
}

export type ToneId = 'off' | 'tone' | 'ident' | 'sync';
export const TONES: { id: ToneId; label: string }[] = [
  { id: 'off', label: 'No sound' },
  { id: 'tone', label: '1 kHz tone' },
  { id: 'ident', label: '1 kHz, left channel broken every 3 s' },
  { id: 'sync', label: 'Beep once a second (with the flash)' },
];

/**
 * `n` samples of the test sound from sample `start` (counted from midnight, so it lines up with the frame count),
 * planar: all of channel 0, then channel 1, ... `level` is in dBFS.
 */
export function tone(id: ToneId, start: number, n: number, rate: number, channels: number, level: number): Float32Array {
  const out = new Float32Array(n * channels);
  if (id === 'off') return out;
  const amp = Math.pow(10, level / 20);
  for (let i = 0; i < n; i++) {
    const t = start + i;
    const v = amp * Math.sin((2 * Math.PI * 1000 * (t % rate)) / rate);
    const inSecond = t % rate;
    for (let c = 0; c < channels; c++) {
      let on = true;
      // EBU Tech 3304 style: the left channel stops for 250 ms every 3 s, so left and right can be told apart.
      if (id === 'ident' && c === 0) on = t % (rate * 3) >= rate * 0.25;
      // 100 ms of tone at the start of each second, with the picture's flash.
      if (id === 'sync') on = inSecond < rate * 0.1;
      out[c * n + i] = on ? v : 0;
    }
  }
  return out;
}

export const SIZES: { id: string; label: string; w: number; h: number }[] = [
  { id: '720', label: '1280 × 720', w: 1280, h: 720 },
  { id: '1080', label: '1920 × 1080', w: 1920, h: 1080 },
  { id: '2160', label: '3840 × 2160', w: 3840, h: 2160 },
];
export const RATES: { id: string; label: string; n: number; d: number }[] = [
  { id: '23.98', label: '23.98', n: 24000, d: 1001 },
  { id: '25', label: '25', n: 25, d: 1 },
  { id: '29.97', label: '29.97', n: 30000, d: 1001 },
  { id: '30', label: '30', n: 30, d: 1 },
  { id: '50', label: '50', n: 50, d: 1 },
  { id: '59.94', label: '59.94', n: 60000, d: 1001 },
  { id: '60', label: '60', n: 60, d: 1 },
];
