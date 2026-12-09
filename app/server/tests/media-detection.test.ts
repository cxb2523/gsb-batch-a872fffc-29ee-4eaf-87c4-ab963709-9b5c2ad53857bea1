import { expect, it } from 'vitest';
import sharp from 'sharp';
import { inspectMedia } from '../src/blobs/media.js';
for (const format of ['png', 'jpeg', 'gif', 'webp', 'tiff', 'avif'] as const)
  it(`recognizes a static ${format} from bytes despite a video suffix`, async () => {
    const bytes = await sharp({ create: { width: 8, height: 4, channels: 3, background: 'red' } })
      .toFormat(format)
      .toBuffer();
    expect(await inspectMedia(bytes, 'wrong.mp4')).toMatchObject({
      width: 8,
      height: 4,
      mime: `image/${format}`,
      media_json: null,
    });
  });
it('rejects an SVG larger than ten MiB', async () => {
  const bytes = Buffer.concat([
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'),
    Buffer.alloc(10 * 1024 ** 2, 32),
  ]);
  await expect(inspectMedia(bytes, 'icon.svg')).rejects.toMatchObject({ statusCode: 413 });
});
