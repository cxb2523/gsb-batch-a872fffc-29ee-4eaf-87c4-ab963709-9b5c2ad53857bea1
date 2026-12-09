import { memo, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Konva from 'konva';
import { Group, Rect } from 'react-konva';
import { Strokes } from './pen/Strokes';
import { cutout, type RenderTile } from './overlapLayers';
import { useCanvasInspect } from './artist/useCanvasInspect';
import { MediaPicture, RasterCard, tileBackdrop } from './media/MediaPicture';
import { isRaster, mediaKey, tileMedia, useMediaSession } from './media/session';
import { MediaControls, MediaFlash } from './media/MediaControls';
import { patch, run, useSpace } from '../api/workspace';
import { token } from '../ui/components';
import { opacityOf, resolution, world, type Tile } from './geometry';
import type { Quality } from './layerAssets';
import { inputDebugEnabled } from '../debugReport';
import { dragTrace, observeInput, traceMouse, type DragTrace } from '../input/trace';
import { clickDistance } from '../input/match';
import type { CanvasMovement } from './useCanvasMovement';
import type { CanvasSnap } from './useCanvasSnap';
import { Selection, SelectionOutline } from './Selection';
import { AgentBadge } from './AgentBadge';
import { TileContent } from './TileContent';
import type { NotePictureProps } from './NoteMarkdown';
import { actorAgent } from '../api/agentView';
import { AGENT_COLORS, noteLimits, type Agent, type ImageLayer, type StrokeData } from '@sakkan/shared';
import type { Stroke } from './pen/drawing';
const noSubscribe = () => () => {};
const colors = () => ({
  accent: token('accent'),
  soft: token('text-soft'),
  white: token('white'),
  shadow: token('shadow-ink'),
  placeholder: token('placeholder'),
  font: token('font-family'),
});
function previewResize(s: Konva.Rect, g: Konva.Group, scaleContent: boolean) {
  const origin = s.getAbsolutePosition();
  s.position({ x: 0, y: 0 });
  g.setAbsolutePosition(origin);
  if (s.rotation()) {
    g.rotation(g.rotation() + s.rotation());
    s.rotation(0);
  }
  // Notes reflow their Markdown at the new width; only media should stretch its pixels.
  if (!scaleContent) return;
  for (const child of g.getChildren()) {
    if (child === s) continue;
    if (child.name() === 'caption') child.y(s.height() * s.scaleY() + 8);
    else child.scale(s.scale());
  }
}
export function finishResize(id: string, t: Tile, s: Konva.Rect, g: Konva.Group, trace?: DragTrace) {
  const note = t.kind === 'note';
  const rawW = s.width() * s.scaleX(),
    rawH = s.height() * s.scaleY();
  const x = g.x(),
    y = g.y();
  // A click on an anchor must not freeze an automatically measured note's height.
  if (
    note &&
    Math.abs(rawW - t.w) < 1e-6 &&
    Math.abs(rawH - t.h) < 1e-6 &&
    Math.abs(x - t.x) < 1e-6 &&
    Math.abs(y - t.y) < 1e-6
  ) {
    trace?.end('大小沒有改變');
    return;
  }
  const w = Math.max(note ? noteLimits.minWidth : 8, rawW),
    h = Math.max(note ? noteLimits.minHeight : 8, rawH);
  s.size({ width: w, height: h });
  g.getChildren().forEach((c) => {
    if (c.name() !== 'caption') c.scale({ x: 1, y: 1 });
  });
  run(async () =>
    observeInput(async () => {
      await patch(id, t.id, {
        x,
        y,
        w,
        h,
        ...(t.kind === 'image' &&
          g.rotation?.() !== undefined &&
          g.rotation() !== t.rotation && { rotation: g.rotation() }),
        rev: t.rev,
        ...(note && { data_json: { ...t.data_json, note_size: 'fixed' } }),
      });
      if (trace && w === t.w && h === t.h && x === t.x && y === t.y) return '大小沒有改變';
    }, trace?.end),
  );
}
interface TileProps {
  t: Tile;
  id: string;
  scale: number;
  sampling?: boolean;
  quality?: Quality;
  selected: boolean;
  outlined?: boolean;
  movement?: CanvasMovement;
  agents: Agent[];
  badges?: Tile[];
  onScreen?: boolean;
  selectedMark?: boolean;
  operating?: (id: string | null) => void;
  snap?: CanvasSnap;
  captureImage?: CanvasImageSource | null;
  activePage?: boolean;
  flash?: boolean;
  mediaVisible?: boolean;
  animateMedia?: boolean;
  layers?: ImageLayer[];
  captureLayers?: Map<string, HTMLImageElement>;
  strokes?: Stroke[];
  draft?: StrokeData;
  inking?: boolean;
}
export const TileNode = memo(function TileNode({
  t,
  id,
  scale,
  selected,
  sampling = false,
  quality = resolution(t.w, scale, devicePixelRatio, selected),
  outlined,
  movement,
  captureImage,
  activePage = false,
  flash = false,
  mediaVisible = false,
  animateMedia = false,
  captureLayers,
  layers,
  agents,
  badges,
  onScreen,
  selectedMark,
  operating,
  snap,
  strokes,
  draft,
  inking,
  density,
  captureNote,
  measure,
}: TileProps & NotePictureProps) {
  const [noteResize, setNoteResize] = useState<Pick<Tile, 'w' | 'h'> | null>(null);
  const contentTile = noteResize ? { ...t, ...noteResize, data_json: { ...t.data_json, note_size: 'fixed' } } : t;
  const resizeTrace = useRef<DragTrace>(undefined);
  const group = useRef<Konva.Group>(null),
    shape = useRef<Konva.Rect>(null),
    [palette] = useState(colors);
  const session = useMediaSession();
  const key = mediaKey(t);
  const videoState = tileMedia(t) === 'video' ? session?.state : undefined;
  const timeline = useSyncExternalStore(videoState?.subscribe ?? noSubscribe, () => {
    const video = videoState?.getState().videos.get(key);
    return !!video && (video.playing || selected);
  });
  function syncPosition() {
    const g = group.current,
      s = shape.current;
    if (!g || !s || !session || captureImage !== undefined) return;
    session.position(t.id, {
      x: g.x(),
      y: g.y(),
      w: s.width() * s.scaleX(),
      h: s.height() * s.scaleY(),
      rotation: g.rotation(),
    });
  }
  useEffect(() => {
    if (!session || captureImage !== undefined) return;
    session.position(t.id);
    return () => session.position(t.id);
  }, [captureImage, session, t.id, t.rev, t.x, t.y, t.w, t.h, t.rotation]);
  const noteAgent = t.kind === 'note' && actorAgent(t.owner, agents);
  const noteColor = noteAgent && AGENT_COLORS[noteAgent.kind];
  const opacity = opacityOf(t);
  const flipCaption = useCanvasInspect((s) => s.flipX && captureImage === undefined);
  const transparent = sampling || cutout(t);
  const cached =
    !transparent &&
    captureImage === undefined &&
    Math.max(t.w, t.h) * scale * devicePixelRatio <= 128 &&
    !selected &&
    opacity === 1 &&
    !strokes?.length &&
    !layers?.length &&
    t.kind === 'image' &&
    t.current_version &&
    isRaster(t);
  const dragBlock =
    !movement || captureImage !== undefined
      ? '這個物件目前不能移動'
      : t.locked
        ? '選中的物件被鎖住'
        : inking
          ? '正在使用畫筆'
          : activePage
            ? '正在操作網頁或文件卡'
            : undefined;
  return (
    <>
      <Group
        ref={group}
        id={t.id}
        name="tile"
        x={t.x}
        y={t.y}
        rotation={t.rotation}
        opacity={opacity}
        draggable={!dragBlock}
        dragBlock={dragBlock}
        dragDistance={clickDistance}
        dragBoundFunc={
          movement &&
          ((at, e) => {
            const view = useSpace.getState().view;
            const box = movement.update(t.id, world(at, view), e);
            return { x: box.x * view.scale + view.x, y: box.y * view.scale + view.y };
          })
        }
        onDragMove={syncPosition}
        onDragStart={(e) => {
          e.cancelBubble = true;
          if (!movement?.begin(t, undefined, e.evt)) e.target.stopDrag();
        }}
        onDragEnd={(e) => {
          e.cancelBubble = true;
          if (e.evt?.type === 'touchcancel') movement?.cancel(t.id);
          else movement?.end(t.id);
          // Restore the last rendered position. The movement preview owns positions while saving.
          e.target.position(t);
          syncPosition();
        }}
      >
        <Rect
          ref={shape}
          {...tileBackdrop(
            t,
            transparent ? 'transparent' : palette.placeholder,
            palette.shadow,
            noteColor || undefined,
          )}
          // RasterCard already includes the shadow. Konva still paints it at opacity zero.
          shadowEnabled={!transparent && !cached}
          opacity={cached ? 0 : 1}
          onTransformStart={(e) => {
            if (inputDebugEnabled)
              resizeTrace.current = dragTrace(
                traceMouse('resizeItem', 'drag', e.evt instanceof MouseEvent ? e.evt : undefined),
              );
            resizeTrace.current?.start();
            operating?.(t.id);
          }}
          onTransform={() => {
            const s = shape.current!;
            previewResize(s, group.current!, t.kind !== 'note');
            if (t.kind === 'note') setNoteResize({ w: s.width() * s.scaleX(), h: s.height() * s.scaleY() });
            syncPosition();
          }}
          onTransformEnd={() => {
            operating?.(null);
            if (t.kind === 'note') setNoteResize(null);
            finishResize(id, t, shape.current!, group.current!, resizeTrace.current);
            resizeTrace.current = undefined;
          }}
        />
        {(t as RenderTile).stackOnlyHit ? (
          strokes?.length || draft ? (
            <Strokes t={t} strokes={strokes} draft={draft} font={palette.font} sampling={sampling} />
          ) : null
        ) : cached ? (
          <RasterCard {...{ id, t, quality, scale, flipCaption }} {...palette} />
        ) : (
          <TileContent
            sampling={sampling}
            flipCaption={flipCaption}
            t={contentTile}
            picture={
              <MediaPicture
                {...{ id, t, quality, scale, captureImage, sampling }}
                visible={mediaVisible}
                animated={animateMedia}
              />
            }
            {...{ id, layers, captureLayers, quality }}
            strokes={strokes}
            draft={draft}
            noteAgent={noteAgent || undefined}
            {...{ density, captureNote, measure }}
            font={palette.font}
            soft={palette.soft}
            captionOffset={timeline ? 40 / scale : 0}
          />
        )}
        {!sampling && flash && <MediaFlash t={t} />}
        {!sampling && badges?.length ? (
          <AgentBadge
            id={id}
            t={contentTile}
            marks={badges}
            agents={agents}
            selected={selected || !!selectedMark}
            visible={!!onScreen}
            scale={scale}
          />
        ) : null}
        {!sampling && outlined && !selected && !activePage && opacity === 1 && (
          <SelectionOutline t={t} accent={palette.accent} />
        )}
      </Group>
      {session && captureImage === undefined && <MediaControls {...{ session, t, group, inking }} />}
      {!sampling && (selected || (outlined && opacity !== 1)) && !activePage && (
        <Selection
          shape={shape}
          t={t}
          scale={scale}
          accent={palette.accent}
          white={palette.white}
          snap={selected ? snap : undefined}
          handles={selected}
          rotateEnabled={!!(t as RenderTile).stackOnlyHit}
        />
      )}
    </>
  );
});
