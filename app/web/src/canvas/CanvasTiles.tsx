import { memo, useLayoutEffect, useMemo, useRef, type ComponentProps, type ReactElement } from 'react';
import type Konva from 'konva';
import { Group } from 'react-konva';
import { intersection, type StrokeData } from '@sakkan/shared';
import type { Drawing } from './pen/drawing';
import { resolution, visible, type View } from './geometry';
import { NoteLinks } from './AgentNote';
import { animationSlots } from './media/animated';
import { mediaKey, tileMedia, useMediaSession } from './media/session';
import { useStore } from 'zustand';
import { StackPicture } from './overlapClip';
import type { RenderTile } from './overlapLayers';
import { TileNode } from './TileNode';
import { useNoteDensity } from './NoteMarkdown';
import type { NoteMeasure } from './noteLayout';
import type { Size } from '../comments/model';
import type { CanvasSnap } from './useCanvasSnap';
import type { CanvasMovement } from './useCanvasMovement';
interface Props {
  id: string;
  view: View;
  size: Size;
  drawing: Drawing;
  selected: string | null;
  outlines: ReadonlySet<string>;
  movement: CanvasMovement;
  operating: (id: string | null) => void;
  snap: CanvasSnap;
  draft?: StrokeData;
  sampling: boolean;
  inking: boolean;
  measureNote: NoteMeasure;
}
export const CanvasTiles = memo(function CanvasTiles(props: Props) {
  const session = useMediaSession();
  return session && <Tiles {...props} session={session} />;
});
type TileProps = ComponentProps<typeof TileNode>;
type TileElement = { props: TileProps; element: ReactElement };

function sameProps(a: TileProps, b: TileProps) {
  for (const key in b) {
    const field = key as keyof TileProps;
    if (a[field] !== b[field]) return false;
  }
  return true;
}

function Tiles({
  id,
  view,
  size,
  drawing,
  selected,
  outlines,
  movement,
  operating,
  snap,
  draft,
  inking,
  sampling,
  measureNote,
  session,
}: Props & { session: NonNullable<ReturnType<typeof useMediaSession>> }) {
  const density = useNoteDensity(view.scale);
  const page = useStore(session.state, (s) => s.page?.key);
  const flash = useStore(session.state, (s) => s.flash);
  const onscreen = (t: (typeof drawing.tiles)[number]) => visible(t, view, size.width, size.height, 0);
  const animated = new Set(
    animationSlots(
      drawing.tiles
        .filter((t) => tileMedia(t) === 'animated')
        .map((t) => ({
          id: t.id,
          visible: onscreen(t),
          pixels: Math.max(t.w, t.h) * view.scale,
        })),
    ),
  );
  const rect = {
    x: -view.x / view.scale,
    y: -view.y / view.scale,
    w: size.width / view.scale,
    h: size.height / view.scale,
  };
  const dpr = devicePixelRatio;
  const rasterScale = 2 ** Math.ceil(Math.log2(view.scale * 4)) / 4;
  const group = useRef<Konva.Group>(null);
  const previous = useRef(new Map<string, TileElement>());
  const elements = new Map<string, TileElement>();
  const children = [];
  const margin = view.scale <= 0.25 ? 220 : 50;
  const arranged = useMemo(() => new Map(drawing.tiles.map((t) => [t.id, t])), [drawing.tiles]);
  for (const t of drawing.tiles) {
    if (sampling && !t.current_version) continue;
    const stack = (t as RenderTile).paintStack;
    if (
      stack?.units.some(
        ({ base }) => !base.hidden && visible(arranged.get(base.id) ?? base, view, size.width, size.height, margin),
      )
    )
      children.push(
        <StackPicture
          key={'paint:' + t.id}
          work={id}
          stack={stack}
          scale={rasterScale}
          stacks={drawing.stacks}
          tiles={drawing.tiles}
        />,
      );
    const activePage = !!page && page === mediaKey(t);
    if (!activePage && !visible(t, view, size.width, size.height, margin)) continue;
    const focused = t.id === selected;
    const badges = drawing.badges.get(t.id);
    const kind = tileMedia(t);
    // Only screen-sized controls and live media need the exact zoom on every wheel tick.
    // Ordinary pictures change when their raster size bucket or thumbnail URL changes.
    const scale = focused || badges || kind !== 'image' ? view.scale : rasterScale;
    const props: TileProps = {
      t,
      id,
      scale,
      quality: resolution(t.w, view.scale, dpr, focused),
      density: t.kind === 'note' ? density : undefined,
      measure: t.kind === 'note' ? measureNote : undefined,
      selected: focused,
      sampling,
      outlined: outlines.has(t.id),
      movement,
      agents: drawing.agents,
      operating,
      snap,
      badges,
      activePage,
      flash: flash === t.id,
      mediaVisible: kind !== 'image' && onscreen(t),
      animateMedia: animated.has(t.id),
      selectedMark: badges?.some((m) => m.id === selected),
      onScreen: !!badges && !!intersection(t, rect),
      strokes: drawing.strokes.get(t.id),
      layers: drawing.stacks.get(t.id),
      draft: focused && inking ? draft : undefined,
      inking: focused && inking,
    };
    const old = previous.current.get(t.id);
    const next = old && sameProps(old.props, props) ? old : { props, element: <TileNode key={t.id} {...props} /> };
    elements.set(t.id, next);
    children.push(next.element);
  }
  previous.current = elements;
  useLayoutEffect(() => {
    if (children.length) return;
    // Clearing an emptied layer immediately and re-drawing on the next frame flushes
    // accelerated 2D backings that defer a standalone clearRect until compositor commit.
    const layer = group.current?.getLayer();
    if (!layer) return;
    layer.draw();
    const frame = requestAnimationFrame(() => layer.draw());
    return () => cancelAnimationFrame(frame);
  }, [children.length]);
  return (
    <Group ref={group} x={view.x} y={view.y} scaleX={view.scale} scaleY={view.scale}>
      {!sampling && <NoteLinks tiles={drawing.tiles} agents={drawing.agents} />}
      {children}
    </Group>
  );
}
