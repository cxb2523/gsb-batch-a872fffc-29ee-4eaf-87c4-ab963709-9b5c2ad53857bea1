import { maskSourceSize, maskTexture } from './artist/softMask';
import { previewStrokes, useMaskDrafts } from './artist/maskQueue';
import { createElement, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type Konva from 'konva';
import { Shape } from 'react-konva';
import { useStore } from 'zustand';
import { bounds, visibleLayers, type ImageLayer } from '@sakkan/shared';
import { opacityOf, resolution, type Tile } from './geometry';
import { imageUrl, loadImage } from './layerAssets';
import { compositeOp, type PaintStack } from './overlapLayers';
import { tileMedia, useMediaSession, type TilePosition } from './media/session';
import { capturePsdCanvas, psdSnapshot, subscribePsd } from './psd/psdStore';

const canvas = () => document.createElement('canvas');
function allocated(c: HTMLCanvasElement, w: number, h: number) {
  if (c.width !== w) c.width = w;
  if (c.height !== h) c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.resetTransform();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, w, h);
  return ctx;
}
const angle = (degrees: number) => (degrees * Math.PI) / 180;
const cap = (w: number, h: number, scale: number) => Math.min(scale, 2048 / Math.max(w, h));
type Texture = { pixels: HTMLCanvasElement | HTMLImageElement; color?: HTMLCanvasElement };
type Input = {
  key: string;
  version?: string;
  url?: string;
  color: boolean;
  overlays: { url: string; opacity: number }[];
};
function inputs(work: string, stack: PaintStack, stacks: Map<string, ImageLayer[]>, scale: number) {
  const describe = (t: Tile, color: boolean): Input => {
    const psd = tileMedia(t) === 'psd';
    const sha = t.current_version?.poster_sha ?? (!psd && t.current_version?.blob_sha);
    const quality = resolution(Math.max(t.w, t.h), scale, 1, false);
    return {
      key: t.id,
      version: psd ? t.current_version_id! : undefined,
      url: sha ? imageUrl(work, sha, quality) : undefined,
      overlays: visibleLayers(stacks.get(t.id) ?? []).map((l) => ({
        url: imageUrl(work, l.blob_sha, quality),
        opacity: l.opacity,
      })),
      color,
    };
  };
  const visibleUnits = stack.units.filter((u) => !u.base.hidden);
  return [
    ...visibleUnits.flatMap(({ base, clips }) =>
      [base, ...clips].filter((t) => !t.hidden).map((t) => describe(t, t === base && !!clips.length)),
    ),
    ...(visibleUnits.length ? (stack.clips ?? []).filter((t) => !t.hidden).map((t) => describe(t, false)) : []),
  ];
}
async function textures(work: string, list: Input[]) {
  const map = new Map<string, Texture>();
  await Promise.all(
    list.map(async ({ key, version, url, color, overlays }) => {
      // capturePsdCanvas waits for the latest revision and returns null ONLY in original-poster mode.
      const frame = version && (await capturePsdCanvas({ workId: work, itemId: key, versionId: version }));
      let pixels = frame || (url && (await loadImage(url)));
      if (!pixels) return;
      if (overlays.length) {
        const c = canvas(),
          ctx = allocated(c, pixels.width, pixels.height);
        ctx.drawImage(pixels, 0, 0);
        const decoded = await Promise.all(overlays.map((l) => loadImage(l.url)));
        decoded.forEach((img, i) => {
          ctx.globalAlpha = overlays[i].opacity;
          ctx.drawImage(img, 0, 0, c.width, c.height);
        });
        pixels = c;
      }
      const tex: Texture = { pixels };
      if (color) {
        const c = canvas(),
          ctx = allocated(c, pixels.width, pixels.height);
        ctx.drawImage(pixels, 0, 0);
        const rgba = ctx.getImageData(0, 0, c.width, c.height);
        for (let i = 3; i < rgba.data.length; i += 4) rgba.data[i] = 255;
        ctx.putImageData(rgba, 0, 0);
        tex.color = c;
      }
      map.set(key, tex);
    }),
  );
  return map;
}
function drawTile(ctx: CanvasRenderingContext2D, t: TilePosition, img: CanvasImageSource) {
  ctx.save();
  ctx.translate(t.x, t.y);
  ctx.rotate(angle(t.rotation));
  ctx.drawImage(img, 0, 0, t.w, t.h);
  ctx.restore();
}
type Positions = ReadonlyMap<string, TilePosition>;
function maskedTextures(
  stack: PaintStack,
  images: Map<string, Texture>,
  drafts?: ReturnType<typeof useMaskDrafts.getState>,
) {
  const out = new Map(images);
  const apply = (t: Tile) => {
    const tex = images.get(t.id),
      strokes = previewStrokes(t, drafts?.get(t.id));
    if (tex && strokes.length)
      out.set(t.id, { ...tex, pixels: maskTexture(tex.pixels, strokes, maskSourceSize(t, tex.pixels)) });
  };
  for (const u of stack.units) {
    apply(u.base);
    for (const t of u.clips) apply(t);
  }
  for (const t of stack.clips ?? []) apply(t);
  return out;
}
function extractForeground(
  after: CanvasRenderingContext2D,
  before: CanvasRenderingContext2D | null,
  shape: CanvasRenderingContext2D,
  w: number,
  h: number,
) {
  const out = after.getImageData(0, 0, w, h);
  const sh = shape.getImageData(0, 0, w, h).data;
  const bg = before?.getImageData(0, 0, w, h).data;
  const d = out.data;
  for (let i = 0; i < d.length; i += 4) {
    const sa = sh[i + 3] / 255;
    if (sa <= 0) {
      d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0;
      continue;
    }
    if (bg) {
      const aa = d[i + 3] / 255,
        ba = (bg[i + 3] / 255) * (1 - sa);
      for (let c = 0; c < 3; c++) {
        const v = (d[i + c] * aa - bg[i + c] * ba) / sa;
        d[i + c] = v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
      }
    }
    d[i + 3] = 255;
  }
  after.putImageData(out, 0, 0);
}
function stackPainter(stack: PaintStack, images: Map<string, Texture>, positions: Positions, scale: number) {
  const pos = (t: Tile) => positions.get(t.id) ?? t;
  const scratch = canvas(),
    folder = canvas(),
    before = canvas(),
    shape = canvas();
  const units = stack.units.filter((u) => !u.base.hidden && images.has(u.base.id));
  const folderClips = (stack.clips ?? []).filter((t) => !t.hidden && images.has(t.id));
  const boxes = units.map((u) => bounds(pos(u.base)));
  const x = Math.min(...boxes.map((b) => b.x)),
    y = Math.min(...boxes.map((b) => b.y));
  const w = Math.max(...boxes.map((b) => b.x + b.w)) - x,
    h = Math.max(...boxes.map((b) => b.y + b.h)) - y;
  function paint(ctx: CanvasRenderingContext2D) {
    for (const { base, clips } of units) {
      const b = pos(base),
        tex = images.get(base.id)!;
      let raster: CanvasImageSource = tex.pixels;
      if (tex.color) {
        const k = cap(b.w, b.h, scale),
          c = allocated(scratch, Math.max(1, Math.ceil(b.w * k)), Math.max(1, Math.ceil(b.h * k)));
        c.scale(scratch.width / b.w, scratch.height / b.h);
        c.drawImage(tex.color, 0, 0, b.w, b.h);
        c.save();
        c.rotate(-angle(b.rotation));
        c.translate(-b.x, -b.y);
        for (const t of clips) {
          const img = images.get(t.id);
          if (t.hidden || !img) continue;
          c.globalAlpha = opacityOf(t);
          c.globalCompositeOperation = compositeOp(t);
          drawTile(c, pos(t), img.pixels);
        }
        c.restore();
        c.globalCompositeOperation = 'destination-in';
        c.drawImage(tex.pixels, 0, 0, b.w, b.h);
        raster = scratch;
      }
      ctx.globalAlpha = opacityOf(base);
      ctx.globalCompositeOperation = compositeOp(base);
      drawTile(ctx, b, raster);
    }
  }
  // Paint into the actual stage backdrop. For pass-through, blend children against a copy
  // of those exact device pixels and interpolate premultiplied RGBA once for the folder.
  return (context: Konva.Context) => {
    if (!(w > 0 && h > 0)) return;
    const ctx = context._context,
      g = stack.group;
    if (!g) {
      ctx.save();
      paint(ctx);
      ctx.restore();
      return;
    }
    const m = ctx.getTransform(); // the world group has translation and positive axis scales only
    const left = Math.max(0, Math.floor(x * m.a + m.e)),
      top = Math.max(0, Math.floor(y * m.d + m.f));
    const width = Math.min(ctx.canvas.width, Math.ceil((x + w) * m.a + m.e)) - left;
    const height = Math.min(ctx.canvas.height, Math.ceil((y + h) * m.d + m.f)) - top;
    if (width <= 0 || height <= 0) return;
    const c = allocated(folder, width, height),
      alpha = g.opacity ?? 1;
    const mode = g.blend_mode;
    const pass = mode === 'pass through';
    let beforeCtx: CanvasRenderingContext2D | null = null;
    if (pass) {
      beforeCtx = allocated(before, width, height);
      beforeCtx.drawImage(ctx.canvas, left, top, width, height, 0, 0, width, height);
      c.drawImage(before, 0, 0);
    }
    c.setTransform(m.a, m.b, m.c, m.d, m.e - left, m.f - top);
    paint(c);
    if (folderClips.length) {
      const shapeCtx = allocated(shape, width, height);
      if (pass) {
        shapeCtx.setTransform(m.a, m.b, m.c, m.d, m.e - left, m.f - top);
        paint(shapeCtx);
        shapeCtx.resetTransform();
      } else shapeCtx.drawImage(folder, 0, 0);
      c.resetTransform();
      extractForeground(c, beforeCtx, shapeCtx, width, height);
      c.save();
      c.setTransform(m.a, m.b, m.c, m.d, m.e - left, m.f - top);
      for (const t of folderClips) {
        c.globalAlpha = opacityOf(t);
        c.globalCompositeOperation = compositeOp(t);
        drawTile(c, pos(t), images.get(t.id)!.pixels);
      }
      c.restore();
      c.resetTransform();
      c.globalAlpha = 1;
      c.globalCompositeOperation = 'destination-in';
      c.drawImage(shape, 0, 0);
    }
    ctx.save();
    ctx.resetTransform();
    if (pass && !folderClips.length) {
      // Reduce the original backdrop first, then add the weighted result (source-over
      // would multiply the old alpha a second time for partially transparent artwork).
      ctx.clearRect(left, top, width, height);
      ctx.globalAlpha = 1 - alpha;
      ctx.drawImage(before, left, top);
      ctx.globalCompositeOperation = 'lighter';
    } else ctx.globalCompositeOperation = pass || !mode || mode === 'normal' ? 'source-over' : mode;
    ctx.globalAlpha = alpha;
    ctx.drawImage(folder, left, top);
    ctx.restore();
  };
}
export async function captureStack(
  work: string,
  stack: PaintStack,
  stacks: Map<string, ImageLayer[]>,
  tiles: Tile[],
  scale: number,
) {
  const map = await textures(work, inputs(work, stack, stacks, scale));
  return stackPainter(stack, maskedTextures(stack, map), new Map(tiles.map((t) => [t.id, t])), scale);
}
export function StackPicture({
  work,
  stack,
  scale,
  stacks,
  tiles,
}: {
  work: string;
  stack: PaintStack;
  scale: number;
  stacks: Map<string, ImageLayer[]>;
  tiles: Tile[];
}) {
  const session = useMediaSession()!,
    positions = useStore(session.state, (s) => s.positions);
  const density = scale * devicePixelRatio,
    signature = JSON.stringify(inputs(work, stack, stacks, density));
  const list = useMemo(() => JSON.parse(signature) as Input[], [signature]);
  const refs = useMemo(
    () => list.flatMap((t) => (t.version ? [{ workId: work, itemId: t.key, versionId: t.version }] : [])),
    [work, list],
  );
  const subscribe = useCallback(
    (cb: () => void) => {
      const off = refs.map((r) => subscribePsd(r, cb));
      return () => off.forEach((f) => f());
    },
    [refs],
  );
  const snapshot = useCallback(
    () =>
      refs
        .map((r) => {
          const d = psdSnapshot(r);
          return `${d.loading}:${d.state?.useOriginalComposite}:${d.frameRevision}:${!!d.canvas}`;
        })
        .join(','),
    [refs],
  );
  const revision = useSyncExternalStore(subscribe, snapshot, snapshot);
  const [loaded, setLoaded] = useState<Map<string, Texture> | null>(null);
  useEffect(() => {
    let live = true;
    void textures(work, list)
      .then((map) => {
        if (live) setLoaded(map);
      })
      .catch(() => {
        if (live) setLoaded(null);
      });
    return () => {
      live = false;
    };
  }, [work, list, revision]);
  const drafts = useMaskDrafts((m) =>
    stack.units.some((u) => m.has(u.base.id) || u.clips.some((t) => m.has(t.id))) ||
    stack.clips?.some((t) => m.has(t.id))
      ? m
      : undefined,
  );
  const sceneFunc = useMemo(
    () =>
      loaded &&
      stackPainter(
        stack,
        maskedTextures(stack, loaded, drafts),
        new Map<string, TilePosition>([...tiles.map((t) => [t.id, t] as const), ...positions]),
        density,
      ),
    [stack, tiles, positions, density, loaded, drafts],
  );
  return sceneFunc && createElement(Shape, { name: 'stack-picture', listening: false, sceneFunc });
}
