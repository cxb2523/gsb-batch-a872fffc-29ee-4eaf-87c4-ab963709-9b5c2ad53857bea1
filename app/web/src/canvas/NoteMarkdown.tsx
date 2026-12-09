import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Image as KImage } from 'react-konva';
import type { Tile } from './geometry';
import { noteBox, noteContentKey, type NoteMeasure } from './noteLayout';
import { noteZoomDelay, rasterNote, type NoteRaster } from './noteRaster';

const pixelRatio = () => window.devicePixelRatio || 1;
function watchPixelRatio(update: () => void) {
  let query: MediaQueryList;
  const listen = () => {
    query?.removeEventListener('change', listen);
    query = window.matchMedia(`(resolution: ${pixelRatio()}dppx)`);
    query.addEventListener('change', listen);
    update();
  };
  listen();
  return () => query.removeEventListener('change', listen);
}

export function useNoteDensity(scale: number) {
  const dpr = useSyncExternalStore(watchPixelRatio, pixelRatio, () => 1);
  const target = scale * dpr;
  const [settled, setSettled] = useState(target);
  useEffect(() => {
    if (target === settled) return;
    const timer = setTimeout(() => setSettled(target), noteZoomDelay);
    return () => clearTimeout(timer);
  }, [target, settled]);
  return settled;
}

export function NoteMarkdown({
  t,
  agent = false,
  density = 1,
  captureNote,
  measure,
}: {
  t: Tile;
  agent?: boolean;
  density?: number;
  captureNote?: NoteRaster | null;
  measure?: NoteMeasure;
}) {
  const { x, y, width, text, maxHeight, fixed, lineHeight, fontSize } = noteBox(t, agent);
  const content = useMemo(
    () => ({ x, y, width, text, maxHeight, agent, fixed, lineHeight, fontSize }),
    [x, y, width, text, maxHeight, agent, fixed, lineHeight, fontSize],
  );
  const key = noteContentKey(content);
  const [ready, setReady] = useState<{ key: string; result?: NoteRaster }>();
  useEffect(() => {
    if (captureNote !== undefined) return;
    let active = true;
    void rasterNote(content, density).then(
      (result) => {
        if (!active) return;
        setReady({ key, result });
        if (agent && !fixed) measure?.(t.id, key, result?.height ?? 0);
      },
      (error) => {
        if (active) console.warn('Could not draw canvas note', error);
      },
    );
    return () => {
      active = false;
    };
  }, [content, key, density, captureNote, agent, fixed, t.id, measure]);
  const raster = captureNote === undefined ? (ready?.key === key ? ready.result : undefined) : captureNote;
  return raster ? (
    <KImage
      name="note-markdown"
      listening={false}
      x={x}
      y={y}
      width={width}
      height={raster.height}
      image={raster.image}
    />
  ) : null;
}

export type NotePictureProps = { density?: number; captureNote?: NoteRaster | null; measure?: NoteMeasure };
