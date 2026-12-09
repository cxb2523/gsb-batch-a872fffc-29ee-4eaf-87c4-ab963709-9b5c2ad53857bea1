import { blendPixel, type PsdLayerNode, type PsdBBox, type PsdMaskMeta, type PsdRgba } from '@sakkan/shared';
import { fragmentShader, modeId, op, vertexShader } from './shaders';

export interface PsdPixels {
  width: number;
  height: number;
  data: Uint8Array;
}
export interface PsdRender {
  width: number;
  height: number;
  layers: PsdLayerNode[];
  maskPreviewLayerId?: string | null;
  /** Immutable asset namespace (work + version); shared between redraws, never between versions. */
  namespace: string;
  load: (name: string) => Promise<PsdPixels>;
  signal?: AbortSignal;
}
type Asset = { name: string; bbox: PsdBBox };
type Input = Asset | number | undefined;
type Step = {
  op: number;
  bbox?: PsdBBox;
  dst?: Input;
  src?: Input;
  shape?: Input;
  masks?: (PsdMaskMeta | undefined)[];
  mode?: string;
  opacity?: number;
  fill?: number;
  tsly?: boolean;
  seed?: number;
  color?: [number, number, number];
};
const maskAsset = (m?: PsdMaskMeta): Asset | undefined => {
  const name = m?.proxyAsset ?? m?.originalAsset;
  return m && name ? { name, bbox: m.bbox } : undefined;
};
const inputs = (s: Step): Input[] => [s.dst, s.src, s.shape, maskAsset(s.masks?.[0]), maskAsset(s.masks?.[1])];
function seed(id: string) {
  let v = 0;
  for (let i = 0; i < id.length; i++) v = (Math.imul(v, 31) + id.charCodeAt(i)) | 0;
  return v;
}
function addOverlay(l: PsdLayerNode, src: Input, add: (s: Step) => number): Input {
  if (l.effects?.disabled || !Array.isArray(l.effects?.solidFill)) return src;
  for (const e of l.effects.solidFill) {
    if (!e || typeof e !== 'object' || Array.isArray(e) || e.enabled === false) continue;
    const c = e.color;
    if (!c || typeof c !== 'object' || Array.isArray(c)) continue;
    const rgb =
      typeof c.r === 'number'
        ? [c.r, c.g, c.b]
        : typeof c.fr === 'number'
          ? [c.fr * 255, Number(c.fg) * 255, Number(c.fb) * 255]
          : typeof c.k === 'number'
            ? [c.k, c.k, c.k]
            : undefined;
    if (!rgb) continue;
    src = add({
      op: op.overlay,
      src,
      color: rgb.map((v) => (Number(v) & 255) / 255) as Step['color'],
      mode: String(e.blendMode ?? 'normal'),
      opacity: Number(e.opacity ?? 1),
    });
  }
  return src;
}
function findLayer(layers: PsdLayerNode[], id: string): PsdLayerNode | undefined {
  for (const l of layers) {
    if (l.id === id) return l;
    const child = l.children && findLayer(l.children, id);
    if (child) return child;
  }
}
// Both engines execute the same immutable passes, including base alpha and masked pass-through interpolation.
function compile(r: PsdRender) {
  const steps: Step[] = [];
  const isolated = new Map<PsdLayerNode, Input>();
  const add = (s: Step) => steps.push(s) - 1;
  function paint(dst: Input, l: PsdLayerNode, clips: PsdLayerNode[]): Input {
    const { left, right, top, bottom } = l.bbox;
    if (
      !l.visible ||
      !l.opacity ||
      right <= left ||
      bottom <= top ||
      left >= r.width ||
      top >= r.height ||
      right <= 0 ||
      bottom <= 0
    )
      return dst;
    const masks = [l.mask, l.realMask].map((m) => (m?.disabled ? undefined : m));
    const pass = l.children && l.blendMode === 'pass through';
    const k = l.opacity * l.fillOpacity;
    if (pass && !clips.length && !l.effects) {
      const after = stack(dst, l.children!);
      return k === 1 && !masks.some(Boolean)
        ? after
        : add({ op: op.mix, bbox: l.bbox, dst, src: after, opacity: k, masks });
    }
    // Union alpha is independent of the backdrop. Nested clipped pass-through folders must not
    // recursively expand a second isolated copy every time they are painted on another backdrop.
    let src = isolated.get(l);
    if (!isolated.has(l)) {
      src = l.assets && { name: l.assets.proxy || l.assets.original, bbox: l.bbox };
      if (l.children) src = stack(src, l.children);
      src = addOverlay(l, src, add);
      isolated.set(l, src);
    }
    if (src === undefined) return dst;
    const options = {
      op: op.blend,
      bbox: l.bbox,
      mode: l.blendMode,
      opacity: l.opacity,
      fill: l.fillOpacity,
      tsly: l.transparencyShapesLayer,
      seed: seed(l.id),
    };
    if (!clips.length) return add({ ...options, dst, src, masks });
    const shape = src;
    src = add({ op: op.opaque, src });
    if (l.blendClippedElements && !pass) {
      for (const c of clips) src = paint(src, c, []);
      return add({ ...options, dst, src: add({ op: op.restoreAlpha, src, shape }), masks });
    }
    let after: Input = pass
      ? add({ op: op.extract, dst, src: stack(dst, l.children!), shape })
      : add({ ...options, dst, src, opacity: 1 });
    for (const c of clips) after = paint(after, c, []);
    return add({ op: op.mix, bbox: l.bbox, dst, src: after, shape, opacity: pass ? k : l.opacity, masks });
  }
  function stack(dst: Input, layers: PsdLayerNode[]): Input {
    for (let i = 0; i < layers.length; i++) {
      const l = layers[i];
      if (l.clipping) continue;
      const clips: PsdLayerNode[] = [];
      while (layers[i + 1]?.clipping) {
        const c = layers[++i];
        if (c.visible) clips.push(c);
      }
      dst = paint(dst, l, clips);
    }
    return dst;
  }
  let root = stack(undefined, r.layers);
  if (r.maskPreviewLayerId) {
    const l = findLayer(r.layers, r.maskPreviewLayerId);
    if (l)
      root = add({ op: op.ruby, dst: root, masks: [l.mask, l.realMask].map((m) => (m?.disabled ? undefined : m)) });
  }
  if (typeof root !== 'number') root = add({ op: op.copy, src: root });
  return planLifetimes(steps, root);
}
// Release each scratch texture immediately after its last read; size strips to bound peak residency.
function planLifetimes(steps: Step[], root: number) {
  const refs = steps.map(() => 0),
    used = new Set([root]);
  for (let i = root; i >= 0; i--)
    if (used.has(i))
      for (const x of inputs(steps[i]))
        if (typeof x === 'number') {
          refs[x]++;
          used.add(x);
        }
  const remaining = refs.slice();
  let peak = 1,
    live = 0;
  for (let i = 0; i < steps.length; i++)
    if (used.has(i)) {
      peak = Math.max(peak, ++live);
      for (const x of inputs(steps[i])) if (typeof x === 'number' && !--remaining[x]) live--;
    }
  return { steps, refs, root, used, peak };
}

