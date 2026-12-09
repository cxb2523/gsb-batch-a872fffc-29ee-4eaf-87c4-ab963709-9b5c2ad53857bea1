import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fail } from '../works/paths.js';
export async function stageFile(
  source: Readable,
  path: string,
  max: number,
  tooLarge: () => never = () => fail(413, '媒體太大'),
) {
  const hash = createHash('sha256');
  let bytes = 0;
  await pipeline(
    source,
    new Transform({
      transform(chunk: Buffer, _enc, done) {
        try {
          bytes += chunk.length;
          if (bytes > max) tooLarge();
          hash.update(chunk);
          done(null, chunk);
        } catch (e) {
          done(e as Error);
        }
      },
    }),
    createWriteStream(path, { flags: 'wx' }),
  );
  return { path, sha: hash.digest('hex'), bytes };
}
