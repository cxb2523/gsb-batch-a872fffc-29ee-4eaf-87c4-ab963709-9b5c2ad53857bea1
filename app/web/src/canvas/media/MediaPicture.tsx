import { Image as KImage, Rect, Text } from 'react-konva';
import Konva from 'konva';
import { useImage, type Quality } from '../layerAssets';
import type { Tile } from '../geometry';
import { tileCaption } from '../TileContent';
import { animatedMedia } from './AnimatedPicture';
import { pageMedia } from './PagePicture';
import { psdMedia } from '../psd/PsdPicture';
import { svgMedia } from './SvgPicture';
import { videoMedia } from './VideoPicture';
import { rasterFrame, rasterUrl } from './raster';
import { rasterPreview } from './rasterPreview';
import { copyFrame, type Frame, type FrameSource, type MediaModule, type PictureProps } from './frames';
import { mediaKey, tileMedia, useMediaSession, type MediaSession } from './session';
import { compositeOp } from '../overlapLayers';
import { Picture } from './Picture';

function Raster({ id, t, quality, scale }: PictureProps) {
  const image = useImage(rasterUrl({ id, t, quality }));
  const preview = rasterPreview(image, Math.max(t.w, t.h) * scale * devicePixelRatio);
  return <Picture t={t} image={preview} globalCompositeOperation={compositeOp(t)} />;
}
const cards = new WeakMap<HTMLImageElement, Map<string, ReturnType<typeof renderCard>>>();
function renderCard(t: Tile, image: HTMLImageElement, pixelRatio: number, backdrop: Konva.RectConfig) {
  const group = new Konva.Group();
  group.add(new Konva.Rect(backdrop), new Konva.Image({ image, width: t.w, height: t.h, cornerRadius: 10 }));
  const box = group.getClientRect();
  const x = Math.floor(box.x);
  const y = Math.floor(box.y);
  const width = Math.ceil(box.x + box.width - x);
  const height = Math.ceil(box.y + box.height - y);
  try {
    const pixels = group.toCanvas({ x, y, width, height, pixelRatio });
    // Canvas integer pixel dimensions may truncate the last fractional pixel.
    return { x, y, width: pixels.width / pixelRatio, height: pixels.height / pixelRatio, image: pixels };
  } finally {
    group.destroy();
  }
}

export function RasterCard({
  id,
  t,
  quality,
  scale,
  font,
  soft,
  placeholder,
  shadow,
  flipCaption,
}: {
  id: string;
  t: Tile;
  quality: Quality;
  scale: number;
  font: string;
  soft: string;
  placeholder: string;
  shadow: string;
  flipCaption?: boolean;
}) {
  const image = useImage(rasterUrl({ id, t, quality }));
  const backdrop = tileBackdrop(t, placeholder, shadow);
  const caption = tileCaption(t, font, soft, flipCaption);
  if (!image)
    return (
      <>
        <Rect {...backdrop} listening={false} />
        <Text {...caption} />
      </>
    );
  const pixelRatio = scale * devicePixelRatio;
  const key = JSON.stringify([t.w, t.h, placeholder, shadow, pixelRatio]);
  let sizes = cards.get(image);
  if (!sizes) cards.set(image, (sizes = new Map()));
  let card = sizes.get(key);
  if (!card) {
    card = renderCard(t, image, pixelRatio, backdrop);
    sizes.set(key, card);
    if (sizes.size > 32) sizes.delete(sizes.keys().next().value!);
  }
  return (
    <>
      <KImage {...card} listening={false} />
      <Text {...caption} />
    </>
  );
}

export function tileBackdrop(t: Tile, fill: string, shadowColor: string, noteColor?: string): Konva.RectConfig {
  return {
    width: t.w,
    height: t.h,
    fill: noteColor ? noteColor + '21' : fill,
    stroke: noteColor ? noteColor + '73' : undefined,
    strokeWidth: 1,
    cornerRadius: 10,
    shadowColor,
    shadowBlur: 50,
    shadowOffsetY: 18,
    shadowOpacity: noteColor ? 0 : 0.5,
  };
}

const modules: Record<ReturnType<typeof tileMedia>, MediaModule> = {
  image: { Picture: Raster, frame: rasterFrame },
  psd: psdMedia,
  svg: svgMedia,
  animated: animatedMedia,
  video: videoMedia,
  html: pageMedia,
  markdown: pageMedia,
};
export async function mediaFrame(source: FrameSource, session?: MediaSession | null): Promise<Frame | undefined> {
  if (!source.t.current_version) return undefined;
  const key = mediaKey(source.t);
  const cached = session?.frames.get(key) ?? session?.state.getState().pageFrames.get(key);
  const image = cached?.image;
  // Keep the captured pixels and context together while other artwork loads.
  const snapshot =
    cached && image instanceof HTMLCanvasElement
      ? { ...cached, image: copyFrame(image, image.width, image.height) }
      : cached;
  return modules[tileMedia(source.t)].frame({ ...source, cached: snapshot });
}
export function MediaPicture({
  captureImage,
  ...props
}: Omit<PictureProps, 'session'> & { captureImage?: CanvasImageSource | null }) {
  const session = useMediaSession();
  if (captureImage !== undefined) return <Picture t={props.t} image={captureImage ?? undefined} />;
  if (!props.t.current_version || !session) return null;
  const Component = modules[tileMedia(props.t)].Picture;
  return <Component key={mediaKey(props.t)} session={session} {...props} />;
}
