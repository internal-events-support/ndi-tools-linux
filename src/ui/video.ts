// Draws NDI frames with WebGL2, as many as there are tiles. Frames come as NDI gives them — UYVY (4:2:2, half the
// bytes) or BGRA/BGRX — and are turned into colour in the shader (BT.709, studio range), scaled bilinearly. Each
// picture can be flipped, deinterlaced (line blend), shown 1:1, and its alpha shown or used (over a checkerboard, or
// over what's under it, for overlays).

export type FrameFormat = 'UYVY' | 'BGRA' | 'BGRX';
export interface Rect { x: number; y: number; w: number; h: number }

const VS = `#version 300 es
in vec2 p;
uniform vec4 rect; // x, y, w, h in clip space
out vec2 uv;
void main() {
  uv = vec2(p.x, 1.0 - p.y);
  gl_Position = vec4(rect.x + p.x * rect.z, rect.y + p.y * rect.w, 0.0, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D tex;
uniform int uyvy;
uniform ivec2 size;
uniform vec2 flip;      // 1 or -1 across and down
uniform int alphaMode;  // 0 ignore alpha, 1 alpha as grey, 2 over a checkerboard, 3 blend over what's under it
uniform int deint;      // 1: blend each line with the next (interlaced pictures)
in vec2 uv;
out vec4 color;
vec3 yuv(float y, float u, float v) {
  y = (y - 0.0627) * 1.1644; u -= 0.502; v -= 0.502;
  return vec3(y + 1.7927 * v, y - 0.2132 * u - 0.5329 * v, y + 2.1124 * u);
}
vec4 px(ivec2 q) {
  q = clamp(q, ivec2(0), size - 1);
  if (uyvy == 1) {
    vec4 t = texelFetch(tex, ivec2(q.x >> 1, q.y), 0); // U Y0 V Y1
    return vec4(yuv((q.x & 1) == 0 ? t.g : t.a, t.r, t.b), 1.0);
  }
  return texelFetch(tex, q, 0).bgra;
}
vec4 at(ivec2 q) {
  if (deint == 1) return mix(px(q), px(q + ivec2(0, (q.y & 1) == 0 ? 1 : -1)), 0.5);
  return px(q);
}
void main() {
  vec2 u = vec2(flip.x < 0.0 ? 1.0 - uv.x : uv.x, flip.y < 0.0 ? 1.0 - uv.y : uv.y);
  vec2 p = u * vec2(size) - 0.5;
  ivec2 i = ivec2(floor(p));
  vec2 f = p - floor(p);
  vec4 c = mix(mix(at(i), at(i + ivec2(1, 0)), f.x), mix(at(i + ivec2(0, 1)), at(i + ivec2(1, 1)), f.x), f.y);
  c = clamp(c, 0.0, 1.0);
  if (alphaMode == 1) { color = vec4(vec3(c.a), 1.0); return; }
  if (alphaMode == 2) {
    ivec2 sq = ivec2(gl_FragCoord.xy) / 16;
    vec3 board = ((sq.x + sq.y) & 1) == 0 ? vec3(0.8) : vec3(0.55);
    color = vec4(mix(board, c.rgb, c.a), 1.0);
    return;
  }
  if (alphaMode == 3) { color = c; return; }
  color = vec4(c.rgb, 1.0);
}`;

/** How a picture is drawn. */
export interface DrawOptions {
  flipH?: boolean;
  flipV?: boolean;
  /** 'grey': the alpha channel as a picture; 'checker': over a checkerboard; 'over': blended over what's drawn already. */
  alpha?: 'none' | 'grey' | 'checker' | 'over';
  deinterlace?: boolean;
  /** Pixel for pixel, centred, instead of scaled to fit. */
  oneToOne?: boolean;
  /** The picture is a single field: shown at twice its height. */
  field?: boolean;
}

interface Slot { tex: WebGLTexture; w: number; h: number; uyvy: boolean; has: boolean }

export class VideoGL {
  private gl: WebGL2RenderingContext;
  private prog: WebGLProgram;
  private slots = new Map<string, Slot>();
  private uRect: WebGLUniformLocation;
  private uUyvy: WebGLUniformLocation;
  private uSize: WebGLUniformLocation;
  private uFlip: WebGLUniformLocation;
  private uAlpha: WebGLUniformLocation;
  private uDeint: WebGLUniformLocation;

