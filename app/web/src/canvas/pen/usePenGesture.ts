import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type Konva from 'konva';
import type { StrokeData } from '@sakkan/shared';
import { api } from '../../api/client';
import { run, useSpace } from '../../api/workspace';
import { useComments } from '../../comments/state';
import type { Point, Tile } from '../geometry';
import { appendPoint, imagePoint, naturalSize, simplifyPen } from './geometry';
import { usePen } from './settings';
import { mediaTile } from '../media/session';
import { artworkPoint } from '../artist/useCanvasInspect';
import { fontRatio } from './textStyle';

type Moving = { pointer: number; tile: Tile; data: Exclude<StrokeData, { tool: 'text' }> };
type Label = { tile: Tile; point: Point; color: string; width: number; background: string | null; fontSize: number };
const at = (e: PointerEvent, t: Tile) => imagePoint(artworkPoint(e), t, useSpace.getState().view);
function textData(label: Label, text: string): StrokeData {
  return {
    tool: 'text',
    color: label.color,
    width: label.width,
    points: [label.point.x, label.point.y],
    text: text.trim(),
    background: label.background,
    font_size: fontRatio(label.fontSize, naturalSize(label.tile).height),
  };
}
export function usePenGesture(id: string, tile?: Tile) {
  const { tool, setTool, color, width, show, background, fontSize } = usePen();
  const moving = useRef<Moving | null>(null),
    [draft, setDraft] = useState<Pick<Moving, 'tile' | 'data'>>(),
    [label, setLabel] = useState<Label | null>(null);
  const active = !!tool && show && tile && mediaTile(tile) && !tile.locked && !tile.hidden;
  const cancel = () => {
    moving.current = null;
    setDraft(undefined);
    setLabel(null);
  };
  useEffect(() => {
    cancel();
  }, [tile?.id, active, tool]);
  useEffect(() => {
    setTool(null);
  }, [tile?.id, setTool]);
  useEffect(() => {
    if (!active) return;
    const key = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !e.isComposing &&
        !useComments.getState().menu &&
        (!useComments.getState().draft || useComments.getState().hidden) &&
        !document.querySelector('.work-list,.background-menu')
      ) {
        e.preventDefault();
        cancel();
        setTool(null);
      }
    };
    document.addEventListener('keydown', key, true);
    window.addEventListener('blur', cancel);
    return () => {
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', cancel);
    };
  }, [active, setTool]);
  function save(t: Tile, data: StrokeData) {
    run(() => api('createItem', { params: { id }, body: { parent_id: t.id, kind: 'stroke', data_json: data } }));
  }
  return {
    active,
    draft: draft?.data,
    drawingId: draft?.tile.id ?? label?.tile.id ?? null,
    label,
    cancel,
    down(e: PointerEvent, stage: Konva.Stage | null) {
      if (!active || !tile || !tool || e.button !== 0 || !e.isPrimary || moving.current) return;
      const node = stage?.getIntersection(artworkPoint(e));
      if (node?.findAncestor('.tile', true)?.id() !== tile.id) return;
      e.preventDefault();
      e.stopPropagation();
      const point = at(e, tile);
      if (tool === 'text') {
        setLabel({ tile, point, color, width, background, fontSize });
        return;
      }
      const data = { tool, color, width, points: [point.x, point.y] };
      moving.current = { pointer: e.pointerId, tile, data };
      setDraft({ tile, data });
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    move(e: PointerEvent) {
      const m = moving.current;
      if (!m || m.pointer !== e.pointerId) return false;
      m.data = appendPoint(m.data, at(e, m.tile));
      setDraft({ tile: m.tile, data: m.data });
      return true;
    },
    up(e: PointerEvent) {
      const m = moving.current;
      if (!m || m.pointer !== e.pointerId) return;
      const data = appendPoint(m.data, at(e, m.tile));
      if (data.tool === 'pen') {
        const { width, height } = naturalSize(m.tile);
        data.points = simplifyPen(data.points, width, height);
      }
      cancel();
      if ((data.tool === 'pen' || data.points.length >= 4) && active && m.tile.id === tile?.id) save(m.tile, data);
    },
    commitText(text: string) {
      if (label && active && label.tile.id === tile?.id && text.trim()) save(tile, textData(label, text));
      setLabel(null);
    },
  };
}
