import Konva from 'konva';
import { Group, Image as KImage, Layer, Shape, Stage } from 'react-konva';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Fragment, type ReactNode } from 'react';
import { captureStack } from '../canvas/overlapClip';
import type { RenderTile } from '../canvas/overlapLayers';
import {
  visibleLayers,
  bounds,
  intersection,
  messageByteLimit,
  messageSizeError,
  selectionBytes,
  type ImageLayer,
  type RequestOf,
} from '@sakkan/shared';
import { imageUrl, loadImage } from '../canvas/layerAssets';
import { NoteLinks } from '../canvas/AgentNote';
import { TileNode } from '../canvas/TileNode';
import { actorAgent } from '../api/agentView';
import { noteBox } from '../canvas/noteLayout';
import { layoutAgentNote, rasterNote } from '../canvas/noteRaster';
import type { Tile } from '../canvas/geometry';
import type { Drawing } from '../canvas/pen/drawing';
import { captureSource, captureSize, type Mark, type Rect, type Size } from './model';
import { mediaFrame } from '../canvas/media/MediaPicture';
import { selectionMedia, type Frame } from '../canvas/media/frames';
import { mediaTile, type MediaSession } from '../canvas/media/session';
async function source(
  id: string,
  t: Tile,
  sx: number,
  sy: number,
  frame: Frame | undefined,
  layers: ImageLayer[] = [],
) {
  const size = captureSource(t, sx, sy),
    load = (sha: string) => loadImage(imageUrl(id, sha, size));
  const base = frame?.image ?? null;
  const overlays = await Promise.all(visibleLayers(layers).map(async (l) => [l.id, await load(l.blob_sha)] as const));
  return { captureImage: base, captureLayers: new Map(overlays), layers };
}
function offscreen(r: Rect, { width, height }: Size) {
  const sx = width / r.w,
    sy = height / r.h;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('無法建立選區截圖');
  const root = createRoot(document.createElement('div'));
  const ref: { current: Konva.Stage | null } = { current: null };
  const draw = (children: ReactNode) => {
    flushSync(() =>
      root.render(
        <Stage ref={ref} width={width} height={height}>
          <Layer listening={false}>
            <Group x={-r.x * sx} y={-r.y * sy} scaleX={sx} scaleY={sy}>
              <KImage x={r.x} y={r.y} width={r.w} height={r.h} image={canvas} listening={false} />
              {children}
            </Group>
          </Layer>
        </Stage>,
      ),
    );
    if (!ref.current) throw Error('無法建立選區截圖');
    const layer = ref.current.getLayers()[0];
    layer.draw();
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(layer.getNativeCanvasElement(), 0, 0, width, height);
  };
  return { sx, sy, draw, png: () => canvas.toDataURL('image/png'), close: () => root.unmount() };
}
async function capture(
  id: string,
  mark: Mark,
  { tiles: ordered, strokes, agents, stacks }: Drawing,
  session?: MediaSession | null,
) {
  const agentNote = (t: Tile) => t.kind === 'note' && !!actorAgent(t.owner, agents);
  // A whole agent note uses its rendered bounds, not the stored default height.
  const selected = mark.kind === 'element' ? ordered.find((t) => t.id === mark.item_id && agentNote(t)) : undefined;
  const selectedNote = selected && (await layoutAgentNote(selected));
  const r = selectedNote ? bounds(selectedNote) : mark.world_rect_json;
  const intersects = (t: Tile) =>
    intersection(t, r) || t.id === mark.item_id || strokes.get(t.id)?.some((s) => s.id === mark.item_id);
  const notes = new Map<string, Tile>();
  if (selectedNote) notes.set(selectedNote.id, selectedNote);
  // The capture can run before onscreen images are ready or cover notes that were never onscreen.
  await Promise.all(
    ordered
      .filter((t) => t.id !== selectedNote?.id && agentNote(t) && intersects(t))
      .map(async (t) => {
        notes.set(t.id, await layoutAgentNote(t));
      }),
  );
  const layout = ordered.map((t) => notes.get(t.id) ?? t);
  const positions = new Map(layout.map((t) => [t.id, t]));
  const tiles = layout.filter(
    (t) =>
      intersects(t) ||
      (t as RenderTile).paintStack?.units.some(
        ({ base }) => !base.hidden && intersection(positions.get(base.id) ?? base, r),
      ),
  );
  const frames = new Map<string, Pick<Frame, 'context'>>();
  const { sx, sy, draw, png, close } = offscreen(r, captureSize(r, ordered));
  const batchSize = 4;
  try {
    draw(<NoteLinks tiles={layout} agents={agents} />);
    for (let i = 0; i < tiles.length; i += batchSize) {
      const batch = tiles.slice(i, i + batchSize);
      const imgs = await Promise.all(
        batch.map(async (t) => {
          const stack = (t as RenderTile).paintStack;
          const paint = stack && (await captureStack(id, stack, stacks, layout, Math.max(sx, sy)));
          if ((t as RenderTile).stackOnlyHit) return { paint, captureImage: null };
          const frame = await mediaFrame(
            { id, t, quality: captureSource(t, sx, sy), width: t.w * sx, height: t.h * sy },
            session,
          );
          if (frame?.context) frames.set(t.id, { context: frame.context });
          const captureNote =
            t.kind === 'note' ? ((await rasterNote(noteBox(t, notes.has(t.id)), Math.max(sx, sy))) ?? null) : undefined;
          return { paint, ...(await source(id, t, sx, sy, frame, stacks.get(t.id))), captureNote };
        }),
      );
      draw(
        batch.map((t, j) => (
          <Fragment key={t.id}>
            {imgs[j].paint && <Shape listening={false} sceneFunc={imgs[j].paint} />}
            <TileNode
              key={t.id}
              t={t}
              agents={agents}
              id={id}
              scale={sx}
              selected={false}
              strokes={strokes.get(t.id)}
              {...imgs[j]}
            />
          </Fragment>
        )),
      );
    }
    const inFrame = tiles.filter((t) => mediaTile(t) && intersection(t, r));
    const { images, context } = selectionMedia(inFrame, frames, mark);
    const capture = inFrame.map(({ id: item_id, current_version_id: version_id, x, y, w, h, rotation }) => ({
      item_id,
      version_id,
      x,
      y,
      w,
      h,
      rotation,
    }));
    return {
      world_rect_json: r,
      screenshot: png(),
      images,
      context: { ...context, capture },
    };
  } finally {
    close();
  }
}
export async function captureSelections(id: string, marks: Mark[], drawing: Drawing, session?: MediaSession | null) {
  const selections: RequestOf<'createMessage'>['body']['selections'] = [];
  let bytes = 2; // JSON array brackets
  for (const m of marks) {
    const fields = await capture(id, m, drawing, session);
    const selection =
      m.kind === 'element'
        ? { ...fields, kind: 'element' as const, item_id: m.item_id! }
        : { ...fields, kind: 'area' as const, item_id: m.item_id };
    bytes += selectionBytes(selection) + (selections.length ? 1 : 0);
    if (bytes > messageByteLimit) throw Error(messageSizeError);
    selections.push(selection);
  }
  return selections;
}
