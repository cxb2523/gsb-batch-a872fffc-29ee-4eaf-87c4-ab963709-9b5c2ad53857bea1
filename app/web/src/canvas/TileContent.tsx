import type { ReactNode } from 'react';
import { Image as KImage, Text } from 'react-konva';
import { imageUrl, useImage, type Quality } from './layerAssets';
import { visibleLayers, type Agent, type ImageLayer, type StrokeData } from '@sakkan/shared';
import { titleOf, type Tile } from './geometry';
import { AgentNote } from './AgentNote';
import { NoteMarkdown, type NotePictureProps } from './NoteMarkdown';
import { Strokes } from './pen/Strokes';
import type { Stroke } from './pen/drawing';
function Overlay({ url, img, t, opacity }: { url: string; img?: HTMLImageElement; t: Tile; opacity: number }) {
  const preview = useImage(img ? '' : url);
  return (
    <KImage listening={false} image={img ?? preview} width={t.w} height={t.h} cornerRadius={10} opacity={opacity} />
  );
}
const compareTitle = /^對比\s*·\s*.+\s+vs\s+.+·\s*v\d+\s*$/;
export function tileCaptionText(t: Pick<Tile, 'kind' | 'data_json' | 'current_version'>) {
  const title = titleOf(t),
    v = t.current_version;
  if (!v) return title;
  if (new RegExp(`·\\s*v${v.num}\\s*$`).test(title) || (t.kind === 'html' && v.num === 1 && compareTitle.test(title)))
    return title;
  return `${title}  ·  v${v.num}`;
}
export function tileCaption(t: Tile, font: string, soft: string, flipCaption = false) {
  return {
    name: 'caption',
    listening: false,
    y: t.h + 8,
    x: flipCaption ? t.w : 0,
    scaleX: flipCaption ? -1 : 1,
    text: tileCaptionText(t),
    fontSize: 13,
    fontFamily: font,
    fill: soft,
    width: Math.max(t.w, 50),
    ellipsis: true,
    wrap: 'none',
  } as const;
}
export function TileContent({
  t,
  picture,
  id,
  layers,
  captureLayers,
  quality,
  strokes,
  draft,
  noteAgent,
  font,
  soft,
  captionOffset,
  sampling,
  flipCaption,
  ...notePicture
}: {
  t: Tile;
  id: string;
  layers?: ImageLayer[];
  captureLayers?: Map<string, HTMLImageElement>;
  quality: Quality;
  picture: ReactNode;
  strokes?: Stroke[];
  draft?: StrokeData;
  noteAgent?: Agent;
  font: string;
  soft: string;
  sampling?: boolean;
  flipCaption?: boolean;
  captionOffset: number;
} & NotePictureProps) {
  return (
    <>
      {picture}
      {layers &&
        visibleLayers(layers).map((l) => (
          <Overlay
            key={l.id}
            t={t}
            opacity={l.opacity}
            url={imageUrl(id, l.blob_sha, quality)}
            img={captureLayers?.get(l.id)}
          />
        ))}
      {strokes?.length || draft ? (
        <Strokes t={t} strokes={strokes} draft={draft} font={font} sampling={sampling} />
      ) : null}
      {sampling ? null : noteAgent ? (
        <AgentNote t={t} agent={noteAgent} {...notePicture} />
      ) : (
        <>
          {t.kind === 'note' && <NoteMarkdown t={t} {...notePicture} />}
          <Text {...tileCaption(t, font, soft, flipCaption)} offsetY={-captionOffset} />
        </>
      )}
    </>
  );
}
