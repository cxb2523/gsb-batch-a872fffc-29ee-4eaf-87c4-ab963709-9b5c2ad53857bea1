import { useEffect } from 'react';
import { isArea, isPan } from '../input/actions';
import { fixedOutsideClick, outsideClick, pointerBinding, trackPointer } from '../input/match';
import { useComments } from './state';

export function useOutsideComments() {
  useEffect(() => {
    let start:
      | {
          track: ReturnType<typeof trackPointer>;
          longPress: boolean;
          composer: boolean;
          thread: boolean;
          threadSelector: string;
        }
      | undefined;
    const cancel = () => {
      start = undefined;
    };
    const inside = (el: Element | null, selector: string) => !!el?.closest(selector);
    const overlays =
      '.model-menu,.model-effort-menu,.transfer-backdrop,[data-compare-trigger],.psd-layer-panel,.psd-context-menu,.overlap-layer-panel,.overlap-context-menu';
    const composerSelector = `.composer,${overlays}`;
    const down = (e: PointerEvent) => {
      if (!e.isPrimary) return;
      cancel();
      const el = e.target instanceof Element ? e.target : null;
      const onSurface = inside(el, '.surface') && !inside(el, '[data-media-overlay]');
      const click = onSurface ? outsideClick(e) : fixedOutsideClick(e);
      if (!click) return;
      const drag = onSurface ? pointerBinding(e, 'blank', 'drag') : null;
      if (drag?.binding.hold && isPan(drag.id)) return;
      const threadSelector = `.thread-card,.permission-card,${overlays}${click === 'primary' ? ',.comment-bubble' : ''}`;
      start = {
        track: trackPointer(e),
        longPress: isArea(drag?.id ?? null),
        composer: !inside(el, composerSelector),
        thread: !inside(el, threadSelector),
        threadSelector,
      };
    };
    const move = (e: PointerEvent) => start?.track.move(e);
    const up = (e: PointerEvent) => {
      if (!start || !e.isPrimary) return;
      const { composer, thread, track, longPress, threadSelector } = start;
      cancel();
      if (track.release(e, longPress) !== 'click') return;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const s = useComments.getState();
      if (composer && s.draft && !s.picking && !s.hidden && !inside(el, composerSelector))
        useComments.setState({ hidden: true, menu: false, modelMenu: null });
      if (thread && s.threadId && !inside(el, threadSelector))
        useComments.setState({
          threadId: null,
          detail: null,
          ...(s.modelMenu === `thread:${s.threadId}` ? { modelMenu: null } : {}),
        });
    };
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    window.addEventListener('pointerdown', down, options);
    window.addEventListener('pointermove', move, options);
    window.addEventListener('pointerup', up, options);
    window.addEventListener('pointercancel', cancel, options);
    window.addEventListener('wheel', cancel, options);
    window.addEventListener('blur', cancel, { signal: controller.signal });
    return () => controller.abort();
  }, []);
}
