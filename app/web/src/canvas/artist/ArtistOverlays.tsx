import { useEffect, useLayoutEffect, type RefObject } from 'react';
import type Konva from 'konva';
import type { Scene } from '../geometry';
import type { Size } from '../../comments/model';
import { useSpace } from '../../api/workspace';
import { CanvasInspectBanner } from './CanvasInspectBanner';
import { CropOverlay } from './CropOverlay';
import { Eyedropper } from './Eyedropper';
import { SoftMaskToolbar } from './SoftMaskToolbar';
import { SpotlightSearch } from './SpotlightSearch';
import { canCrop, closeSwatchTray, finishTool, resetArtist, toggleTool, useArtistTools } from './useArtistTools';
import { useCanvasInspect } from './useCanvasInspect';
import './artist.css';

function isEditableTarget(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}

export function ArtistOverlays({
  scene,
  size,
  stage,
}: {
  scene: Scene;
  size: Size;
  stage: RefObject<Konva.Stage | null>;
}) {
  const tool = useArtistTools((s) => s.tool),
    trayVisible = useArtistTools((s) => s.trayOpen && (s.tool?.kind === 'eye' || s.colors.length > 0)),
    work = scene.work.id,
    selected = useSpace((s) => s.selected);
  const t = tool && 'id' in tool && tool.id === selected ? scene.items.find((t) => t.id === selected) : undefined;
  useLayoutEffect(
    () => () => {
      resetArtist();
      useCanvasInspect.getState().reset();
    },
    [work],
  );
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.repeat || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (isEditableTarget(e.target) || document.querySelector('dialog:modal, [role="dialog"][aria-modal="true"]'))
        return;
      if (e.altKey && (e.code === 'KeyG' || e.code === 'KeyH')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.code === 'KeyG') useCanvasInspect.getState().toggleGrayscale();
        else useCanvasInspect.getState().toggleFlipX();
        return;
      }
      if (!e.altKey && e.code === 'KeyI') {
        e.preventDefault();
        e.stopImmediatePropagation();
        toggleTool({ kind: 'eye' });
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);
  useEffect(() => {
    if (tool && 'id' in tool && (!t || (tool.kind === 'mask' ? t.locked || !t.current_version : !canCrop(t)))) {
      finishTool();
      return;
    }
    const handlesTool = !!tool && tool.kind !== 'search';
    if (!handlesTool && !trayVisible) return;
    const key = (e: KeyboardEvent) => {
      if (
        e.key !== 'Escape' ||
        e.isComposing ||
        document.querySelector('dialog:modal, [role="dialog"][aria-modal="true"]')
      )
        return;
      if (!handlesTool && isEditableTarget(e.target)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (handlesTool) finishTool();
      else closeSwatchTray();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [tool, t, trayVisible]);
  return (
    <>
      <CanvasInspectBanner />
      {tool?.kind === 'mask' && t && <SoftMaskToolbar key={t.id} {...{ t, work }} />}
      {tool?.kind === 'crop' && t && <CropOverlay key={t.id} {...{ t, work, size }} />}
      <Eyedropper {...{ stage, work }} />
      <SpotlightSearch scene={scene} />
    </>
  );
}
