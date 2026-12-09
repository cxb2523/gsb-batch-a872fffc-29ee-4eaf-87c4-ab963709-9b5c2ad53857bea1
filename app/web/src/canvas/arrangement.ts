import { create } from 'zustand';
import { applyItems, flushItemUpdates, useSpace } from '../api/workspace';
import { itemTree } from './groupGeometry';
import type { Tile } from './geometry';

export const arrangeDuration = 200;
type Arrangement = { work: string; from: Map<string, Tile>; started?: number };
export const useArrangement = create<{ active?: Arrangement }>(() => ({}));

export async function animateArrangement(
  work: string,
  group: string,
  request: () => Promise<Parameters<typeof applyItems>[0]>,
) {
  const previous = useArrangement.getState().active;
  if (previous?.work === work && previous.started === undefined) return '前一次排整齊還在進行';
  const scene = useSpace.getState().scene;
  if (scene?.work.id !== work) return '已切換作品';
  const tree = itemTree(scene.items),
    g = tree.index.get(group);
  if (!g) return '找不到這個群組';
  const from = new Map([g, ...tree.descendants(g), ...tree.ancestors(g)].map((t) => [t.id, t]));
  const active: Arrangement = { work, from };
  useArrangement.setState({ active });
  try {
    const result = await request();
    applyItems(result);
    flushItemUpdates();
    if (useArrangement.getState().active !== active) return;
    const started = performance.now();
    useArrangement.setState({ active: { ...active, started } });
    setTimeout(() => {
      if (useArrangement.getState().active?.started === started) useArrangement.setState({ active: undefined });
    }, arrangeDuration);
  } finally {
    if (useArrangement.getState().active === active) useArrangement.setState({ active: undefined });
  }
}
