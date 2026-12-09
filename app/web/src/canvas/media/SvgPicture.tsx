import { useEffect, useRef, useState } from 'react';
import type { MediaModule, PictureProps } from './frames';
import { Picture } from './Picture';
import { svgFrame } from './svg';

function Vector({ id, t, scale, quality }: PictureProps) {
  const [image, setImage] = useState<HTMLImageElement>();
  const loaded = useRef(false);
  useEffect(() => {
    let active = true;
    const pixels = scale * devicePixelRatio;
    const timer = setTimeout(
      () => {
        void svgFrame({ id, t, quality, width: t.w * pixels, height: t.h * pixels })
          .then(({ image }) => {
            if (active) {
              loaded.current = true;
              setImage(image);
            }
          })
          .catch(() => {});
      },
      loaded.current ? 300 : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [id, t.current_version?.blob_sha, t.w, t.h, scale]);
  return <Picture t={t} image={image} />;
}
export const svgMedia: MediaModule = { Picture: Vector, frame: svgFrame };
