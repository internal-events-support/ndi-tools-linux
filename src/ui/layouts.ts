// Multiviewer layouts: where each tile goes, as parts of a 16:9 picture (0..1 across and down). Every tile is 16:9.

export interface Cell { x: number; y: number; w: number; h: number }

export const LAYOUTS: { id: string; label: string; tiles: number }[] = [
  { id: '2', label: '2 side by side', tiles: 2 },
  { id: '2x2', label: '2 × 2', tiles: 4 },
  { id: '1+5', label: '1 large + 5', tiles: 6 },
  { id: '3x3', label: '3 × 3', tiles: 9 },
  { id: '1+7', label: '1 large + 7', tiles: 8 },
  { id: '2+8', label: '2 large + 8', tiles: 10 },
  { id: '4x4', label: '4 × 4', tiles: 16 },
];

/** n×n equal tiles. */
function grid(n: number): Cell[] {
  const out: Cell[] = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) out.push({ x: c / n, y: r / n, w: 1 / n, h: 1 / n });
  return out;
}

/** One large tile of k×k cells at the top left of an n×n grid, then the cells left over, row by row. */
function bigAndRest(n: number, k: number): Cell[] {
  const out: Cell[] = [{ x: 0, y: 0, w: k / n, h: k / n }];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (r >= k || c >= k) out.push({ x: c / n, y: r / n, w: 1 / n, h: 1 / n });
  return out;
}

export function cells(id: string): Cell[] {
  switch (id) {
    case '2': return [{ x: 0, y: 0.25, w: 0.5, h: 0.5 }, { x: 0.5, y: 0.25, w: 0.5, h: 0.5 }];
    case '2x2': return grid(2);
    case '1+5': return bigAndRest(3, 2);
    case '3x3': return grid(3);
    case '1+7': return bigAndRest(4, 3);
    case '2+8': {
      // Two large side by side on top, eight small in two rows of four.
      const out: Cell[] = [{ x: 0, y: 0, w: 0.5, h: 0.5 }, { x: 0.5, y: 0, w: 0.5, h: 0.5 }];
      for (let r = 0; r < 2; r++) for (let c = 0; c < 4; c++) out.push({ x: c / 4, y: 0.5 + r / 4, w: 0.25, h: 0.25 });
      return out;
    }
    case '4x4': return grid(4);
    default: return grid(2);
  }
}

/** The largest 16:9 area inside w×h, centred. */
export function stage(w: number, h: number): Cell {
  const s = Math.min(w / 16, h / 9);
  const sw = 16 * s, sh = 9 * s;
  return { x: (w - sw) / 2, y: (h - sh) / 2, w: sw, h: sh };
}
