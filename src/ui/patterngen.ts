// Test patterns and test tones: drawing a pattern on a 2D canvas, the overlays drawn over it each frame, and the
// sound. Kept apart from the window so they can be tested.

// The patterns of NDI Test Patterns on Windows, by the same names, and a few of our own. "601" and "709" patterns
// carry the Y'CbCr values of that standard (see rgbaToUyvy); they're drawn in their true colours either way.

export type PatternId = string;
export interface PatternDef { id: PatternId; label: string; group: string }

const HUES: [string, [number, number, number]][] = [['Blue', [0, 0, 1]], ['Cyan', [0, 1, 1]], ['Green', [0, 1, 0]], ['Magenta', [1, 0, 1]], ['Red', [1, 0, 0]], ['Yellow', [1, 1, 0]]];
const IRE_LEVELS = Array.from({ length: 20 }, (_, i) => (i + 1) * 5);

export const PATTERN_GROUPS = ['Bars', 'Colour fields', 'Colour windows', 'Greys', 'Resolution', 'Other'];
export const PATTERNS: PatternDef[] = [
  { id: 'bars601', label: 'Bars 601', group: 'Bars' },
  { id: 'bars709', label: 'Bars 709', group: 'Bars' },
  { id: 'bars709f', label: 'Bars 709f', group: 'Bars' },
  { id: 'ebu', label: 'EBU bars (100/0/75/0)', group: 'Bars' },
  { id: 'bars100', label: '100% bars', group: 'Bars' },
  ...HUES.flatMap(([n]) => (['601', '709'] as const).map((std) => ({ id: `field-${n.toLowerCase()}-${std}`, label: `${n} Field ${std}`, group: 'Colour fields' }))),
  ...HUES.flatMap(([n]) => (['601', '709'] as const).map((std) => ({ id: `window-${n.toLowerCase()}-${std}`, label: `${n} Window ${std}`, group: 'Colour windows' }))),
  { id: 'ire-bars', label: 'IRE Bars', group: 'Greys' },
  { id: 'ire-split', label: 'IRE Split Bars', group: 'Greys' },
  ...IRE_LEVELS.map((v) => ({ id: `ire-${v}`, label: `IRE Field ${v}`, group: 'Greys' })),
  { id: 'ire-low1-h', label: 'IRE Low 1 Horz', group: 'Greys' },
  { id: 'ire-low1-v', label: 'IRE Low 1 Vert', group: 'Greys' },
  { id: 'ire-low2-h', label: 'IRE Low 2 Horz', group: 'Greys' },
  { id: 'ire-low2-v', label: 'IRE Low 2 Vert', group: 'Greys' },
  { id: 'ramp', label: 'Ramp', group: 'Greys' },
  { id: 'burst', label: 'Burst', group: 'Resolution' },
  { id: 'luma-multiburst', label: 'Luma Multiburst', group: 'Resolution' },
  { id: 'chroma-multiburst', label: 'Chroma Multiburst', group: 'Resolution' },
  { id: 'luma-zone', label: 'Luma Zone Plate', group: 'Resolution' },
  { id: 'chroma-zone', label: 'Chroma Zone Plate', group: 'Resolution' },
  { id: 'horzpix1', label: 'horzpix1', group: 'Resolution' },
  { id: 'horzpix2', label: 'horzpix2', group: 'Resolution' },
  { id: 'vertpix1', label: 'Vert Pix 1', group: 'Resolution' },
  { id: 'vertpix2', label: 'Vert Pix 2', group: 'Resolution' },
  { id: 'vert-rez', label: 'Vert Rez', group: 'Resolution' },
  { id: 'needle', label: 'Needle Pulse', group: 'Resolution' },
  { id: 'needle-f', label: 'Needle Pulse F', group: 'Resolution' },
  { id: 'phase0', label: 'Phase 0', group: 'Resolution' },
  { id: 'yc', label: 'YC', group: 'Resolution' },
  { id: 'color-ramp', label: 'Color Ramp', group: 'Other' },
  { id: 'crosshatch', label: 'Crosshatch', group: 'Other' },
  { id: 'checker', label: 'Checkerboard', group: 'Other' },
  { id: 'slate', label: 'Name slate', group: 'Other' },
  { id: 'slate-white', label: 'Name slate (white)', group: 'Other' },
  { id: 'solid', label: 'Solid colour', group: 'Other' },
  { id: 'image', label: 'Your own picture', group: 'Other' },
];

