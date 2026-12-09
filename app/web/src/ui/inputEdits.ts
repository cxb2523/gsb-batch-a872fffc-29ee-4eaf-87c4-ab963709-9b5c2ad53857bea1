import type { InputBinding, InputOverrides } from '@sakkan/shared';
import { actionIds, actions, actionName, bindingKind, platformOf, type ActionId, type Kind } from '../input/actions';
import { findConflicts, isRecordableKey } from '../input/conflicts';
import { label, sameBinding } from '../input/match';
import { useInputs, type Bindings } from '../input/store';

const kindLabels: Record<Kind, string> = { key: '按鍵', click: '點一下', double: '雙擊', drag: '拖曳', wheel: '滾輪' };
export type Transfer = { binding: InputBinding; conflicts: ActionId[] };
export type Proposal = { hint: string } | Transfer;
type InputEdit = { hint: string } | { transfers: Transfer[]; base: Bindings } | { next?: InputOverrides };
export function propose(id: ActionId, binding: InputBinding, bindings: Bindings, platform = platformOf()): Proposal {
  if (binding.type === 'key' && !isRecordableKey(binding, platform)) return { hint: '瀏覽器不讓網頁使用這個按鍵' };
  if (!actions[id].kinds.includes(bindingKind(binding)))
    return { hint: `這個操作只能用 ${actions[id].kinds.map((kind) => kindLabels[kind]).join('、')}` };
  const conflicts = findConflicts(id, binding, bindings, platform);
  const fixed = conflicts.find((other) => actions[other].fixed);
  if (fixed)
    return { hint: `「${label(binding, platform)}」是固定的「${actionName(fixed, platform)}」用的，不能用在這裡` };
  return { binding, conflicts };
}

export function knownOverrides(inputs: InputOverrides | undefined) {
  const next: InputOverrides = {};
  for (const id of actionIds) if (!actions[id].fixed && inputs?.[id]) next[id] = inputs[id];
  return next;
}

function removePreviousOwners(next: InputOverrides, bindings: Bindings, transfers: Transfer[]) {
  const owners = new Set(transfers.flatMap(({ conflicts }) => conflicts));
  for (const other of owners) {
    const taken = transfers.filter(({ conflicts }) => conflicts.includes(other));
    next[other] = bindings[other].filter((b) => !taken.some(({ binding }) => sameBinding(b, binding)));
  }
}

export function assignInput(id: ActionId, binding: InputBinding, conflicts: ActionId[]) {
  const { inputs, bindings } = useInputs.getState();
  const previous = bindings[id];
  const alreadyBound = previous.some((b) => sameBinding(b, binding));
  if (alreadyBound && !conflicts.length) return;
  const next = knownOverrides(inputs);
  if (!alreadyBound) next[id] = [...previous, binding];
  removePreviousOwners(next, bindings, [{ binding, conflicts }]);
  return next;
}

// Restoring an action can reclaim several defaults. Show all transfers before committing any of them.
export function planInputEdit(id: ActionId, binding?: InputBinding, confirmed?: Bindings): InputEdit {
  const { inputs, bindings } = useInputs.getState();
  const transfers: Transfer[] = [];
  for (const requested of binding ? [binding] : actions[id].defaults(platformOf())) {
    const result = propose(id, requested, bindings);
    if ('hint' in result) return result;
    if (result.conflicts.length) transfers.push(result);
  }
  if (transfers.length && confirmed !== bindings) return { transfers, base: bindings };
  if (binding) return { next: assignInput(id, binding, transfers[0]?.conflicts ?? []) };
  const next = knownOverrides(inputs);
  delete next[id];
  removePreviousOwners(next, bindings, transfers);
  return { next };
}