// Byte-weighted LRU: evict in insertion (least recently used) order. GPU eviction deletes the actual GL texture.
class Cache<T> {
  private entries = new Map<string, { value: T; bytes: number }>();
  private size = 0;
  constructor(
    private budget: number,
    private dispose: (v: T) => void = () => {},
  ) {}
  get(key: string) {
    const e = this.entries.get(key);
    if (e) {
      this.entries.delete(key);
      this.entries.set(key, e);
    }
    return e?.value;
  }
  put(key: string, value: T, bytes: number) {
    this.entries.set(key, { value, bytes });
    this.size += bytes;
  }
  trim() {
    for (const [key] of this.entries) {
      if (this.size <= this.budget) break;
      this.remove(key);
    }
  }
  clear(prefix = '') {
    for (const key of this.entries.keys()) if (key.startsWith(prefix)) this.remove(key);
  }
  private remove(key: string) {
    const e = this.entries.get(key)!;
    this.entries.delete(key);
    this.size -= e.bytes;
    this.dispose(e.value);
  }
}
const pixels = new Cache<PsdPixels>(64 * 1024 ** 2);
const keyOf = (r: PsdRender, a: Asset) => `${r.namespace}\0${a.name}`;
async function decoded(r: PsdRender, a: Asset) {
  const k = keyOf(r, a),
    hit = pixels.get(k);
  if (hit) return hit;
  const v = await r.load(a.name);
  // A superseded or aborted render must never repopulate the cache after releasePsdAssets(),
  // otherwise discarded frames leak their decoded pixels until the LRU budget trims them.
  r.signal?.throwIfAborted();
  if (v.width < 1 || v.height < 1 || v.width * v.height * 4 !== v.data.length) throw Error('PSD 代理圖尺寸無效');
  // Two queued renders can decode the same asset concurrently; keep only the first copy.
  const raced = pixels.get(k);
  if (raced) return raced;
  pixels.put(k, v, v.data.byteLength);
  pixels.trim();
  return v;
}

