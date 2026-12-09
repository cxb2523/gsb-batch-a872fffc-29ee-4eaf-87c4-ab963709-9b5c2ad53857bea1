import { create } from 'zustand';
import type { ResponseOf } from '@sakkan/shared';

export type SnapSettings = NonNullable<ResponseOf<'getSettings'>['snap']>;
const defaults: SnapSettings = { guides: true, grid: false };
export const useSnapSettings = create<SnapSettings>(() => defaults);
export function loadSnapSettings(snap?: SnapSettings) {
  const next = snap ?? defaults;
  const current = useSnapSettings.getState();
  if (current.guides !== next.guides || current.grid !== next.grid) useSnapSettings.setState(next, true);
}
