import { imageUrl, loadImage } from '../layerAssets';
import type { FrameSource } from './frames';

export const rasterUrl = ({ id, t, quality }: Pick<FrameSource, 'id' | 't' | 'quality'>) =>
  imageUrl(id, t.current_version!.blob_sha, quality);
export async function rasterFrame(source: FrameSource) {
  return { image: await loadImage(rasterUrl(source)) };
}