// Server-generated PNGs are non-interlaced, straight sRGB8. Do not round-trip them through a premultiplied
// 2D canvas: e.g. RGB 128, alpha 1 can come back as RGB 255. Native zlib handles the compressed stream.
export async function decodePsdPng(blob: Blob): Promise<PsdPixels> {
  const bytes = new Uint8Array(await blob.arrayBuffer()),
    v = new DataView(bytes.buffer);
  const width = v.getUint32(16),
    height = v.getUint32(20),
    type = bytes[25];
  const channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[type];
  if (!width || !height || width * height > 32_000_000) throw Error('PSD 代理圖超過像素上限');
  if (typeof DecompressionStream === 'undefined' || bytes[24] !== 8 || bytes[28] || !channels) {
    const bitmap = await createImageBitmap(blob);
    try {
      const c = document.createElement('canvas');
      c.width = width;
      c.height = height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(bitmap, 0, 0);
      return { width, height, data: new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer) };
    } finally {
      bitmap.close();
    }
  }
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for (let p = 8; p + 12 <= bytes.length;) {
    const n = v.getUint32(p);
    if (n > bytes.length - p - 12) throw Error('PSD 代理圖資料不完整');
    if (v.getUint32(p + 4) === 0x49444154) parts.push(bytes.subarray(p + 8, p + 8 + n));
    p += n + 12;
  }
  const row = width * channels + 1,
    raw = new Uint8Array(row * height);
  const reader = new Blob(parts).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  let n = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.length > raw.length - n) throw Error('PSD 代理圖像素長度無效');
      raw.set(value, n);
      n += value.length;
    }
  } finally {
    await reader.cancel();
  }
  if (n !== raw.length) throw Error('PSD 代理圖像素不足');
  const data = new Uint8Array(width * height * 4);
  for (let y = 0, o = 0; y < height; y++) {
    const start = y * row + 1,
      filter = raw[start - 1];
    if (filter > 4) throw Error('PSD PNG 濾鏡無效');
    for (let i = start; i < start + row - 1; i++) {
      const a = i - start >= channels ? raw[i - channels] : 0,
        b = y ? raw[i - row] : 0,
        c = y && i - start >= channels ? raw[i - row - channels] : 0;
      if (filter === 1) raw[i] += a;
      else if (filter === 2) raw[i] += b;
      else if (filter === 3) raw[i] += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c,
          da = Math.abs(p - a),
          db = Math.abs(p - b),
          dc = Math.abs(p - c);
        raw[i] += da <= db && da <= dc ? a : db <= dc ? b : c;
      }
    }
    for (let i = start; i < start + row - 1; i += channels) {
      data[o++] = raw[i];
      data[o++] = channels > 2 ? raw[i + 1] : raw[i];
      data[o++] = channels > 2 ? raw[i + 2] : raw[i];
      data[o++] = type === 4 || type === 6 ? raw[i + channels - 1] : 255;
    }
  }
  return { width, height, data };
}

