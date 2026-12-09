import { create } from 'zustand';
import { tileMedia } from '../media/session';
import type { Tile } from '../geometry';

export function canCrop(t: Tile) {
  if (!t.current_version || t.kind !== 'image') return false;
  const media = tileMedia(t);
  return media === 'image' || media === 'psd' || (media === 'animated' && t.current_version.mime === 'image/gif');
}
type Tool = { kind: 'mask' | 'crop'; id: string } | { kind: 'eye' | 'search' } | null;
export const useArtistTools = create<{ tool: Tool; colors: string[]; trayOpen: boolean }>(() => ({
  tool: null,
  colors: [],
  trayOpen: false,
}));
export const finishTool = () =>
  useArtistTools.setState((s) => (s.tool?.kind === 'eye' ? { tool: null, trayOpen: false } : { tool: null }));
export const closeSwatchTray = () =>
  useArtistTools.setState((s) => ({ trayOpen: false, tool: s.tool?.kind === 'eye' ? null : s.tool }));
export const resetArtist = () => useArtistTools.setState({ tool: null, colors: [], trayOpen: false });
export const startTool = (tool: NonNullable<Tool>) =>
  useArtistTools.setState((s) => ({ tool, trayOpen: tool.kind === 'eye' ? true : s.trayOpen }));
export function toggleTool(tool: NonNullable<Tool>) {
  const active = useArtistTools.getState().tool;
  if (active?.kind === tool.kind && (!('id' in tool) || ('id' in active && active.id === tool.id))) finishTool();
  else startTool(tool);
}
export const keepColor = (hex: string) =>
  useArtistTools.setState(({ colors }) => ({
    colors: [hex, ...colors.filter((c) => c !== hex)].slice(0, 8),
    trayOpen: true,
  }));
