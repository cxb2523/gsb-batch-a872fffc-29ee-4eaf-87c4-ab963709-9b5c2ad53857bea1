import type { Item, RequestOf } from '@sakkan/shared';
import { api } from '../api/client';
import { ApiError } from '../api/apiError';
import { applyItems, patch, remove, run, select, selectedIds, toast, useSpace } from '../api/workspace';
import { animateArrangement } from './arrangement';
import { selectionRoots } from './groupGeometry';
import { titleOf, type Point, type Scene, type Tile } from './geometry';

async function commitBatch(request: Promise<Item[]>) {
  try {
    applyItems(await request);
  } catch (error) {
    if (error instanceof ApiError && error.status === 409 && error.latest) applyItems(error.latest);
    throw error;
  }
}
export function moveSelection(id: string, items: RequestOf<'moveItems'>['body']['items']) {
  return commitBatch(api('moveItems', { params: { id }, body: { items } }));
}
export async function deleteSelection(scene: Scene, items = selectionRoots(scene.items, selectedIds())) {
  if (items.length === 1) return remove(scene.work.id, items[0].id);
  if (!items.length) return '沒有選中東西';
  await commitBatch(
    api('archiveItems', {
      params: { id: scene.work.id },
      body: { items: items.map(({ id: item_id, rev }) => ({ item_id, rev })) },
    }),
  );
  toast('已刪除', undefined, undefined, { id: 'undo', text: '復原' });
}
export async function createSelectionGroup() {
  const { scene } = useSpace.getState();
  if (!scene) return '沒有開啟作品';
  const ids = selectionRoots(scene.items, selectedIds())
    .filter((t) => t.kind !== 'stroke')
    .map((t) => t.id);
  if (ids.length < 2) return '沒有選中兩個以上';
  const id = scene.work.id;
  const group = await api('createGroup', { params: { id }, body: { item_ids: ids } });
  if (useSpace.getState().scene?.work.id !== id) return '已切換作品';
  applyItems([group]);
  select(group.id);
  useSpace.setState({ groupEdit: group.id });
}
export function editGroup(g: Tile, at?: Point) {
  select(g.id, at);
  useSpace.setState({ groupEdit: g.id });
}
export function finishGroupName(work: string, group: Tile, value?: string) {
  useSpace.setState((s) => (s.groupEdit === group.id ? { groupEdit: null } : s));
  const title = value?.trim();
  if (title && title !== titleOf(group)) run(() => patch(work, group.id, { rev: group.rev, title }));
}
export async function ungroup(work: string, group: string) {
  applyItems(await api('ungroup', { params: { id: work, group_id: group } }));
}
export const arrange = (work: string, group: string) =>
  animateArrangement(work, group, () => api('arrangeGroup', { params: { id: work, group_id: group } }));
