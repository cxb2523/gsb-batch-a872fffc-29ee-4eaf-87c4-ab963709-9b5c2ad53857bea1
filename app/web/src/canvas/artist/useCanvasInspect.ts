import { create } from 'zustand';
import { useLayoutEffect, type RefObject } from 'react';
import type Konva from 'konva';
import type { Point, View } from '../geometry';

export const useCanvasInspect = create<{
  grayscale: boolean;
  flipX: boolean;
  toggleGrayscale(): void;
  toggleFlipX(): void;
  reset(): void;
}>((set) => ({
  grayscale: false,
  flipX: false,
  toggleGrayscale: () => set((s) => ({ grayscale: !s.grayscale })),
  toggleFlipX: () => set((s) => ({ flipX: !s.flipX })),
  reset: () => set({ grayscale: false, flipX: false }),
}));

// The viewport, Konva nodes (including Transformer) and saved captures always use
// original artwork coordinates. Reflection is its own inverse at the display boundary.
export function reflect(p: Point): Point {
  return useCanvasInspect.getState().flipX ? { ...p, x: window.innerWidth - p.x } : p;
}
export const artworkPoint = (e: { clientX: number; clientY: number }) => reflect({ x: e.clientX, y: e.clientY });
export function useDisplayView(view: View, width: number): View {
  return useCanvasInspect((s) => s.flipX) ? { ...view, mirrorWidth: width } : view;
}
export function useInspectStage(ref: RefObject<Konva.Stage | null>) {
  const { flipX, grayscale } = useCanvasInspect();
  useLayoutEffect(() => {
    const stage = ref.current;
    if (!stage || !flipX) return;
    // Konva measures a CSS-scaled element using its *unsigned* DOMRect. Supply the
    // signed client-to-stage transform here, at the same boundary for mouse, touch,
    // wheel, window drag events and transformer anchors. Never modify capture stages.
    const measure = stage._getContentPosition;
    stage._getContentPosition = function () {
      const p = measure.call(this);
      return { ...p, left: p.left + this.width() * p.scaleX, scaleX: -p.scaleX };
    };
    return () => {
      stage._getContentPosition = measure;
    };
  }, [ref, flipX]);
  return { filter: grayscale ? 'grayscale(1)' : undefined, transform: flipX ? 'scaleX(-1)' : undefined };
}
