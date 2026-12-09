import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile, symlink, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
import { test as it, type TestEnv } from './fixture.js';
import { conversation } from './discussion-fixture.js';
import { connect, json } from './mcp-fixture.js';
import { stagePage } from '../src/blobs/pages.js';
import { storedPath } from '../src/blobs/store.js';
async function folders(f: TestEnv) {
  const input = join(f.dir, 'input'),
    work = join(f.dir, 'destination');
  await mkdir(input);
  await mkdir(work);
  await writeFile(join(input, 'index.html'), '<p>Hello</p>');
  return { input, work };
}
it('requires index.html at the page folder root', async ({ f }) => {
  const { work } = await folders(f);
  await expect(stagePage(f.dir, work)).rejects.toThrow('index.html');
});
it('rejects page symlinks even when they point inside the input', async ({ f }) => {
  const { input, work } = await folders(f);
  await mkdir(join(input, 'assets'));
  await symlink(join(input, 'assets'), join(input, 'link'), 'junction');
  await expect(stagePage(work, input)).rejects.toThrow();
  expect(await readdir(work)).toEqual([]);
});
it('rejects a page entry targeting a path outside the package', async ({ f }) => {
  const { input, work } = await folders(f);
  await symlink(work, join(input, 'escape'), 'junction');
  await expect(stagePage(work, input)).rejects.toThrow();
  expect(await readdir(work)).toEqual([]);
  const { id } = await f.success('createWork', {}, {});
  expect(() => storedPath(f.works.get(id), 'pages/../outside')).toThrow();
});
it('rejects a page above 500 MiB without committing any files', async ({ f }) => {
  const { input, work } = await folders(f);
  await truncate(join(input, 'index.html'), 500 * 1024 ** 2 + 1);
  await expect(stagePage(work, input)).rejects.toMatchObject({ statusCode: 413 });
  expect(await readdir(work)).toEqual([]);
});
it('rejects the 2001st page file and cleans the staging directory', async ({ f }) => {
  const { input, work } = await folders(f);
  for (let i = 0; i < 2000; i += 100)
    await Promise.all(Array.from({ length: 100 }, (_, j) => writeFile(join(input, `${i + j}.txt`), '')));
  await expect(stagePage(work, input)).rejects.toMatchObject({ statusCode: 413 });
  expect(await readdir(work)).toEqual([]);
}, 90_000);
it('hashes the sorted manifest and deduplicates directories without conflating version dimensions', async ({ f }) => {
  const { id, agent } = await conversation(f),
    { call } = await connect(f, id, agent.id);
  const { input } = await folders(f);
  await writeFile(join(input, 'style.css'), 'p{}');
  const args = { media: { path: input }, csp_domains: ['https://example.org'], w: 333, h: 211 };
  const { item, version } = json(await call('place_item', args));
  const hash = (s: string) => createHash('sha256').update(s).digest('hex');
  expect(version).toMatchObject({
    width: 333,
    height: 211,
    media_json: { csp_domains: args.csp_domains },
    blob_sha: hash(`index.html\0${hash('<p>Hello</p>')}\nstyle.css\0${hash('p{}')}\n`),
  });
  const second = json(await call('add_version', { ...args, item_id: item.id, w: 560 }));
  expect(second.version).toMatchObject({ blob_sha: version.blob_sha, width: 560 });
  const preview = json(await call('view_image', { item_id: item.id }));
  expect(await readFile(join(preview.path, 'style.css'), 'utf8')).toBe('p{}');
  expect(await readdir(join(f.works.get(id).dir, 'pages'))).toHaveLength(1);
  expect((await f.call('getBlob', { id, sha: version.blob_sha })).statusCode).toBe(404);
  expect((await f.call('getThumb', { id, sha: version.blob_sha, size: 320 })).statusCode).toBe(404);
});
