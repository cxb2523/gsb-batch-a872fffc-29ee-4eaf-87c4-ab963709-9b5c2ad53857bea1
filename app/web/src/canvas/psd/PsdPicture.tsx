import { useLayoutEffect } from 'react';
import { Group, Image as KImage } from 'react-konva';
import { isPsd } from '@sakkan/shared';
import { useImage } from '../layerAssets';
import { posterFrame, posterUrl } from '../media/assets';
import { mediaKey } from '../media/session';
import { Picture, Pill } from '../media/Picture';
import { type MediaModule, type PictureProps } from '../media/frames';
import { capturePsdCanvas, usePsdDocument } from './psdStore';

export function PsdPicture({ id, t, quality, scale, session, sampling }: PictureProps) {
  const doc = usePsdDocument(id, t.id, t.current_version_id!);
  const poster = useImage(
      doc.manifest?.hasCompositePreview && (doc.state?.useOriginalComposite || !doc.canvas)
        ? posterUrl(id, t, quality)
        : '',
    ),
    image = doc.canvas ?? poster;
  const key = mediaKey(t);
  useLayoutEffect(() => session.bindPsdFrame(key, doc.canvas), [session, key, doc.canvas]);
  const meta = t.current_version?.media_json,
    placing = doc.placing;
  if (sampling) return <Picture t={t} image={image} />;
  return (
    <>
      <Picture t={t} image={image} />
      {doc.canvas && isPsd(meta) && t.w * scale >= 96 && t.h * scale >= 40 && (
        <Group opacity={0.68} listening={false}>
          <Pill x={t.w - 6 / scale} y={t.h - 23 / scale} right scale={scale} text={`PSD · ${meta.layer_count} 層`} />
        </Group>
      )}
      {placing && (
        <Group rotation={-t.rotation} listening={false} opacity={0.82}>
          <KImage
            x={placing.x - t.x}
            y={placing.y - t.y}
            image={placing.image ?? image}
            width={t.w}
            height={t.h}
            cornerRadius={10}
          />
          <Pill
            x={placing.x - t.x + 6 / scale}
            y={placing.y - t.y + t.h - 23 / scale}
            scale={scale}
            text="正在另存組合…"
          />
        </Group>
      )}
    </>
  );
}
export const psdMedia: MediaModule = {
  Picture: PsdPicture,
  async frame(source) {
    // A mounted tile supplies the exact displayed frame. Offscreen captures still load edited state
    // (including after a page reload); never try to decode the raw PSD as a browser image.
    if (source.cached) return source.cached;
    const image = await capturePsdCanvas({
      workId: source.id,
      itemId: source.t.id,
      versionId: source.t.current_version_id!,
    });
    return image ? { image } : posterFrame({ ...source, cached: undefined });
  },
};
