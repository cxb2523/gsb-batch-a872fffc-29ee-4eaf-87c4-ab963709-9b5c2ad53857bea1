// Canvas2D can resample the same large thumbnail hundreds of times in a single draw.
// Keep one small, raster source per image and size bucket (including SVG-backed mock thumbnails).
const rasterPreviews = new WeakMap<HTMLImageElement, Map<number, HTMLCanvasElement>>();
const maxPreviewEdge = 128;

export function rasterPreview(image: HTMLImageElement | undefined, pixels: number): CanvasImageSource | undefined {
  if (!image || pixels > maxPreviewEdge) return image;
  const edge = Math.max(16, 2 ** Math.ceil(Math.log2(pixels)));
  const largest = Math.max(image.naturalWidth, image.naturalHeight);
  if (edge >= largest) return image;
  let images = rasterPreviews.get(image);
  if (!images) rasterPreviews.set(image, (images = new Map()));
  const existing = images.get(edge);
  if (existing) return existing;
  const preview = document.createElement('canvas');
  preview.width = Math.max(1, Math.round((image.naturalWidth * edge) / largest));
  preview.height = Math.max(1, Math.round((image.naturalHeight * edge) / largest));
  const context = preview.getContext('2d');
  if (!context) return image;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, preview.width, preview.height);
  images.set(edge, preview);
  return preview;
}
