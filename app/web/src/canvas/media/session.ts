import { createContext, useContext, useSyncExternalStore } from 'react';
import { createStore } from 'zustand/vanilla';
import { mediaKind } from '@sakkan/shared';
import type { InputResult } from '../../debugReport';
import type { Tile } from '../geometry';
import { PlaybackLimit } from './video';
import type { Frame } from './frames';

export const tileMedia = (t: Tile) => mediaKind(t, t.current_version);
export const mediaTile = (t?: Tile) => !!t && (t.kind === 'image' || t.kind === 'video' || t.kind === 'html');
export const isRaster = (t: Tile) => mediaTile(t) && tileMedia(t) === 'image';
export const mediaKey = (t: Tile) => `${t.id}:${t.current_version_id}`;

export interface Transport {
  duration: number | null;
  time: number;
  playing: boolean;
  toggle: (result?: InputResult) => void;
  seek: (time: number) => void;
}
interface Page {
  key: string;
  capture?: () => Promise<Frame | undefined>;
  close?: () => Promise<void>;
}
export type TilePosition = Pick<Tile, 'x' | 'y' | 'w' | 'h' | 'rotation'>;
export class MediaSession {
  readonly frames = new Map<string, Frame>();
  readonly playback = new PlaybackLimit();
  readonly posterWork = new Set<string>();
  readonly state = createStore(() => ({
    videos: new Map<string, Transport>(),
    positions: new Map<string, TilePosition>(),
    page: null as Page | null,
    flash: null as string | null,
    pageFrames: new Map<string, Frame>(),
  }));
  private nextPage: string | null = null;
  async openPage(key: string) {
    const { page } = this.state.getState();
    if (page?.key === key) return '這張卡已經開啟';
    this.nextPage = key;
    await page?.close?.();
    if (this.nextPage === key) this.state.setState({ page: { key } });
    else return '已改為操作其他物件';
  }
  closePage() {
    this.nextPage = null;
    void this.state.getState().page?.close?.();
  }
  /** Only edited PSDs own a frame. Remove it on poster switch, version change and unmount. */
  bindPsdFrame(key: string, canvas: HTMLCanvasElement | null) {
    if (!canvas) return;
    const frame: Frame = { image: canvas };
    this.frames.set(key, frame);
    return () => {
      if (this.frames.get(key) === frame) this.frames.delete(key);
    };
  }
  rememberPageFrame(key: string, frame: Frame) {
    this.state.setState((s) => ({ pageFrames: new Map(s.pageFrames).set(key, frame) }));
  }
  video(key: string, transport?: Transport) {
    const videos = new Map(this.state.getState().videos);
    if (transport) videos.set(key, transport);
    else videos.delete(key);
    this.state.setState({ videos });
  }
  position(key: string, position?: TilePosition) {
    const previous = this.state.getState().positions;
    if (!position && !previous.has(key)) return;
    const positions = new Map(previous);
    if (position) positions.set(key, position);
    else positions.delete(key);
    this.state.setState({ positions });
  }
}
export const MediaContext = createContext<MediaSession | null>(null);
export const useMediaSession = () => useContext(MediaContext);

const noSubscribe = () => () => {};
export function useTilePosition(tile?: Tile): TilePosition | undefined {
  const session = useMediaSession();
  const position = () => (tile && session?.state.getState().positions.get(tile.id)) ?? tile;
  return useSyncExternalStore(session?.state.subscribe ?? noSubscribe, position, position);
}
