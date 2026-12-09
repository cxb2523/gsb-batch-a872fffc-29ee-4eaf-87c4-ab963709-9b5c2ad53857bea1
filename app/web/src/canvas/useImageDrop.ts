import { useEffect, type DragEvent, type RefObject } from 'react';
import { isMarkdownFile, isPsdFile, markdownMime, psdMime } from '@sakkan/shared';
import { run, useSpace } from '../api/workspace';
import { artworkPoint } from './artist/useCanvasInspect';
import { uploadFile } from '../api/client';
import { world, type Point, type View } from './geometry';

export type Size = { width: number; height: number };
export const DROP_VIEWPORT_MARGIN = 24;
export const DROP_MULTI_GAP = 24;
export const DROP_FALLBACK_STEP = 18;
const HTML_DEFAULT_SIZE: Size = { width: 1280, height: 800 };
const MIXED_FALLBACK_SIZE: Size = { width: 320, height: 240 };

const known = new Map([
  ['mp4', 'video/mp4'],
  ['webm', 'video/webm'],
  ['svg', 'image/svg+xml'],
  ['html', 'text/html'],
  ['htm', 'text/html'],
]);
export function uploadMime({ name, type }: Pick<File, 'name' | 'type'>) {
  if (isPsdFile(name, type)) return psdMime;
  if (isMarkdownFile(name, type)) return markdownMime;
  return (
    known.get(name.split('.').at(-1)?.toLowerCase() ?? '') ??
    (type.startsWith('image/') || [...known.values()].includes(type) ? type : '')
  );
}
function validSize(size: Size | null | undefined): Size | null {
  return size && Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0
    ? size
    : null;
}
function cleanZero(n: number) {
  return n === 0 ? 0 : n;
}
function viewportSize(): Size | null {
  if (typeof window === 'undefined') return null;
  const { innerWidth: width, innerHeight: height } = window;
  return validSize({ width, height });
}
function clampAxis(viewMin: number, viewDim: number, itemDim: number, desired: number, pad: number) {
  if (itemDim <= viewDim) {
    const margin = Math.min(pad, (viewDim - itemDim) / 2);
    const min = viewMin + margin;
    const max = viewMin + viewDim - margin - itemDim;
    return cleanZero(Math.min(max, Math.max(min, desired)));
  }
  const min = viewMin + viewDim - itemDim;
  const max = viewMin;
  return cleanZero(Math.min(max, Math.max(min, desired)));
}
export function computeDropPositions(
  sizes: readonly (Size | null)[],
  anchor: Point,
  view: View,
  viewport: Size | null,
): Point[] {
  if (!sizes.length) return [];
  const origin = world(anchor, view);
  const measured = sizes.map(validSize);
  if (measured.every((s) => !s)) {
    return measured.map((_, index) => ({
      x: cleanZero(origin.x + DROP_FALLBACK_STEP * index),
      y: cleanZero(origin.y + DROP_FALLBACK_STEP * index),
    }));
  }
  const boxSizes = measured.map((s) => s ?? MIXED_FALLBACK_SIZE);
  const vp = validSize(viewport);
  const canClamp = !!vp && Number.isFinite(view.scale) && view.scale > 0;
  const viewLeft = canClamp ? (0 - view.x) / view.scale : 0;
  const viewTop = canClamp ? (0 - view.y) / view.scale : 0;
  const viewWidth = canClamp ? vp.width / view.scale : 0;
  const viewHeight = canClamp ? vp.height / view.scale : 0;
  const pad = canClamp ? DROP_VIEWPORT_MARGIN / view.scale : 0;

  if (boxSizes.length === 1) {
    const { width, height } = boxSizes[0]!;
    const desiredX = origin.x - width / 2;
    const desiredY = origin.y - height / 2;
    return [
      canClamp
        ? {
            x: clampAxis(viewLeft, viewWidth, width, desiredX, pad),
            y: clampAxis(viewTop, viewHeight, height, desiredY, pad),
          }
        : { x: cleanZero(desiredX), y: cleanZero(desiredY) },
    ];
  }

  const totalWidth = boxSizes.reduce((sum, s) => sum + s.width, 0) + DROP_MULTI_GAP * (boxSizes.length - 1);
  const maxHeight = boxSizes.reduce((max, s) => Math.max(max, s.height), 0);

  let rowLeft = origin.x - totalWidth / 2;
  let rowTop = origin.y - maxHeight / 2;
  if (canClamp) {
    rowLeft =
      totalWidth <= viewWidth
        ? clampAxis(viewLeft, viewWidth, totalWidth, rowLeft, pad)
        : clampAxis(viewLeft, viewWidth, boxSizes[0]!.width, viewLeft + pad, pad);
    rowTop = clampAxis(viewTop, viewHeight, maxHeight, rowTop, pad);
  }

  let cursorX = rowLeft;
  return boxSizes.map(({ width, height }) => {
    const x = cleanZero(cursorX);
    cursorX += width + DROP_MULTI_GAP;
    const centeredY = rowTop + (maxHeight - height) / 2;
    const y = canClamp ? clampAxis(viewTop, viewHeight, height, centeredY, pad) : cleanZero(centeredY);
    return { x, y };
  });
}
function intrinsicSize(file: File): Size | null {
  return file.type === 'text/html' ? HTML_DEFAULT_SIZE : null;
}
function needsMeasure(file: File) {
  return file.type.startsWith('image/') || file.type === psdMime;
}
async function readPsdSize(file: File): Promise<Size | null> {
  const buf = await file.slice(0, 22).arrayBuffer();
  if (buf.byteLength < 22) return null;
  const b = new Uint8Array(buf);
  if (b[0] !== 0x38 || b[1] !== 0x42 || b[2] !== 0x50 || b[3] !== 0x53) return null;
  const data = new DataView(buf);
  return validSize({ width: data.getUint32(18, false), height: data.getUint32(14, false) });
}
async function readPngSize(file: File): Promise<Size | null> {
  const buf = await file.slice(0, 24).arrayBuffer();
  if (buf.byteLength < 24) return null;
  const b = new Uint8Array(buf);
  if (
    b[0] !== 0x89 ||
    b[1] !== 0x50 ||
    b[2] !== 0x4e ||
    b[3] !== 0x47 ||
    b[4] !== 0x0d ||
    b[5] !== 0x0a ||
    b[6] !== 0x1a ||
    b[7] !== 0x0a ||
    b[12] !== 0x49 ||
    b[13] !== 0x48 ||
    b[14] !== 0x44 ||
    b[15] !== 0x52
  )
    return null;
  const data = new DataView(buf);
  return validSize({ width: data.getUint32(16, false), height: data.getUint32(20, false) });
}
export async function measureFile(file: File): Promise<Size | null> {
  const fixed = intrinsicSize(file);
  if (fixed) return fixed;
  if (file.type === psdMime) {
    try {
      return await readPsdSize(file);
    } catch {
      return null;
    }
  }
  if (!file.type.startsWith('image/')) return null;
  if (file.type !== 'image/svg+xml' && typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      try {
        const size = validSize({ width: bitmap.width, height: bitmap.height });
        if (size) return size;
      } finally {
        bitmap.close();
      }
    } catch {
      // Fall through to Image / header fallback.
    }
  }
  if (typeof Image === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      if (typeof img.decode === 'function') {
        await img.decode();
      } else {
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('image load failed'));
        });
      }
      const size = validSize({ width: img.naturalWidth, height: img.naturalHeight });
      if (size) return size;
    } catch {
      // Fall through to PNG header fallback.
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  if (file.type === 'image/png') {
    try {
      return await readPngSize(file);
    } catch {
      return null;
    }
  }
  return null;
}
export function useImageDrop(id: string, mouse: RefObject<Point>) {
  function place(transfer: DataTransfer | null, point: Point, clipboard: boolean) {
    const files = [...(transfer?.files ?? [])].flatMap((file) => {
      const mime = uploadMime(file);
      return !mime ? [] : [mime === file.type ? file : new File([file], file.name, { type: mime })];
    });
    if (!files.length) return false;
    const view = useSpace.getState().view;
    const viewport = viewportSize();
    const anchor = clipboard && viewport ? { x: viewport.width / 2, y: viewport.height / 2 } : point;
    run(async () => {
      const sizes = files.some(needsMeasure) ? await Promise.all(files.map(measureFile)) : files.map(intrinsicSize);
      const positions = computeDropPositions(sizes, anchor, view, viewport);
      for (const [index, file] of files.entries()) await uploadFile(id, file, clipboard, positions[index]);
    });
    return true;
  }
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (place(e.clipboardData, mouse.current, true)) e.preventDefault();
    };
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  }, [id]);
  return (e: DragEvent) => {
    e.preventDefault();
    place(e.dataTransfer, artworkPoint(e), false);
  };
}
