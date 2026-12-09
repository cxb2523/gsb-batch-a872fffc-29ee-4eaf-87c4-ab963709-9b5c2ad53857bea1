import { useEffect, useRef } from 'react';
import type Konva from 'konva';
import { useImage } from '../layerAssets';
import { animate, animatedFrame, firstFrameUrl } from './animated';
import { original } from './assets';
import type { MediaModule, PictureProps } from './frames';
import { mediaKey } from './session';
import { Picture } from './Picture';

function Animated({ id, t, quality, animated, session }: PictureProps) {
  const key = mediaKey(t),
    url = original(id, t);
  const first = useImage(firstFrameUrl({ id, t, quality }));
  const picture = useRef<Konva.Image>(null);
  const mime = t.current_version!.mime;
  useEffect(() => {
    if (!animated) return;
    return animate(url, mime, (frame) => {
      session.frames.set(key, frame);
      picture.current?.image(frame.image);
      picture.current?.getLayer()?.batchDraw();
    });
  }, [animated, key, mime, session, url]);
  return <Picture ref={picture} t={t} image={session.frames.get(key)?.image ?? first} />;
}
export const animatedMedia: MediaModule = { Picture: Animated, frame: animatedFrame };