  /** `transparent`: what isn't a picture shows what's under the canvas (pictures drawn over a page). */
  constructor(private canvas: HTMLCanvasElement, private transparent = false) {
    const gl = canvas.getContext('webgl2', { alpha: transparent, antialias: false, preserveDrawingBuffer: false, desynchronized: true, premultipliedAlpha: false });
    if (!gl) throw new Error('This computer can’t draw video here (no WebGL2)');
    this.gl = gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
    gl.useProgram(prog);
    this.prog = prog;
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    this.uRect = gl.getUniformLocation(prog, 'rect')!;
    this.uUyvy = gl.getUniformLocation(prog, 'uyvy')!;
    this.uSize = gl.getUniformLocation(prog, 'size')!;
    this.uFlip = gl.getUniformLocation(prog, 'flip')!;
    this.uAlpha = gl.getUniformLocation(prog, 'alphaMode')!;
    this.uDeint = gl.getUniformLocation(prog, 'deint')!;
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform1i(gl.getUniformLocation(prog, 'tex'), 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  }

  /** A frame for a slot (a tile, or the one picture). `data` is the frame's rows, packed. */
  upload(slot: string, data: ArrayBufferView, width: number, height: number, format: FrameFormat): void {
    const gl = this.gl;
    let s = this.slots.get(slot);
    if (!s) {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      s = { tex, w: 0, h: 0, uyvy: false, has: false };
      this.slots.set(slot, s);
    }
    const uyvy = format === 'UYVY';
    const tw = uyvy ? width >> 1 : width;
    const bytes = new Uint8Array(data.buffer, data.byteOffset, tw * height * 4);
    gl.bindTexture(gl.TEXTURE_2D, s.tex);
    if (s.w !== width || s.h !== height || s.uyvy !== uyvy) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, tw, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, tw, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    }
    Object.assign(s, { w: width, h: height, uyvy, has: true });
  }

  /** The slot's picture is gone (source changed or lost). */
  clear(slot: string): void {
    const s = this.slots.get(slot);
    if (!s) return;
    this.gl.deleteTexture(s.tex);
    this.slots.delete(slot);
  }

  size(slot: string): { w: number; h: number } | null {
    const s = this.slots.get(slot);
    return s?.has ? { w: s.w, h: s.h } : null;
  }

  /** The canvas's pixels as RGBA, bottom row first (call straight after draw()). */
  read(out?: Uint8Array): { data: Uint8Array; w: number; h: number } {
    const gl = this.gl, w = this.canvas.width, h = this.canvas.height;
    const data = out && out.length === w * h * 4 ? out : new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
    return { data, w, h };
  }

  /** Where a w×h picture goes inside `r`, keeping its shape. */
  static fit(r: Rect, w: number, h: number): Rect {
    if (!w || !h) return r;
    const s = Math.min(r.w / w, r.h / h);
    const fw = w * s, fh = h * s;
    return { x: r.x + (r.w - fw) / 2, y: r.y + (r.h - fh) / 2, w: fw, h: fh };
  }

  /** Draws each slot into its rectangle (in canvas pixels, from the top left), fitted, on black. */
  draw(items: { slot: string; rect: Rect; opts?: DrawOptions }[]): void {
    const gl = this.gl;
    const dpr = devicePixelRatio || 1;
    const W = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const H = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; }
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, this.transparent ? 0 : 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog);
    for (const it of items) {
      const s = this.slots.get(it.slot);
      if (!s?.has) continue;
      const o = it.opts ?? {};
      const box = { x: it.rect.x * dpr, y: it.rect.y * dpr, w: it.rect.w * dpr, h: it.rect.h * dpr };
      const sh = o.field ? s.h * 2 : s.h;
      const r = o.oneToOne ? { x: box.x + (box.w - s.w) / 2, y: box.y + (box.h - sh) / 2, w: s.w, h: sh } : VideoGL.fit(box, s.w, sh);
      // Pixels from the top left, to clip space.
      gl.uniform4f(this.uRect, (r.x / W) * 2 - 1, 1 - ((r.y + r.h) / H) * 2, (r.w / W) * 2, (r.h / H) * 2);
      gl.uniform1i(this.uUyvy, s.uyvy ? 1 : 0);
      gl.uniform2i(this.uSize, s.w, s.h);
      gl.uniform2f(this.uFlip, o.flipH ? -1 : 1, o.flipV ? -1 : 1);
      const alpha = { none: 0, grey: 1, checker: 2, over: 3 }[o.alpha ?? 'none'];
      gl.uniform1i(this.uAlpha, alpha);
      gl.uniform1i(this.uDeint, o.deinterlace ? 1 : 0);
      if (alpha === 3) gl.enable(gl.BLEND); else gl.disable(gl.BLEND);
      // 1:1 pictures bigger than the box are cut to it.
      if (o.oneToOne) { gl.enable(gl.SCISSOR_TEST); gl.scissor(Math.round(box.x), Math.round(H - box.y - box.h), Math.round(box.w), Math.round(box.h)); }
      gl.bindTexture(gl.TEXTURE_2D, s.tex);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disable(gl.SCISSOR_TEST);
    }
  }
}