/** Earlier ids, as saved by older versions. */
export const OLD_PATTERNS: Record<string, PatternId> = { smpte: 'bars709', grid: 'crosshatch', zone: 'luma-zone' };

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type RGB = [number, number, number];
type Std = '601' | '709';

const rgb = (c: RGB) => `rgb(${c[0]},${c[1]},${c[2]})`;
const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
/** A colour (0–1) as RGB (0–255). */
const col = (c: [number, number, number]): RGB => [clamp(c[0] * 255), clamp(c[1] * 255), clamp(c[2] * 255)];
const K: Record<Std, [number, number]> = { '601': [0.299, 0.114], '709': [0.2126, 0.0722] };

/** The standard a pattern's colours are coded in: "601" ones go out as BT.601 Y'CbCr, the rest as BT.709. */
export function patternStd(id: PatternId): Std {
  return /601$/.test(OLD_PATTERNS[id] ?? id) ? '601' : '709';
}

/**
 * RGBA (full range) to UYVY (limited range) by the given standard's matrix. NDI turns RGB into BT.709 Y'CbCr itself at
 * HD sizes, so this is only needed for the 601 patterns, whose codes must be BT.601's.
 */
export function rgbaToUyvy(src: Uint8ClampedArray | Uint8Array, w: number, h: number, std: Std, out = new Uint8Array(w * h * 2)): Uint8Array {
  const [kr, kb] = K[std], kg = 1 - kr - kb;
  const ys = 219 / 255, cbs = 224 / 255 / (2 * (1 - kb)), crs = 224 / 255 / (2 * (1 - kr));
  for (let y = 0; y < h; y++) {
    let i = y * w * 4, o = y * w * 2;
    for (let x = 0; x < w; x += 2, i += 8, o += 4) {
      const r0 = src[i], g0 = src[i + 1], b0 = src[i + 2];
      const r1 = src[i + 4], g1 = src[i + 5], b1 = src[i + 6];
      const y0 = kr * r0 + kg * g0 + kb * b0, y1 = kr * r1 + kg * g1 + kb * b1;
      const r = (r0 + r1) / 2, b = (b0 + b1) / 2, yy = (y0 + y1) / 2;
      out[o] = Math.round(128 + (b - yy) * cbs);
      out[o + 1] = Math.round(16 + y0 * ys);
      out[o + 2] = Math.round(128 + (r - yy) * crs);
      out[o + 3] = Math.round(16 + y1 * ys);
    }
  }
  return out;
}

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
function fillRows(ctx: Ctx, rows: RGB[], w: number, h: number): void {
  columns(h, rows.length).forEach(([y, rh], i) => { ctx.fillStyle = rgb(rows[i]); ctx.fillRect(0, y, w, rh); });
}
const grey = (v: number): RGB => [clamp(v), clamp(v), clamp(v)];
/** IRE 0–100 as full-range RGB: 0 is black, 100 is white. */
const ire = (v: number): RGB => grey((v / 100) * 255);

