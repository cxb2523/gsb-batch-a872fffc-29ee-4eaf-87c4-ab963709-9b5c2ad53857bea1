import { THUMB_SIZES } from '@sakkan/shared';
import { loadImage } from '../layerAssets';
import { rasterUrl } from './raster';
import { copyFrame, type Frame, type FrameSource } from './frames';

export function animationSlots(tiles: { id: string; visible: boolean; pixels: number }[]) {
  return tiles
    .filter((tile) => tile.visible && tile.pixels >= 64)
    .slice(0, 8)
    .map((tile) => tile.id);
}
export const firstFrameUrl = (source: Pick<FrameSource, 'id' | 't' | 'quality'>) =>
  rasterUrl({
    ...source,
    quality: source.quality === 'original' ? THUMB_SIZES.at(-1)! : source.quality,
  });
export async function animatedFrame(source: FrameSource) {
  return source.cached ?? firstFrame(() => loadImage(firstFrameUrl(source)));
}
export async function firstFrame<T>(fallback: () => Promise<T>) {
  return { image: await fallback(), context: { frame: 0 } };
}
export async function decodeFrame(
  decoder: Pick<ImageDecoder, 'decode'>,
  frame: number,
  paint: (image: VideoFrame, context: { frame: number }) => void,
) {
  const { image } = await decoder.decode({ frameIndex: frame });
  try {
    paint(image, { frame });
    return (image.duration || 100000) / 1000;
  } finally {
    image.close();
  }
}
export function animate(url: string, mime: string, paint: (frame: Frame) => void) {
  const stop = new AbortController();
  const canvas = document.createElement('canvas');
  let decoder: ImageDecoder | undefined, timer: ReturnType<typeof setTimeout>;
  async function start() {
    if (typeof ImageDecoder === 'undefined' || !(await ImageDecoder.isTypeSupported(mime))) return;
    const response = await fetch(url, { signal: stop.signal });
    if (!response.ok || stop.signal.aborted) return;
    const data = await response.arrayBuffer();
    if (stop.signal.aborted) return;
    decoder = new ImageDecoder({ data, type: mime });
    await decoder.tracks.ready;
    if (stop.signal.aborted) return;
    const count = decoder.tracks.selectedTrack?.frameCount ?? 0;
    if (!count) return;
    let index = 0;
    async function next() {
      if (stop.signal.aborted || !decoder) return;
      const delay = await decodeFrame(decoder, index, (image, context) => {
        if (!stop.signal.aborted)
          paint({ image: copyFrame(image, image.displayWidth, image.displayHeight, canvas), context });
      });
      if (stop.signal.aborted) return;
      index = (index + 1) % count;
      timer = setTimeout(() => void next().catch(cleanup), delay);
    }
    await next();
  }
  function cleanup() {
    stop.abort();
    clearTimeout(timer);
    decoder?.close();
    decoder = undefined;
  }
  void start().catch(cleanup);
  return cleanup;
}
