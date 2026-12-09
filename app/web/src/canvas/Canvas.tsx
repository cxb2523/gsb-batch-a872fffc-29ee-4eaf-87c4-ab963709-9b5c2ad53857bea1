import { useMaskDrafts } from './artist/maskQueue';
import { useShallow } from 'zustand/react/shallow';
import { ArtistOverlays } from './artist/ArtistOverlays';
import { useInspectStage, useDisplayView } from './artist/useCanvasInspect';
import { useArtistTools } from './artist/useArtistTools';
import { useBackgroundDraft } from '../api/background';
import { OverlapLayerPanel } from './OverlapLayerPanel';
import { noPreview, overlapIndex, overlapProjection, type OverlapPreview } from './overlapLayers';
import { useStore } from 'zustand';
import { LayerPanel } from './LayerPanel';
import { PsdLayerPanel } from './psd/PsdLayerPanel';
import { CanvasTiles } from './CanvasTiles';
import { usePresence } from './usePresence';
import { CanvasGroupFrames, GroupNames, SelectionToolbar, Marquee } from './CanvasGroups';
import { useArrangePreview } from './useArrangePreview';
import { useCanvasMovement } from './useCanvasMovement';
import { itemTree } from './groupGeometry';
import { useAgentView } from '../api/agentView';
import { useCallback, useEffect, useMemo, useState, type ComponentProps, type ReactNode } from 'react';
import { useNotePreview } from './NoteFontField';
import type { NoteMeasure, NoteMeasurements } from './noteLayout';
import { MediaContext, MediaSession, tileMedia } from './media/session';
import { MediaOverlay } from './media/MediaOverlay';
import Konva from 'konva';
import { Stage, Layer } from 'react-konva';
import { useSpace } from '../api/workspace';
import { DotGrid } from './DotGrid';
import { SnapGuides } from './SnapGuides';
import { useCanvasSnap } from './useCanvasSnap';
import { type Scene, type Tile, type View } from './geometry';
import { PenProvider, usePen } from './pen/settings';
import { arrangeDrawing, type Drawing } from './pen/drawing';
import { usePenGesture } from './pen/usePenGesture';
import { textBox } from './pen/textStyle';
import { naturalSize, screenPoint } from './pen/geometry';
import { useCanvasPointer, bindCanvasWheel } from './pointer';
import { isPanHeld } from './shortcuts';
import type { InputBinding } from '@sakkan/shared';
import { platformOf, type Platform } from '../input/actions';
import { label } from '../input/match';
import { useInputs } from '../input/store';
import { useSurface } from './useSurface';
import { Composer } from '../comments/Composer';
import { ThreadList } from '../comments/ThreadList';
import { useThreadList } from '../comments/useThreadList';
import { Bubbles } from '../comments/Bubbles';
import { PermissionAlert } from '../comments/PermissionAlert';
import { AgentCursors } from './AgentCursors';
import type { Size } from '../comments/model';
import '../comments/comments.css';
import '../comments/permissions.css';

// Item movement and transform handles are fixed to the primary button.
Konva.dragButtons = [0];

