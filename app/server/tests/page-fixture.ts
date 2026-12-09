import { Readable } from 'node:stream';
import { placeItem } from '../src/db/canvas.js';
import { putFile } from '../src/blobs/store.js';
import type { WorkHandle } from '../src/works/catalog.js';

export async function placePage(h: WorkHandle, html: string, options: Parameters<typeof placeItem>[3] = {}) {
  const { file } = await putFile(
    h,
    { stream: Readable.from([html]), filename: 'test.html' },
    { kind: 'upload', original: 'test.html' },
  );
  return placeItem(h, 'user', file, options);
}
