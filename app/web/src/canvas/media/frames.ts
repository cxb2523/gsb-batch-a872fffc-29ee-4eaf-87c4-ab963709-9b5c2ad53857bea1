import type { ComponentType } from 'react';
import type { Tile } from '../geometry';
import type { Quality } from '../layerAssets';
import type { MediaSession } from './session';
import type { Mark } from '../../comments/model';
export type Frame = {
  image: HTMLCanvasElement | HTMLImageElement;
  size?: { width: number; height: number };
  context?: { time_sec?: number; frame?: number };
};
export type FrameSource = { id: string; t: Tile; quality: Quality; width: number; height: number; cached?: Frame };
export type PictureProps = Pick<FrameSource, 'id' | 't' | 'quality'> & {
  scale: number;
  visible: boolean;
  sampling?: boolean;
  animated: boolean;
  session: MediaSession;
};
export interface MediaModule {
  Picture: ComponentType<PictureProps>;
  frame: (props: FrameSource) => Promise<Frame | undefined>;
}
export function selectionMedia(
  items: Pick<Tile, 'id' | 'current_version_id' | 'current_version'>[],
  frames: ReadonlyMap<string, Pick<Frame, 'context'> | undefined>,
  mark: Pick<Mark, 'kind' | 'item_id' | 'group'>,
) {
  const images = items.flatMap((item) =>
    item.current_version_id &&
    item.current_version &&
    (mark.kind !== 'area' || !mark.item_id || mark.item_id === item.id)
      ? [{ item_id: item.id, version_id: item.current_version_id }]
      : [],
  );
  const media = frames.get(mark.item_id ?? (images.length === 1 ? images[0].item_id : ''))?.context;
  return { images, ...((media || mark.group) && { context: { ...media, ...(mark.group && { group: mark.group }) } }) };
}
export function freezeFields(version: string, context?: Frame['context']) {
  return { source_version_id: version, ...(context?.time_sec === undefined ? {} : { at_sec: context.time_sec }) };
}
export function copyFrame(
  image: CanvasImageSource,
  width: number,
  height: number,
  canvas = document.createElement('canvas'),
) {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('無法建立媒體畫面');
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);
  return canvas;
}
export const pngBlob = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(Error('無法儲存媒體畫面'))), 'image/png'),
  );