type Pen = ReturnType<typeof usePenGesture>;
function TextInput({ pen, t, view }: { pen: Pen; t?: Tile; view: View }) {
  if (!pen.label || !t || t.id !== pen.label.tile.id) return null;
  const at = screenPoint(pen.label.point, t, view);
  const size = naturalSize(t),
    sx = (t.w / size.width) * view.scale,
    sy = (t.h / size.height) * view.scale;
  return (
    <input
      key={`${pen.label.point.x}:${pen.label.point.y}`}
      autoFocus
      aria-label="標註文字"
      className="pen-input"
      style={{
        left: at.x,
        top: at.y,
        color: pen.label.color,
        background: pen.label.background ?? 'transparent',
        fontSize: pen.label.fontSize,
        padding: pen.label.background ? `${textBox.y}em ${textBox.x}em` : 0,
        borderRadius: `${textBox.radius}em`,
        transformOrigin: 'top left',
        transform: `rotate(${t.rotation}deg) scale(${sx},${sy})`,
      }}
      onBlur={pen.cancel}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          pen.commitText(e.currentTarget.value);
        }
      }}
    />
  );
}
function Overlays({
  scene,
  drawing,
  pen,
  t,
  size,
}: {
  scene: Scene;
  drawing: Drawing;
  pen: Pen;
  t?: Tile;
  size: Size;
}) {
  const view = useDisplayView(
    useSpace((s) => s.view),
    size.width,
  );
  const tiles = useMemo(() => new Map(drawing.tiles.map((t) => [t.id, t])), [drawing.tiles]);
  return (
    <>
      <TextInput pen={pen} t={t} view={view} />
      <Bubbles scene={scene} view={view} size={size} tiles={tiles} />
      <AgentCursors scene={scene} view={view} tiles={tiles} />
      <Composer scene={scene} drawing={drawing} t={t} view={view} size={size} />
      <PermissionAlert scene={scene} view={view} size={size} />
    </>
  );
}
function AtView({ children, displayWidth }: { children: (view: View) => ReactNode; displayWidth?: number }) {
  const view = useSpace((s) => s.view),
    display = useDisplayView(view, displayWidth ?? 0);
  return children(displayWidth === undefined ? view : display);
}
type ArtworkProps = Omit<ComponentProps<typeof CanvasTiles>, 'view'> & {
  groups: Tile[];
  target: string | null;
  marquee: ComponentProps<typeof Marquee>['state'];
};
function Artwork({ groups, target, marquee, ...tiles }: ArtworkProps) {
  // Subscribe inside the Konva root so viewport updates don't reconcile the Stage and Surface.
  const view = useSpace((s) => s.view);
  return (
    <>
      <Layer>
        {!tiles.sampling && <CanvasGroupFrames groups={groups} view={view} ids={tiles.outlines} target={target} />}
        <CanvasTiles {...tiles} view={view} />
      </Layer>
      <SnapGuides marks={tiles.snap.marks} view={view} />
      <Marquee state={marquee} view={view} />
    </>
  );
}
function useSurfaceDrawing(scene: Scene, size: Size, setOperating: (ids: string | string[] | null) => void) {
  const id = scene.work.id;
  const selected = useSpace((s) => s.selected),
    multi = useSpace((s) => s.multi);
  const { show } = usePen();
  const showNotes = useAgentView((s) => s.hiddenWork !== id);
  const [preview, setPreview] = useState<{ id: string; opacity: number } | null>(null);
  const notePreview = useNotePreview((s) => s.draft);
  const [noteMeasurements, setNoteMeasurements] = useState<NoteMeasurements>(() => new Map());
  const measureNote = useCallback<NoteMeasure>((id, key, height) => {
    setNoteMeasurements((previous) => {
      const entry = previous.get(id);
      if (entry?.key === key && entry.height === height) return previous;
      return new Map(previous).set(id, { key, height });
    });
  }, []);
  const drawing = useMemo(
    () =>
      arrangeDrawing(
        notePreview
          ? scene.items.map((t) =>
              t.id === notePreview.id ? { ...t, data_json: { ...t.data_json, font_size: notePreview.size } } : t,
            )
          : scene.items,
        show,
        scene.agents,
        showNotes,
        preview
          ? scene.layers.map((l) => (l.id === preview.id ? { ...l, opacity: preview.opacity } : l))
          : scene.layers,
        noteMeasurements,
      ),
    [scene.items, show, scene.agents, showNotes, scene.layers, preview, noteMeasurements, notePreview],
  );
  const snap = useCanvasSnap(drawing.tiles, size);
  const { movement, positions, target } = useCanvasMovement(id, snap, setOperating);
  const arranged = useArrangePreview(id);
  const position = (t: Tile) => (positions.has(t.id) ? { ...t, ...positions.get(t.id)! } : (arranged?.(t) ?? t));
  const hasPreview = positions.size > 0 || !!arranged;
  const rendered = useMemo(() => {
    if (!hasPreview) return drawing;
    const tiles = drawing.tiles.map(position);
    return tiles.some((t, i) => t !== drawing.tiles[i]) ? { ...drawing, tiles } : drawing;
  }, [drawing, positions, arranged]);
  const tree = useMemo(() => itemTree(scene.items), [scene.items]);
  const ids = useMemo(() => {
    const select = selected ? [selected] : multi;
    const outlines = new Set(select);
    for (const id of select) {
      const row = tree.index.get(id);
      if (row?.kind === 'group') for (const t of tree.descendants(row)) outlines.add(t.id);
    }
    return outlines;
  }, [tree, selected, multi]);
  const groups = hasPreview ? drawing.groups.map(position) : drawing.groups;
  const selection = multi.flatMap((id) => {
    const item = tree.index.get(id);
    return item ? [position(item)] : [];
  });
  return { drawing, rendered, groups, ids, selection, selected, target, snap, movement, measureNote, setPreview };
}
function useCanvasOverlap(scene: Scene, media: MediaSession) {
  const positions = useStore(media.state, (s) => s.positions);
  const stable = useMemo(() => overlapIndex(scene.items), [scene.items]);
  const overlaps = useMemo(
    () => (positions.size ? overlapIndex(scene.items, positions) : stable),
    [scene.items, positions, stable],
  );
  const [pin, setPin] = useState<string | null>(null);
  const focus = useSpace((s) => s.selected),
    multi = useSpace((s) => s.multi);
  const multiIds = useMemo(() => (focus ? [focus] : multi), [focus, multi]);
  const cluster = useMemo(() => {
    if (focus) {
      const item = scene.items.find((t) => t.id === focus);
      return item && tileMedia(item) === 'psd' ? undefined : overlaps.byId.get(pin ?? focus);
    }
    if (pin) return overlaps.byId.get(pin);
    const candidate = overlaps.byId.get(multi[0]);
    if (!candidate) return;
    const selectable = new Set(candidate.layers.filter((t) => tileMedia(t) !== 'psd').map((t) => t.id));
    return multi.every((id) => selectable.has(id)) ? candidate : undefined;
  }, [focus, multi, pin, overlaps, scene.items]);
  useEffect(() => {
    if (pin && !overlaps.byId.has(pin)) setPin(null);
  }, [pin, overlaps]);
  const [local, setLocal] = useState<OverlapPreview>(noPreview);
  const maskItemId = useArtistTools((s) => (s.tool?.kind === 'mask' ? s.tool.id : undefined));
  const pendingMasks = useMaskDrafts(useShallow((m) => [...m.keys()]));
  const displayScene = useMemo(
    () =>
      overlapProjection(
        scene,
        stable,
        cluster,
        local,
        new Set(maskItemId ? [maskItemId, ...pendingMasks] : pendingMasks),
      ),
    [scene, stable, local, cluster, maskItemId, pendingMasks],
  );
  return { cluster, multiIds, pin, setPin, local, setLocal, displayScene };
}
function CanvasLayers({
  scene,
  size,
  selected,
  tile,
  drawing,
  setPreview,
  overlap,
}: {
  scene: Scene;
  size: Size;
  selected: string | null;
  tile?: Tile;
  drawing: Drawing;
  setPreview: ComponentProps<typeof LayerPanel>['preview'];
  overlap: ReturnType<typeof useCanvasOverlap>;
}) {
  const [psdPin, setPsdPin] = useState<string | null>(null);
  const { cluster, pin, setPin, local, setLocal } = overlap;
  if (cluster && !psdPin)
    return (
      <OverlapLayerPanel
        workId={scene.work.id}
        cluster={cluster}
        size={size}
        selectedIds={overlap.multiIds}
        pinned={!!pin}
        pin={() => setPin(pin ? null : (selected ?? cluster.layers[0].id))}
        preview={local}
        setPreview={setLocal}
      />
    );
  return (
    <>
      <LayerPanel
        scene={scene}
        t={tile}
        layers={selected ? drawing.stacks.get(selected) : undefined}
        size={size}
        preview={setPreview}
      />
      <PsdLayerPanel
        pinId={psdPin}
        setPin={setPsdPin}
        workId={scene.work.id}
        selected={selected}
        tiles={scene.items}
        size={size}
      />
    </>
  );
}
function Surface({ scene }: { scene: Scene }) {
  const id = scene.work.id,
    surface = useSurface(id),
    { size, stage } = surface;
  const inspectStyle = useInspectStage(stage);
  const tool = useArtistTools((s) => s.tool);
  const editing = tool?.kind === 'mask' || tool?.kind === 'crop' || tool?.kind === 'eye';
  const [media] = useState(() => new MediaSession());
  const overlap = useCanvasOverlap(scene, media);
  const [operating, setOperating] = useState<string | string[] | null>(null);
  const { drawing, rendered, groups, ids, selection, selected, target, snap, movement, measureNote, setPreview } =
    useSurfaceDrawing(overlap.displayScene, size, setOperating);
  const tile = scene.items.find((t) => t.id === selected && t.kind !== 'group'),
    pen = usePenGesture(id, tile);
  usePresence(id, scene.items, operating, pen.drawingId, rendered.tiles, groups, size);
  const setting = useBackgroundDraft((s) => (s.draft?.id === id ? s.draft.setting : scene.work.background_json));
  const panHeld = useInputs(isPanHeld),
    commentBinding = useInputs((s) => s.bindings.comment[0]);
  const fading = useSpace((s) => s.fading);
  const list = useThreadList();
  useEffect(() => (stage.current ? bindCanvasWheel(stage.current) : undefined), [stage]);
  const closeMedia = useCallback(() => media.closePage(), [media]);
  const pointer = useCanvasPointer(id, drawing.tiles, surface, list.show, closeMedia, drawing.groups);
  return (
    <MediaContext.Provider value={media}>
      <div
        className={
          'surface ' +
          (fading ? 'fading ' : '') +
          (panHeld ? 'space-pan ' : '') +
          (surface.dragging ? 'dragging' : !panHeld && pen.active ? 'inking' : '')
        }
        onPointerDownCapture={(e) => {
          // The portaled model picker is outside the canvas DOM but inside its React tree.
          if (!e.currentTarget.contains(e.target as Node)) return;
          pointer.down(e, () => pen.down(e, stage.current));
        }}
        onPointerMove={(e) => {
          if (!pointer.move(e)) pen.move(e);
        }}
        onPointerUp={(e) => {
          pointer.up(e);
          pen.up(e);
        }}
        onLostPointerCapture={(e) => pointer.cancel(e.pointerId)}
        onPointerCancel={(e) => {
          movement.cancel();
          snap.end();
          setOperating(null);
          pointer.cancel(e.pointerId);
          pen.cancel();
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDrop={surface.drop}
      >
        <AtView displayWidth={size.width}>{(view) => <DotGrid view={view} setting={setting} />}</AtView>
        <div className="artist-artwork" style={inspectStyle}>
          <Stage {...size} ref={stage}>
            <Artwork
              {...{ id, size, selected, snap, movement, measureNote, groups, target }}
              sampling={tool?.kind === 'eye'}
              marquee={pointer.marquee}
              drawing={rendered}
              outlines={ids}
              operating={setOperating}
              draft={pen.draft}
              inking={!!pen.active}
            />
          </Stage>
        </div>
        <AtView displayWidth={size.width}>
          {(view) => (
            <>
              <GroupNames groups={groups} {...{ scene, view, size, movement, closeMedia, ids }} />
              <SelectionToolbar scene={scene} view={view} items={selection} />
              <MediaOverlay {...{ id, view, selected }} tiles={rendered.tiles} session={media} />
            </>
          )}
        </AtView>
        <EmptyHint hidden={scene.items.length > 0} commentBinding={commentBinding} />
      </div>
      {list.at && <ThreadList scene={scene} at={list.at} size={size} choose={list.choose} close={list.close} />}
      {!editing && <CanvasLayers {...{ scene, size, selected, tile, drawing, setPreview, overlap }} />}
      {!editing && <Overlays scene={scene} drawing={rendered} pen={pen} t={tile} size={size} />}
      <ArtistOverlays {...{ scene, stage, size }} />
    </MediaContext.Provider>
  );
}
export function EmptyHint({
  hidden,
  commentBinding,
  platform = platformOf(),
}: {
  hidden: boolean;
  commentBinding?: InputBinding;
  platform?: Platform;
}) {
  const isMac = platform === 'mac';
  return (
    <div
      className={'empty-hint' + (hidden ? ' invisible' : '')}
      style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, textAlign: 'center' }}
    >
      <span>
        {`把圖片、PSD、網頁或文件拖進來（或 ${isMac ? '⌘V' : 'Ctrl+V'} 貼上）${
          commentBinding ? `，或${label(commentBinding, platform)}跟 agent 說話` : ''
        }`}
      </span>
      <span className="empty-hint-sub" style={{ fontSize: 'var(--size-xs)', opacity: 0.72 }}>
        {`兩張圖疊在一起就是活圖層 · 空白處點兩下看對話清單 · ${isMac ? '⌘K' : 'Ctrl+K'} 搜尋畫布 · 按 ? 看快捷鍵`}
      </span>
    </div>
  );
}
export function Canvas({ scene }: { scene: Scene }) {
  return (
    <PenProvider id={scene.work.id}>
      <Surface key={scene.work.id} scene={scene} />
    </PenProvider>
  );
}
