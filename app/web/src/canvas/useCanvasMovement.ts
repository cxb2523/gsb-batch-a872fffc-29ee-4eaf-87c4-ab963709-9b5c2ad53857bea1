import { useEffect, useRef, useState } from 'react';
import { dragTrace, observeInput, traceMouse, type DragTrace } from '../input/trace';
import type { MouseInput } from '../input/match';
import { patch, run, useSpace } from '../api/workspace';
import { moveSelection } from './groupActions';
import { dropTarget, itemTree, outerFrame, selectionRoots } from './groupGeometry';
import { type Point, type Tile } from './geometry';
import type { CanvasSnap } from './useCanvasSnap';

type Drag = {
  trace?: DragTrace;
  driver: Tile;
  roots: Tile[];
  translated: Tile[];
  tree: ReturnType<typeof itemTree<Tile>>;
  items: Tile[];
  frame: NonNullable<ReturnType<typeof outerFrame>>;
  preview: Map<string, Point>;
  at: Point;
  target: string | null;
};
const empty: ReadonlyMap<string, Point> = new Map();
export function useCanvasMovement(work: string, snap: CanvasSnap, operating: (ids: string | string[] | null) => void) {
  const current = useRef<Drag>(undefined);
  const [positions, setPositions] = useState(empty);
  const [target, setTarget] = useState<string | null>(null);
  const [movement] = useState(() => {
    function cancel(id?: string) {
      if (id && current.current?.driver.id !== id) return;
      current.current?.trace?.end('操作已取消');
      current.current = undefined;
      snap.end(id);
      setPositions(empty);
      setTarget(null);
      operating(null);
    }
    return {
      begin(
        driver: Tile,
        handle?: { kind: 'groupName'; refreshSnap: (e: MouseEvent) => void },
        event?: Partial<MouseInput>,
        triedReporting?: boolean,
      ) {
        const { scene, multi } = useSpace.getState();
        const result = triedReporting ? undefined : traceMouse('moveItem', 'drag', event);
        const blocked = (reason: string) => {
          result?.(reason);
          return false;
        };
        if (scene?.work.id !== work) return blocked('已切換作品');
        if (current.current) return blocked('另一個拖動還在進行');
        if ((driver.kind === 'group') !== (handle?.kind === 'groupName')) return blocked('必須拖組名才能移動群組');
        const tree = itemTree(scene.items);
        // Group outlines also cover descendants, but only explicitly multi-selected items move as a batch.
        const batch = multi.includes(driver.id) ? selectionRoots(scene.items, multi) : [];
        const roots = batch.some((t) => t.id === driver.id) ? batch : [driver];
        const translated = roots.flatMap((t) => [
          t,
          ...(t.kind === 'group'
            ? tree.descendants(t, (r) => r.kind !== 'stroke').filter((r) => r.kind !== 'stroke')
            : []),
        ]);
        if (translated.some((t) => t.locked)) return blocked('選取中有被鎖住的物件');
        const trace = dragTrace(triedReporting ? traceMouse('moveItem', 'drag', event) : result);
        trace?.start();
        current.current = {
          trace,
          driver,
          roots,
          translated,
          tree,
          items: scene.items,
          frame: roots.length > 1 ? outerFrame(roots)! : driver,
          preview: new Map(),
          at: driver,
          target: driver.parent_id,
        };
        snap.begin(driver.id, new Set(translated.map((t) => t.id)), handle?.refreshSnap);
        operating(roots.map((t) => t.id));
        return true;
      },
      update(id: string, proposed: Point, e: MouseEvent | TouchEvent) {
        const drag = current.current;
        if (!drag || drag.driver.id !== id) return proposed;
        const { driver, roots, translated, frame } = drag;
        const shift = { x: frame.x - driver.x, y: frame.y - driver.y };
        const box = snap.apply(
          id,
          {
            ...frame,
            x: proposed.x + shift.x,
            y: proposed.y + shift.y,
            rotation: roots.length > 1 ? 0 : driver.rotation,
          },
          e,
        );
        const at = { x: box.x - shift.x, y: box.y - shift.y };
        const dx = at.x - driver.x,
          dy = at.y - driver.y;
        drag.at = at;
        if (roots.length > 1 || driver.kind === 'group') {
          drag.preview = new Map(translated.map((t) => [t.id, { x: t.x + dx, y: t.y + dy }]));
          setPositions(drag.preview);
        }
        if (roots.length === 1) {
          drag.target = dropTarget(driver, at, drag.items, drag.tree);
          setTarget(drag.target === driver.parent_id ? null : drag.target);
        }
        return at;
      },
      end(id: string) {
        const drag = current.current;
        if (!drag || drag.driver.id !== id) return;
        const { driver, at, roots, target } = drag;
        current.current = undefined;
        snap.end(id);
        setTarget(null);
        operating(null);
        if (at.x === driver.x && at.y === driver.y) {
          drag.trace?.end('位置沒有改變');
          setPositions(empty);
          return;
        }
        const preview = drag.preview.size ? drag.preview : new Map([[id, at]]);
        setPositions(preview);
        run(async () =>
          observeInput(async () => {
            try {
              if (roots.length > 1) {
                await moveSelection(
                  work,
                  roots.map((t) => ({ item_id: t.id, rev: t.rev, ...preview.get(t.id)! })),
                );
              } else
                await patch(work, id, {
                  ...at,
                  rev: driver.rev,
                  ...(target !== driver.parent_id && { parent_id: target }),
                });
            } finally {
              setPositions((p) => (p === preview ? empty : p));
            }
          }, drag.trace?.end),
        );
      },
      cancel,
    };
  });
  useEffect(() => {
    const blur = () => movement.cancel();
    window.addEventListener('blur', blur);
    return () => window.removeEventListener('blur', blur);
  }, [movement]);
  return { movement, positions, target };
}
export type CanvasMovement = ReturnType<typeof useCanvasMovement>['movement'];
