import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import type { Selection } from '@sakkan/shared';
import * as marks from '../src/comments/SelectionMark';
import { MediaContext, MediaSession } from '../src/canvas/media/session';
import type { Tile } from '../src/canvas/geometry';

const tile = { id: 'image', x: 100, y: 200, w: 80, h: 40, rotation: 0 } as Tile;
const live = { x: 300, y: 200, w: 100, h: 80, rotation: 90 };
const selection = {
  item_id: tile.id,
  kind: 'area',
  world_rect_json: { x: 120, y: 210, w: 40, h: 20 },
  norm_rect_json: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 },
} as Selection;

test('history marks translate, scale and rotate during the gesture, freeze on deletion and follow restored items', () => {
  const media = new MediaSession();
  const render = (item?: Tile, archived?: typeof live, mark = selection) =>
    renderToStaticMarkup(
      <MediaContext.Provider value={media}>
        <marks.SelectionMark n={1} selection={mark} tile={item} archived={archived} view={{ x: 0, y: 0, scale: 1 }} />
      </MediaContext.Provider>,
    );
  expect(render(tile)).toContain('left:120px;top:210px;width:40px;height:20px');
  media.position(tile.id, live);
  const rotated = render(tile);
  expect(rotated).toContain('left:280px;top:225px;width:50px;height:40px');
  expect(rotated).toContain('rotate(90deg)');
  const whole = render(tile, undefined, { ...selection, kind: 'element' });
  expect(whole).toContain('left:300px;top:200px;width:100px;height:80px');
  expect(whole).toContain('rotate(90deg)');
  media.position(tile.id);
  expect(render(undefined, live)).toBe(rotated);
  expect(render({ ...tile, ...live })).toBe(rotated);
  expect(render(undefined, undefined, { ...selection, item_id: null })).toContain(
    'left:120px;top:210px;width:40px;height:20px',
  );
});
