import { original } from './assets';
import type { FrameSource } from './frames';

export function svgSize(width: number, height: number, limit = 4096) {
  const factor = Math.min(1, limit / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) };
}
export async function imagePixels(
  url: string,
  width: number,
  height: number,
  create: () => HTMLImageElement = () => new Image(),
) {
  const image = create();
  image.width = width;
  image.height = height;
  image.src = url;
  await image.decode();
  return image;
}
export async function svgFrame(source: FrameSource) {
  const { width, height } = svgSize(source.width, source.height);
  return { image: await imagePixels(original(source.id, source.t), width, height), size: { width, height } };
}
