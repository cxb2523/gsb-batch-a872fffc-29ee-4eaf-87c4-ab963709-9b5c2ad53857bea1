import type { BridgeMessage } from '@sakkan/shared';
import { pageUrl, sandboxOrigin } from '@sakkan/shared';
import type { View } from '../geometry';
import { screen } from '../../comments/model';
export function pageTransform(t: { x: number; y: number; w: number; h: number; rotation: number }, view: View) {
  const { x, y } = screen(t, view);
  return {
    left: x,
    top: y,
    width: t.w,
    height: t.h,
    transform: `${view.mirrorWidth === undefined ? '' : 'scaleX(-1) '}rotate(${t.rotation}deg) scale(${view.scale})`,
  };
}
export class PageBridge {
  private active = new Map<string, (png: string | null) => void>();
  constructor(
    readonly origin: string,
    private frame: () => Window | null,
    private escape: () => void,
  ) {}
  capture() {
    const id = crypto.randomUUID();
    return new Promise<string | null>((resolve) => {
      const timeout = setTimeout(() => {
        this.active.delete(id);
        resolve(null);
      }, 1500);
      this.active.set(id, (png) => {
        clearTimeout(timeout);
        resolve(png);
      });
      this.frame()?.postMessage({ type: 'sakkan:capture', id } satisfies BridgeMessage, this.origin);
    });
  }
  receive(event: Pick<MessageEvent, 'origin' | 'source' | 'data'>) {
    const frame = this.frame();
    if (!frame || event.origin !== this.origin || event.source !== frame) return false;
    if (!event.data || typeof event.data !== 'object') return false;
    const data = event.data as BridgeMessage;
    if (data.type === 'sakkan:key' && data.key === 'Escape') {
      this.escape();
      return true;
    }
    if (data.type !== 'sakkan:captured' || typeof data.id !== 'string') return false;
    const settle = this.active.get(data.id);
    if (!settle) return false;
    this.active.delete(data.id);
    settle(typeof data.png === 'string' ? data.png : null);
    return true;
  }
  dispose() {
    for (const settle of this.active.values()) settle(null);
    this.active.clear();
  }
}
export async function finishPage(
  png: string | null,
  poster: string | null,
  load: (url: string) => Promise<HTMLImageElement>,
  save: (frame: { image: HTMLImageElement }) => void,
  put: (bytes: Uint8Array) => Promise<void>,
) {
  if (!png?.startsWith('data:image/png;base64,')) return;
  const image = await load(png);
  save({ image });
  if (poster) return;
  const bytes = Uint8Array.from(atob(png.split(',')[1]), (character) => character.charCodeAt(0));
  await put(bytes);
}
export const createPageUrl = (hostname: string, workId: string, versionId: string, port?: number) =>
  pageUrl(sandboxOrigin(hostname, port), workId, versionId);
