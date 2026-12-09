import { uploadFile } from '../../api/client';
import type { Tile } from '../geometry';
import { copyFrame, freezeFields, pngBlob } from './frames';
import { mediaKey, type MediaSession } from './session';
import { mediaFrame } from './MediaPicture';

export async function freeze(id: string, t: Tile, session: MediaSession) {
  const page = session.state.getState().page;
  const live = page?.key === mediaKey(t) ? await page.capture?.() : undefined;
  const frame = live ?? (await mediaFrame({ id, t, quality: 'original', width: t.w * 2, height: t.h * 2 }, session));
  if (!frame) throw Error('這個物件還沒有可定格的畫面');
  const image = frame.image;
  const canvas =
    image instanceof HTMLCanvasElement
      ? image
      : copyFrame(image, frame.size?.width ?? image.naturalWidth, frame.size?.height ?? image.naturalHeight);
  const blob = await pngBlob(canvas);
  const { item } = await uploadFile(
    id,
    new File([blob], 'frame.png', { type: 'image/png' }),
    false,
    freezeFields(t.current_version_id!, frame.context),
  );
  session.state.setState({ flash: item.id });
  setTimeout(() => {
    if (session.state.getState().flash === item.id) session.state.setState({ flash: null });
  }, 900);
}
