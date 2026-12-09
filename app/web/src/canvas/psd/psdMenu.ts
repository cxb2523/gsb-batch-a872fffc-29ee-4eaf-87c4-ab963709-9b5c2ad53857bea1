import type { PsdLayerNode } from '@sakkan/shared';
import type { Point } from '../geometry';
import {
  deleteLayerComp,
  mergeLayers,
  organizeLayers,
  toggleRadioGroup,
  type PsdDocument,
  type PsdMerge,
  type PsdOrganize,
} from './psdStore';

export type Ready = PsdDocument & {
  manifest: NonNullable<PsdDocument['manifest']>;
  state: NonNullable<PsdDocument['state']>;
};
export type Row = {
  node: PsdLayerNode;
  depth: number;
  siblings: PsdLayerNode[];
  index: number;
  base: boolean;
  shown: boolean;
  expandedPath: boolean;
};
export function flatten(layers: PsdLayerNode[], closed: Set<string>) {
  const all: Row[] = [];
  function visit(siblings: PsdLayerNode[], depth: number, visible = true, expandedPath = true) {
    // Siblings are in paint order; the panel reads the stack from the top down.
    for (let i = siblings.length - 1; i >= 0; i--) {
      const node = siblings[i],
        shown = visible && node.visible;
      all.push({
        node,
        depth,
        siblings,
        index: i,
        base: !node.clipping && !!siblings[i + 1]?.clipping,
        shown,
        expandedPath,
      });
      if (node.children) visit(node.children, depth + 1, shown, expandedPath && !closed.has(node.id));
    }
  }
  visit(layers, 0);
  return all;
}
export type Menu = { at: Point; layer: string } | { at: Point; comp: string };
export type MenuAction = { label: string; action: () => unknown; disabled?: boolean; title?: string };
export function menuActions(
  doc: Ready,
  m: Menu,
  all: Row[],
  ids: string[],
  disabled: boolean,
  rename: (id: string) => void,
): MenuAction[] {
  if ('comp' in m) return [{ label: '刪除自訂組合', disabled, action: () => deleteLayerComp(doc, m.comp) }];
  const r = all.find((r) => r.node.id === m.layer);
  if (!r) return [];
  const n = r.node,
    radio = doc.state.radioGroups[n.id] ?? n.isRadioGroup;
  const merge = (label: string, body: PsdMerge, ok: boolean, title?: string) => ({
    label,
    action: () => mergeLayers(doc, body),
    disabled: disabled || !ok,
    title,
  });
  const organize = (label: string, body: PsdOrganize, ok = true, title?: string) => ({
    label,
    action: () => organizeLayers(doc, body),
    disabled: disabled || !ok,
    title,
  });
  const siblingIds = new Set(r.siblings.map((l) => l.id)),
    siblings = ids.every((id) => siblingIds.has(id)),
    hint = !siblings ? '請選取同一個資料夾內的圖層' : undefined;
  return [
    organize('建立圖層資料夾', { op: 'group', layer_ids: ids }, ids.length > 0 && siblings, hint),
    organize(
      '建立單選差分組',
      { op: 'group', layer_ids: ids, radio: true },
      ids.length >= 2 && siblings,
      hint ?? '請選取至少兩個圖層',
    ),
    ...(n.kind === 'group' ? [organize('解散資料夾', { op: 'ungroup', layer_id: n.id })] : []),
    { label: '重新命名', disabled, action: () => rename(n.id) },
    organize(
      n.clipping ? '釋放剪裁遮色片' : '建立剪裁遮色片',
      { op: 'clip', layer_id: n.id, clipping: !n.clipping },
      n.clipping || r.index > 0,
    ),
    ...(n.kind === 'group'
      ? [
          {
            label: radio ? '取消單選資料夾' : '設為互斥單選資料夾',
            disabled,
            action: () => toggleRadioGroup(doc, n.id),
          },
        ]
      : []),
    merge('向下合併', { op: 'merge-down', layer_id: n.id }, r.index > 0),
    merge('向上合併', { op: 'merge-up', layer_id: n.id }, r.index < r.siblings.length - 1),
    merge('合併所選圖層', { op: 'merge-selected', layer_ids: ids }, ids.length >= 2 && siblings, hint),
    ...(n.kind === 'group' ? [merge('合併群組', { op: 'merge-group', layer_id: n.id }, true)] : []),
    merge(
      '合併可見圖層',
      { op: 'merge-visible' },
      doc.layers.some((n) => n.visible),
    ),
  ];
}