type Strip = { width: number; height: number; y: number; sx: number; sy: number };
type Bound<T> = { value: T; bbox?: PsdBBox };
type Bindings<T> = (Bound<T> | undefined)[];
interface Engine<T> {
  asset(r: PsdRender, a: Asset): Promise<T> | T;
  begin(t: Strip): void;
  draw(t: Strip, s: Step, bindings: Bindings<T>): T;
  release(v: T): void;
  finish(t: Strip, v: T, raw?: Uint8Array, ctx?: CanvasRenderingContext2D): void;
  end(): void;
}
const byte = (x: number) => Math.round(255 * Math.max(0, Math.min(1, x)));
const zeros: PsdRgba = [0, 0, 0, 0];
function sample(binding: Bound<PsdPixels> | undefined, i: number, x: number, y: number, fallback: number): PsdRgba {
  if (!binding) return fallback ? [fallback, fallback, fallback, fallback] : zeros;
  const { value, bbox: b } = binding;
  if (b) {
    if (x < b.left || x >= b.right || y < b.top || y >= b.bottom) return [fallback, fallback, fallback, fallback];
    i =
      (Math.floor(((y - b.top) * value.height) / (b.bottom - b.top)) * value.width +
        Math.floor(((x - b.left) * value.width) / (b.right - b.left))) *
      4;
  }
  return [value.data[i] / 255, value.data[i + 1] / 255, value.data[i + 2] / 255, value.data[i + 3] / 255];
}
function cpuPixel(s: Step, b: PsdRgba, src: PsdRgba, shape: number, cov: number, x: number, y: number): PsdRgba {
  const o = s.opacity ?? 1,
    options = {
      blendMode: s.mode,
      opacity: o,
      fillOpacity: s.fill,
      transparencyShapesLayer: s.tsly,
      coverage: cov,
      x,
      y,
      seed: s.seed,
    };
  switch (s.op) {
    case op.blend:
      return blendPixel(b, src, options);
    case op.mix: {
      const k = o * (s.shape === undefined ? cov : byte(shape * cov) / 255);
      if (!k) return b;
      const a = b[3] * (1 - k),
        a1 = src[3] * k,
        ao = a + a1;
      return [0, 1, 2].map((i) => (ao ? (a * b[i] + a1 * src[i]) / ao : 0)).concat(ao) as PsdRgba;
    }
    case op.opaque:
      return [src[0], src[1], src[2], 1];
    case op.restoreAlpha:
      return [src[0], src[1], src[2], shape];
    case op.extract:
      return shape
        ? ([0, 1, 2].map((i) => (src[i] * src[3] - b[i] * b[3] * (1 - shape)) / shape).concat(1) as PsdRgba)
        : src;
    case op.overlay: {
      const v = blendPixel([src[0], src[1], src[2], 1], [...s.color!, 1], options);
      v[3] = src[3];
      return v;
    }
    case op.ruby:
      return blendPixel(b, [0.82, 0.02, 0.13, 0.5 * (1 - cov)]);
    default:
      return src;
  }
}
const cpu: Engine<PsdPixels> = {
  asset: decoded,
  begin() {},
  release() {},
  end() {},
  draw(t, s, bindings) {
    const data = new Uint8Array(t.width * t.height * 4),
      result = { width: t.width, height: t.height, data };
    // Outside a layer the blend/mix leaves the destination unchanged. Copy its
    // strip natively, then shade only pixel centres within the world-space bbox.
    // For a group with its own raster, dst can be an asset in document
    // coordinates instead of an aligned intermediate strip; sample it normally.
    const b = bindings[0]?.bbox ? undefined : s.bbox;
    if (b && bindings[0]) data.set(bindings[0].value.data);
    const x0 = b ? Math.max(0, Math.ceil(b.left / t.sx - 0.5)) : 0,
      x1 = b ? Math.min(t.width, Math.ceil(b.right / t.sx - 0.5)) : t.width,
      y0 = b ? Math.max(0, Math.ceil(b.top / t.sy - 0.5) - t.y) : 0,
      y1 = b ? Math.min(t.height, Math.ceil(b.bottom / t.sy - 0.5) - t.y) : t.height;
    for (let j = y0; j < y1; j++)
      for (let k = x0, i = 4 * (j * t.width + x0); k < x1; k++, i += 4) {
        const x = (k + 0.5) * t.sx,
          y = (j + t.y + 0.5) * t.sy;
        const get = (slot: number, d = 0) => sample(bindings[slot], i, x, y, d);
        const mask = (slot: number) => {
          const m = s.masks?.[slot];
          return m ? byte(1 + (get(3 + slot, m.defaultColor / 255)[0] - 1) * m.density) / 255 : 1;
        };
        const p = cpuPixel(s, get(0), get(1), get(2)[3], byte(mask(0) * mask(1)) / 255, Math.floor(x), Math.floor(y));
        for (let c = 0; c < 4; c++) data[i + c] = byte(p[c]);
      }
    return result;
  },
  finish(t, v, raw, ctx) {
    if (raw) raw.set(v.data, t.y * t.width * 4);
    if (ctx) ctx.putImageData(new ImageData(new Uint8ClampedArray(v.data), t.width, t.height), 0, t.y);
  },
};

