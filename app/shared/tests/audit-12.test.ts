import { expect, it } from 'vitest';
import { newVersionSchema, versionSchema } from '../schemas/item.js';
import { version } from './fixtures.js';

const input = {
  mime: 'text/html',
  width: 800,
  height: 600,
  blob_sha: version.blob_sha,
  parent_version_id: null,
  source_tool: null,
  gen_meta_json: null,
};

it('216: the creation contract requires both positive integer dimensions for HTML', () => {
  expect(newVersionSchema.safeParse(input).success).toBe(true);
  for (const field of ['width', 'height'])
    for (const value of [null, undefined, 0, -1, 1.5])
      expect(newVersionSchema.safeParse({ ...input, [field]: value }).success).toBe(false);
});

it('216: legacy HTML remains readable and other media keep their existing contract', () => {
  const legacy = { ...version, mime: 'text/html', width: null, height: null };
  expect(versionSchema.parse(legacy)).toMatchObject({ width: null, height: null });
  expect(newVersionSchema.safeParse({ ...input, mime: 'image/png', width: null, height: null }).success).toBe(true);
});