/** Fills every pixel from fn(x, y) → [r, g, b] (0–255). */
function pixels(ctx: Ctx, w: number, h: number, fn: (x: number, y: number) => RGB): void {
  const img = ctx.createImageData(w, h);
  const d = img.data;
  for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o += 4) {
    const c = fn(x, y);
    d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

/** R'G'B' (0–255) from BT.709 Y' (0–1) and Cb, Cr (−0.5–0.5). */
const ycc = (y: number, cb: number, cr: number): RGB => {
  const r = y + 1.5748 * cr, b = y + 1.8556 * cb, g = (y - 0.2126 * r - 0.0722 * b) / 0.7152;
  return [clamp(r * 255), clamp(g * 255), clamp(b * 255)];
};

/** SMPTE-style bars: 75% bars, the reverse blue strip, then −I, white, +Q, black and PLUGE. */
function smpteBars(ctx: Ctx, w: number, h: number, boxes: boolean): void {
  const c75 = ([r, g, b]: [number, number, number]) => col([r * 0.75, g * 0.75, b * 0.75]);
  const seven: [number, number, number][] = [[1, 1, 1], [1, 1, 0], [0, 1, 1], [0, 1, 0], [1, 0, 1], [1, 0, 0], [0, 0, 1]];
  const top = Math.round(h * 0.67), mid = Math.round(h * 0.075);
  fillBars(ctx, seven.map(c75), 0, w, top);
  const k: RGB = grey(19);
  fillBars(ctx, [c75([0, 0, 1]), k, c75([1, 0, 1]), k, c75([0, 1, 1]), k, c75([1, 1, 1])], top, w, mid);
  const y = top + mid, bh = h - y;
  const c = columns(w, 7);
  const quarter = c[0][1] * 5 / 4;
  const parts: [number, RGB][] = [[quarter, [0, 33, 76]], [quarter, [255, 255, 255]], [quarter, [50, 0, 106]], [quarter, k]];
  let x = 0;
  for (const [pw, col] of parts) { ctx.fillStyle = rgb(col); ctx.fillRect(Math.round(x), y, Math.round(x + pw) - Math.round(x), bh); x += pw; }
  // PLUGE under the red bar: blacker than black (as near as RGB gets), black, a little brighter than black.
  const [px, pw] = c[5];
  const third = pw / 3;
  for (const [i, v] of [[0, 9], [1, 19], [2, 29]] as const) { ctx.fillStyle = rgb(grey(v)); ctx.fillRect(Math.round(px + i * third), y, Math.ceil(third), bh); }
  ctx.fillStyle = rgb(k);
  ctx.fillRect(Math.round(x), y, px - Math.round(x), bh);
  ctx.fillRect(c[6][0], y, c[6][1], bh);
  if (boxes) {
    // 709f: boxes in alternate bars, in the colour of the strip below them, to see chroma line up with luma.
    const box: [number, RGB][] = [[0, c75([0, 0, 1])], [2, c75([1, 0, 1])], [4, c75([0, 1, 1])], [6, c75([1, 1, 1])]];
    for (const [i, col] of box) {
      const [bx, bw] = c[i];
      ctx.fillStyle = rgb(col);
      ctx.fillRect(Math.round(bx + bw * 0.2), Math.round(h * 0.2), Math.round(bw * 0.6), Math.round(h * 0.2));
    }
  }
}

/** Packets of vertical sine waves, each `period` pixels, between x0 and x1. */
function packets(w: number, h: number, periods: number[], y0: number, y1: number, value: (phase: number) => RGB, bg: RGB): (x: number, y: number) => RGB {
  const left = Math.round(w * 0.16), span = (w - left) / periods.length, gap = span * 0.08;
  return (x, y) => {
    if (y < y0 || y >= y1 || x < left) return bg;
    const i = Math.min(periods.length - 1, Math.floor((x - left) / span));
    const px = x - left - i * span;
    if (px < gap || px > span - gap) return bg;
    return value(Math.sin((2 * Math.PI * px) / periods[i]));
  };
}

export interface PatternOptions {
  color?: string;
  /** For the slates. */
  name?: string;
  /** For "Your own picture". */
  image?: CanvasImageSource & { width: number; height: number } | null;
}

/** Draws a pattern over the whole w×h canvas. */
export function drawPattern(ctx: Ctx, id: PatternId, w: number, h: number, o: PatternOptions | string = {}): void {
  const opts: PatternOptions = typeof o === 'string' ? { color: o } : o;
  const u = h / 1080;
  const sc = (px: number) => Math.max(1, Math.round(px * u));
  id = OLD_PATTERNS[id] ?? id;
  ctx.save();
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  let m: RegExpExecArray | null;
  if ((m = /^(field|window)-(\w+)-(601|709)$/.exec(id))) {
    const hue = HUES.find(([n]) => n.toLowerCase() === m![2])?.[1] ?? [1, 1, 1];
    ctx.fillStyle = rgb(col([hue[0] * 0.75, hue[1] * 0.75, hue[2] * 0.75]));
    if (m[1] === 'field') ctx.fillRect(0, 0, w, h);
    else ctx.fillRect(Math.round(w / 4), Math.round(h / 4), Math.round(w / 2), Math.round(h / 2));
  } else if ((m = /^ire-(\d+)$/.exec(id))) {
    ctx.fillStyle = rgb(ire(Number(m[1])));
    ctx.fillRect(0, 0, w, h);
  } else switch (id) {
    case 'bars601':
    case 'bars709': smpteBars(ctx, w, h, false); break;
    case 'bars709f': smpteBars(ctx, w, h, true); break;
    case 'ebu': fillBars(ctx, [...bars(191, 255), [0, 0, 0]], 0, w, h); break;
    case 'bars100': fillBars(ctx, [...bars(255), [0, 0, 0]], 0, w, h); break;
    case 'ire-bars': fillBars(ctx, Array.from({ length: 11 }, (_, i) => ire(i * 10)), 0, w, h); break;
    case 'ire-split': {
      const steps = Array.from({ length: 11 }, (_, i) => ire(i * 10));
      fillBars(ctx, steps, 0, w, Math.round(h / 2));
      fillBars(ctx, [...steps].reverse(), Math.round(h / 2), w, h - Math.round(h / 2));
      break;
    }
    // Near black, in steps of 1 IRE (Low 1) or 2 (Low 2), across or down the picture.
    case 'ire-low1-h': fillRows(ctx, Array.from({ length: 11 }, (_, i) => ire(i)), w, h); break;
    case 'ire-low1-v': fillBars(ctx, Array.from({ length: 11 }, (_, i) => ire(i)), 0, w, h); break;
    case 'ire-low2-h': fillRows(ctx, Array.from({ length: 11 }, (_, i) => ire(i * 2)), w, h); break;
    case 'ire-low2-v': fillBars(ctx, Array.from({ length: 11 }, (_, i) => ire(i * 2)), 0, w, h); break;
    case 'ramp': {
      // Black to white above, white to black below, and eleven steps between.
      const band = Math.round(h * 0.1), half = Math.round((h - band) / 2);
      const g1 = ctx.createLinearGradient(0, 0, w, 0); g1.addColorStop(0, '#000'); g1.addColorStop(1, '#fff');
      ctx.fillStyle = g1; ctx.fillRect(0, 0, w, half);
      fillBars(ctx, Array.from({ length: 11 }, (_, i) => ire(i * 10)), half, w, band);
      const g2 = ctx.createLinearGradient(0, 0, w, 0); g2.addColorStop(0, '#fff'); g2.addColorStop(1, '#000');
      ctx.fillStyle = g2; ctx.fillRect(0, half + band, w, h - half - band);
      break;
    }
    case 'color-ramp': {
      // Red, green and blue from black to full, with white lines between.
      const line = sc(12);
      const bands: string[] = ['#f00', '#0f0', '#00f'];
      const bh = (h - line * 2) / 3;
      bands.forEach((c, i) => {
        const g = ctx.createLinearGradient(0, 0, w, 0); g.addColorStop(0, '#000'); g.addColorStop(1, c);
        ctx.fillStyle = g;
        ctx.fillRect(0, Math.round(i * (bh + line)), w, Math.round(bh));
        if (i < 2) { ctx.fillStyle = '#fff'; ctx.fillRect(0, Math.round(i * (bh + line) + bh), w, line); }
      });
      break;
    }
    case 'burst': {
      // A sweep: vertical lines from wide on the left to one pixel apart on the right.
      pixels(ctx, w, h, (x) => {
        const t = x / w;
        const phase = 2 * Math.PI * (w * t * t * 0.25 + 4 * t);
        return grey(128 + 100 * Math.sin(phase));
      });
      break;
    }
    case 'luma-multiburst': {
      const p = packets(w, h, [32, 16, 8, 6, 4, 3].map((v) => v * Math.max(1, u)), Math.round(h * 0.15), Math.round(h * 0.85), (v) => grey(128 + 110 * v), grey(128));
      const ref = Math.round(w * 0.16);
      pixels(ctx, w, h, (x, y) => (x < ref && y >= h * 0.15 && y < h * 0.85 ? (x < ref / 2 ? grey(235) : grey(16)) : p(x, y)));
      break;
    }
    case 'chroma-multiburst': {
      const p = packets(w, h, [32, 16, 8, 6, 4, 3].map((v) => v * Math.max(1, u)), Math.round(h * 0.15), Math.round(h * 0.85), (v) => ycc(0.4, 0.2 * v, -0.2 * v), ycc(0.4, 0, 0));
      const ref = Math.round(w * 0.16);
      pixels(ctx, w, h, (x, y) => (x < ref ? (x < ref / 2 ? ycc(0.3, -0.1, 0.45) : ycc(0.3, 0.45, -0.1)) : p(x, y)));
      break;
    }
    case 'luma-zone':
    case 'chroma-zone': {
      // Circles getting closer towards the edges: shows scaling and compression trouble.
      const k = Math.PI / (2 * Math.max(w, h));
      const chroma = id === 'chroma-zone';
      pixels(ctx, w, h, (x, y) => {
        const dx = x - w / 2, dy = y - h / 2;
        const a = k * (dx * dx + dy * dy);
        return chroma ? ycc(0.3, 0.25 * Math.cos(a), 0.25 * Math.sin(a)) : grey(127.5 + 110 * Math.cos(a));
      });
      break;
    }
    case 'horzpix1': pixels(ctx, w, h, (_x, y) => grey(y % 2 ? 255 : 0)); break;
    case 'horzpix2': pixels(ctx, w, h, (_x, y) => grey(Math.floor(y / 2) % 2 ? 255 : 0)); break;
    case 'vertpix1': pixels(ctx, w, h, (x) => grey(x % 2 ? 255 : 0)); break;
    case 'vertpix2': pixels(ctx, w, h, (x) => grey(Math.floor(x / 2) % 2 ? 255 : 0)); break;
    case 'vert-rez': {
      // Horizontal lines, closer together further down: vertical resolution.
      pixels(ctx, w, h, (_x, y) => {
        const t = y / h;
        return grey(128 + 110 * Math.sin(2 * Math.PI * (h * t * t * 0.25 + 4 * t)));
      });
      break;
    }
    case 'needle':
    case 'needle-f': {
      // Black and white quarters with one-pixel needles beside each edge: ringing and overshoot show.
      const flip = id === 'needle-f';
      const hw = Math.round(w / 2), hh = Math.round(h / 2);
      const needles = [0.06, 0.12, 0.2, 0.3].map((f) => Math.round(f * hw));
      pixels(ctx, w, h, (x, y) => {
        const white = ((x >= hw) !== (y >= hh)) !== flip;
        const qx = x % hw;
        const needle = needles.some((n) => qx === n || qx === hw - 1 - n);
        return grey(white !== needle ? 255 : 0);
      });
      break;
    }
    case 'phase0': {
      // Grey with groups of single-pixel lines at the left, a pixel further apart each group: sampling phase.
      const groups = 12, gw = Math.round(w * 0.3) / groups;
      pixels(ctx, w, h, (x) => {
        if (x >= groups * gw) return grey(128);
        const g = Math.floor(x / gw), px = Math.floor(x - g * gw);
        return grey(px % (g + 2) === 0 ? 235 : 128);
      });
      break;
    }
    case 'yc': {
      // Grey and white columns with coloured dashes: a colour that sits apart from its column shows Y/C delay.
      const cols = columns(w, 15);
      const dashes: RGB[] = [[0, 0, 255], [255, 0, 0], [255, 0, 255], [0, 255, 0], [0, 255, 255], [255, 255, 0], [255, 255, 255]];
      for (let i = 0; i < 7; i++) {
        const [x, cw] = cols[i * 2 + 1];
        ctx.fillStyle = rgb(grey(i < 3 ? 90 + i * 30 : 140 + i * 15));
        ctx.fillRect(x, 0, cw, h);
        ctx.fillStyle = rgb(dashes[i]);
        const dh = sc(10), step = sc(70);
        for (let y = step; y < h - dh; y += step) ctx.fillRect(x + Math.round(cw * 0.25), y, Math.round(cw * 0.5), dh);
      }
      break;
    }
    case 'crosshatch': {
      ctx.strokeStyle = 'rgb(160,160,160)';
      ctx.lineWidth = sc(2);
      const n = 16, mm = 9, cw = w / n, ch = h / mm;
      ctx.beginPath();
      for (let i = 0; i <= n; i++) { const x = Math.min(w - 0.5, Math.round(i * cw) + 0.5); ctx.moveTo(x, 0); ctx.lineTo(x, h); }
      for (let j = 0; j <= mm; j++) { const y = Math.min(h - 0.5, Math.round(j * ch) + 0.5); ctx.moveTo(0, y); ctx.lineTo(w, y); }
      ctx.stroke();
      // Circles show if the picture is stretched: one in the middle, one at each corner.
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, h * 0.42, 0, Math.PI * 2);
      for (const [cx, cy] of [[0, 0], [w, 0], [0, h], [w, h]]) { ctx.moveTo(cx + h * 0.2, cy); ctx.arc(cx, cy, h * 0.2, 0, Math.PI * 2); }
      ctx.stroke();
      break;
    }
    case 'checker': {
      const n = 16, mm = 9;
      for (let j = 0; j < mm; j++) for (let i = 0; i < n; i++) {
        if ((i + j) % 2) continue;
        const x0 = Math.round((i * w) / n), y0 = Math.round((j * h) / mm);
        ctx.fillStyle = '#fff';
        ctx.fillRect(x0, y0, Math.round(((i + 1) * w) / n) - x0, Math.round(((j + 1) * h) / mm) - y0);
      }
      break;
    }
    case 'slate':
    case 'slate-white': {
      const light = id === 'slate-white';
      ctx.fillStyle = light ? '#f2f2f2' : '#11131a';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = light ? 'rgba(200,40,60,0.55)' : 'rgba(120,110,255,0.6)';
      ctx.lineWidth = sc(3);
      for (let i = 1; i <= 8; i++) { ctx.beginPath(); ctx.arc(w * 0.95, h * 0.5, h * 0.08 * i, 0, Math.PI * 2); ctx.stroke(); }
      ctx.fillStyle = light ? '#111' : '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `700 ${sc(140)}px system-ui, sans-serif`;
      const name = opts.name || 'Test Pattern';
      let size = 140;
      while (size > 40 && ctx.measureText(name).width > w * 0.8) { size -= 10; ctx.font = `700 ${sc(size)}px system-ui, sans-serif`; }
      ctx.fillText(name, w / 2, h / 2);
      break;
    }
    case 'image': {
      const img = opts.image;
      if (img && img.width && img.height) {
        // Fitted inside, keeping its shape, on black.
        const r = Math.min(w / img.width, h / img.height);
        const dw = img.width * r, dh = img.height * r;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
      } else {
        ctx.fillStyle = '#444';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `600 ${sc(48)}px system-ui, sans-serif`;
        ctx.fillText('Choose a picture', w / 2, h / 2);
      }
      break;
    }
    case 'solid': ctx.fillStyle = opts.color ?? '#808080'; ctx.fillRect(0, 0, w, h); break;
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

/** Tone levels as NDI Test Patterns lists them, in dBVU (NDI's 0 dBVU is −20 dBFS), with EBU's −18 dBFS. Stored as dBFS. */
export const LEVELS: { dbfs: number; label: string }[] = [
  { dbfs: -16, label: '+4 dBVU (−16 dBFS)' },
  { dbfs: -20, label: '0 dBVU (−20 dBFS)' },
  { dbfs: -18, label: '−18 dBFS (EBU)' },
  { dbfs: -12, label: '−12 dBFS' },
  { dbfs: -24, label: '−4 dBVU (−24 dBFS)' },
  { dbfs: -30, label: '−10 dBVU (−30 dBFS)' },
  { dbfs: -40, label: '−20 dBVU (−40 dBFS)' },
];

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
