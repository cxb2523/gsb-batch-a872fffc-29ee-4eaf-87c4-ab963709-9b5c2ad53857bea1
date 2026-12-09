import { useState } from 'react';
import { useStore } from 'zustand';
import { Group, Rect, Text, Circle, Ellipse, Line, Path } from 'react-konva';
import { token } from '../../ui/components';
import { useImage } from '../layerAssets';
import { titleOf, type Tile } from '../geometry';
import { mediaKey, tileMedia } from './session';
import { Picture, Pill } from './Picture';
import { posterUrl, posterFrame } from './assets';
import { actions, platformOf } from '../../input/actions';
import { label } from '../../input/match';
import type { MediaModule, PictureProps } from './frames';

const openGesture = () => label(actions.openPage.defaults(platformOf())[0]);

function PagePicture({ id, t, quality, scale, session, sampling }: PictureProps) {
  const [hover, setHover] = useState(false);
  const key = mediaKey(t);
  const frame = useStore(session.state, (s) => s.pageFrames.get(key));
  const poster = useImage(posterUrl(id, t, quality));
  const image = frame?.image ?? poster;
  if (sampling) return <Picture t={t} image={image} />;
  const markdown = tileMedia(t) === 'markdown';
  return (
    <Group onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      {image ? (
        <>
          <Rect width={t.w} height={t.h} fill="transparent" />
          <Picture t={t} image={image} />
        </>
      ) : (
        <Placeholder t={t} scale={scale} markdown={markdown} />
      )}
      {(image || markdown) && (
        <Pill
          x={t.w - 8 / scale}
          y={8 / scale}
          scale={scale}
          text={hover ? `${openGesture()}操作` : markdown ? 'Markdown' : '網頁'}
          color={token('text-soft')}
          right
        />
      )}
    </Group>
  );
}
function Placeholder({ t, scale, markdown }: { t: Tile; scale: number; markdown: boolean }) {
  const text = (value: string, y: number, fontSize: number, fill: string) => (
    <Text
      x={(-t.w * scale) / 2}
      y={y}
      width={t.w * scale}
      text={value}
      align="center"
      wrap="none"
      ellipsis
      fontSize={fontSize}
      fill={fill}
      fontFamily={token('font-family')}
    />
  );
  const soft = token('text-soft');
  return (
    <>
      <Rect
        width={t.w}
        height={t.h}
        cornerRadius={10}
        fill={token('glass')}
        stroke={token('line')}
        strokeWidth={1 / scale}
      />
      {t.h * scale >= 63 && t.w * scale >= 64 && (
        <Group x={t.w / 2} y={t.h / 2} scaleX={1 / scale} scaleY={1 / scale} listening={false}>
          {markdown ? (
            // Lucide FileText, rendered in Konva like the Globe icon.
            <Path
              x={-10}
              y={-27}
              scaleX={20 / 24}
              scaleY={20 / 24}
              data="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8l6 6v12a2 2 0 0 1-2 2z M14 2v6h6 M8 13h8 M8 17h8 M8 9h2"
              stroke={soft}
              strokeWidth={2}
              lineJoin="round"
              lineCap="round"
            />
          ) : (
            <>
              <Circle y={-17} radius={9} stroke={soft} strokeWidth={1.5} />
              <Ellipse y={-17} radiusX={4} radiusY={9} stroke={soft} strokeWidth={1.5} />
              <Line points={[-9, -17, 9, -17]} stroke={soft} strokeWidth={1.5} />
            </>
          )}
          {text(titleOf(t), 0, 13, token('text'))}
          {text(`${openGesture()}開啟`, 20, 11, token('text-faint'))}
        </Group>
      )}
    </>
  );
}
export const pageMedia: MediaModule = { Picture: PagePicture, frame: posterFrame };