class Gpu implements Engine<WebGLTexture> {
  private program: WebGLProgram;
  private fb: WebGLFramebuffer;
  private empty: WebGLTexture;
  private locations = new Map<string, WebGLUniformLocation | null>();
  private cache: Cache<WebGLTexture>;
  private targets = new Set<WebGLTexture>();
  private pool: WebGLTexture[] = [];
  constructor(private gl: WebGL2RenderingContext) {
    const program = gl.createProgram()!;
    try {
      for (const [type, source] of [
        [gl.VERTEX_SHADER, vertexShader],
        [gl.FRAGMENT_SHADER, fragmentShader],
      ] as const) {
        const sh = gl.createShader(type)!;
        gl.shaderSource(sh, source);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
          const msg = gl.getShaderInfoLog(sh);
          gl.deleteShader(sh);
          throw Error(msg ?? 'PSD shader 編譯失敗');
        }
        gl.attachShader(program, sh);
        gl.deleteShader(sh);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        throw Error(gl.getProgramInfoLog(program) ?? 'PSD shader 連結失敗');
    } catch (error) {
      gl.deleteProgram(program);
      throw error;
    }
    this.program = program;
    gl.useProgram(program);
    gl.disable(gl.DITHER);
    gl.disable(gl.BLEND);
    ['dest', 'source', 'shape', 'maskA', 'maskB'].forEach((name, i) => gl.uniform1i(this.u(name), i));
    this.fb = gl.createFramebuffer()!;
    this.empty = this.texture(1, 1, new Uint8Array(4));
    this.cache = new Cache(64 * 1024 ** 2, (v) => gl.deleteTexture(v));
  }
  private u(name: string) {
    if (!this.locations.has(name)) this.locations.set(name, this.gl.getUniformLocation(this.program, name));
    return this.locations.get(name)!;
  }
  private texture(w: number, h: number, data: Uint8Array | null) {
    const g = this.gl,
      tex = g.createTexture();
    if (!tex) throw Error('無法配置 PSD 紋理');
    g.bindTexture(g.TEXTURE_2D, tex);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.NEAREST);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.NEAREST);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, w, h, 0, g.RGBA, g.UNSIGNED_BYTE, data);
    if (g.getError() !== g.NO_ERROR) {
      g.deleteTexture(tex);
      throw Error('無法載入 PSD 紋理');
    }
    return tex;
  }
  asset(r: PsdRender, a: Asset) {
    const key = keyOf(r, a);
    return (
      this.cache.get(key) ??
      decoded(r, a).then((v) => {
        // The job may have been superseded while the proxy was decoding, or the context can be
        // lost in the same window. Do not touch the cache with a texture bound to a dead context.
        r.signal?.throwIfAborted();
        if (this.gl.isContextLost()) throw Error('PSD WebGL 內容已遺失');
        const raced = this.cache.get(key);
        if (raced) return raced;
        const tex = this.texture(v.width, v.height, v.data);
        this.cache.put(key, tex, v.data.byteLength);
        return tex;
      })
    );
  }
  clear(prefix: string) {
    this.cache.clear(prefix);
  }
  begin(t: Strip) {
    const g = this.gl;
    if (g.canvas.width !== t.width) g.canvas.width = t.width;
    if (g.canvas.height !== t.height) g.canvas.height = t.height;
    g.viewport(0, 0, t.width, t.height);
    g.bindFramebuffer(g.FRAMEBUFFER, this.fb);
    g.uniform2f(this.u('stepSize'), t.sx, t.sy);
    g.uniform1i(this.u('stripY'), t.y);
  }
  draw(t: Strip, s: Step, bindings: Bindings<WebGLTexture>) {
    const fresh = this.pool.length === 0;
    const g = this.gl,
      out = this.pool.pop() ?? this.texture(t.width, t.height, null);
    this.targets.add(out);
    g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, out, 0);
    if (fresh && g.checkFramebufferStatus(g.FRAMEBUFFER) !== g.FRAMEBUFFER_COMPLETE) throw Error('PSD 離屏緩衝區無效');
    const boxes: number[] = [];
    bindings.forEach((v, i) => {
      g.activeTexture(g.TEXTURE0 + i);
      g.bindTexture(g.TEXTURE_2D, v?.value ?? this.empty);
      const b = v?.bbox;
      boxes.push(...(b ? [b.left, b.top, b.right - b.left, b.bottom - b.top] : [0, 0, v ? -1 : 0, 0]));
    });
    g.uniform4fv(this.u('boxes[0]'), boxes);
    g.uniform1i(this.u('operation'), s.op);
    g.uniform1i(this.u('mode'), modeId(s.mode ?? 'normal'));
    g.uniform1i(this.u('seed'), s.seed ?? 0);
    g.uniform1f(this.u('opacity'), s.opacity ?? 1);
    g.uniform1f(this.u('fill'), s.fill ?? 1);
    g.uniform1i(this.u('tsly'), s.tsly === false ? 0 : 1);
    g.uniform1i(this.u('withShape'), s.shape !== undefined ? 1 : 0);
    const [a, b] = s.masks ?? [];
    g.uniform2f(this.u('defaults'), (a?.defaultColor ?? 255) / 255, (b?.defaultColor ?? 255) / 255);
    g.uniform2f(this.u('densities'), a?.density ?? 0, b?.density ?? 0);
    g.uniform3fv(this.u('color'), s.color ?? [0, 0, 0]);
    g.drawArrays(g.TRIANGLES, 0, 3);
    this.cache.trim();
    return out;
  }
  release(t: WebGLTexture) {
    this.pool.push(t);
  }
  finish(t: Strip, _v: WebGLTexture, raw?: Uint8Array, ctx?: CanvasRenderingContext2D) {
    const g = this.gl;
    if (raw) g.readPixels(0, 0, t.width, t.height, g.RGBA, g.UNSIGNED_BYTE, raw, t.y * t.width * 4);
    if (ctx) {
      g.bindFramebuffer(g.DRAW_FRAMEBUFFER, null);
      g.blitFramebuffer(0, 0, t.width, t.height, 0, t.height, t.width, 0, g.COLOR_BUFFER_BIT, g.NEAREST);
      ctx.drawImage(g.canvas, 0, t.y);
    }
    if (g.isContextLost() || g.getError() !== g.NO_ERROR) throw Error('PSD WebGL 畫面失效');
  }
  end() {
    for (const tex of this.targets) this.gl.deleteTexture(tex);
    this.targets.clear();
    this.pool = [];
  }
}

