import type { Scene, Tile, View } from '../canvas/geometry';
import { Bubble } from './Bubble';
import type { Size } from './model';

// A collapsed thread draws no bubble, so its conversation card and selection frames go with it.
export function Bubbles({
  scene,
  view,
  size,
  tiles,
}: {
  scene: Scene;
  view: View;
  size: Size;
  tiles?: Map<string, Tile>;
}) {
  return scene.threads
    .filter((t) => !t.hidden)
    .map((t) => {
      const agent = scene.agents.find((a) => a.id === t.agent_id);
      return (
        agent && <Bubble key={t.id} thread={t} agent={agent} view={view} scene={scene} size={size} tiles={tiles} />
      );
    });
}