let gpu: Gpu | undefined,
  tried = false;
function singleton() {
  if (!tried && typeof document !== 'undefined') {
    tried = true;
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const g = c.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
    });
    if (g) {
      const init = () => {
        try {
          gpu = new Gpu(g);
        } catch (e) {
          console.warn('PSD 改用 CPU 合成', e);
          gpu = undefined;
        }
      };
      c.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        gpu = undefined;
      });
      c.addEventListener('webglcontextrestored', init);
      init();
    }
  }
  return gpu;
}
export function releasePsdAssets(namespace: string) {
  pixels.clear(namespace + '\0');
  gpu?.clear(namespace + '\0');
}
async function execute<T>(
  engine: Engine<T>,
  r: PsdRender,
  plan: ReturnType<typeof compile>,
  w: number,
  h: number,
  raw?: Uint8Array,
  ctx?: CanvasRenderingContext2D,
) {
  const rows = Math.max(1, Math.floor((32 * 1024 ** 2) / (w * 4 * plan.peak)));
  for (let y = 0; y < h; y += rows) {
    const t = { width: w, height: Math.min(h - y, rows), y, sx: r.width / w, sy: r.height / h },
      live = new Map<number, T>(),
      refs = plan.refs.slice();
    engine.begin(t);
    try {
      for (let i = 0; i < plan.steps.length; i++) {
        if (!plan.used.has(i)) continue;
        r.signal?.throwIfAborted();
        const s = plan.steps[i],
          ins = inputs(s),
          bindings: Bindings<T> = [];
        for (const input of ins) {
          if (typeof input === 'number') bindings.push({ value: live.get(input)! });
          else if (input) {
            const v = engine.asset(r, input);
            bindings.push({ value: v instanceof Promise ? await v : v, bbox: input.bbox });
          } else bindings.push(undefined);
        }
        live.set(i, engine.draw(t, s, bindings));
        for (const input of ins)
          if (typeof input === 'number' && !--refs[input]) {
            engine.release(live.get(input)!);
            live.delete(input);
          }
      }
      r.signal?.throwIfAborted();
      engine.finish(t, live.get(plan.root)!, raw, ctx);
    } finally {
      engine.end();
    }
  }
}
// No two jobs interleave GL bindings across asynchronous asset decodes. Inactive jobs stop before
// the next pass; while scrubbing, the store schedules the trailing change after the in-flight frame.
let queue = Promise.resolve();
export function renderPsd(r: PsdRender, options: { cpu?: boolean; raw?: boolean } = {}) {
  const result = queue.then(async () => {
    r.signal?.throwIfAborted();
    const scale = Math.min(1, 2048 / Math.max(r.width, r.height));
    const width = Math.max(1, Math.round(r.width * scale)),
      height = Math.max(1, Math.round(r.height * scale));
    const data = options.raw ? new Uint8Array(width * height * 4) : undefined;
    const canvas = options.raw ? undefined : document.createElement('canvas');
    if (canvas) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas?.getContext('2d') ?? undefined;
    if (canvas && !ctx) throw Error('無法建立 PSD 預覽畫布');
    const plan = compile(r),
      g = options.cpu ? undefined : singleton();
    if (g)
      try {
        await execute(g, r, plan, width, height, data, ctx);
        return { engine: 'webgl2' as const, width, height, data, canvas };
      } catch (e) {
        r.signal?.throwIfAborted();
        if (g === gpu) console.warn('PSD 畫面改用 CPU 合成', e);
        ctx?.clearRect(0, 0, width, height);
      }
    await execute(cpu, r, plan, width, height, data, ctx);
    return { engine: 'cpu' as const, width, height, data, canvas };
  });
  queue = result.then(
    () => {},
    () => {},
  );
  return result;
}
