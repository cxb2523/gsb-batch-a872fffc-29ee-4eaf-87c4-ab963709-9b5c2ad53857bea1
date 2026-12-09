import { expect, it } from 'vitest';
import { multipartMediaFields, rest } from '../index.js';
import { id, sha } from './fixtures.js';

it('177: file and clipboard transports accept negative and zero coordinates but not non-finite coordinates', () => {
  for (const kind of ['clipboard', 'file'] as const) {
    const fields = { kind, mime: 'image/png', ...(kind === 'file' && { name: 'a.png' }), x: -1.25, y: 0 };
    expect(multipartMediaFields.parse(fields)).toEqual(fields);
    expect(multipartMediaFields.safeParse({ ...fields, x: Infinity }).success).toBe(false);
    expect(
      rest.upload.request.parse({ params: { id }, body: { ...fields, bytes: new Uint8Array([1]) } }).body,
    ).toMatchObject(fields);
  }
});

it('224: empty Markdown files, clipboard Markdown and original downloads are allowed; empty image inputs are not', () => {
  const bytes = new Uint8Array();
  const accepts = (body: unknown) => rest.upload.request.safeParse({ params: { id }, body }).success;
  expect(accepts({ kind: 'file', name: 'notes.MD', mime: 'application/octet-stream', bytes })).toBe(true);
  expect(accepts({ kind: 'clipboard', mime: 'text/markdown', bytes })).toBe(true);
  expect(rest.downloadItem.response.parse(bytes)).toEqual(bytes);
  expect(accepts({ kind: 'file', name: 'notes.png', mime: 'image/png', bytes })).toBe(false);
  expect(accepts({ kind: 'clipboard', mime: 'image/png', bytes })).toBe(false);
  expect(rest.putCover.request.safeParse({ params: { id }, body: bytes }).success).toBe(false);
});

it('216/225: version creation validates HTML dimensions, allows a copy source and never accepts a poster field', () => {
  const body = {
    parent_version_id: null,
    blob_sha: sha,
    mime: 'text/html',
    width: 30,
    height: 20,
    gen_meta_json: null,
    source_tool: null,
    copy_from_version_id: id,
  };
  const accepts = (extra: object) =>
    rest.createVersion.request.safeParse({ params: { id, item_id: id }, body: { ...body, ...extra } }).success;
  expect(accepts({})).toBe(true);
  for (const extra of [{ width: null }, { poster_sha: sha }, { poster_sha: null }, { copy_from_version_id: 'invalid' }])
    expect(accepts(extra)).toBe(false);
});

it('185/198: PATCH accepts a switch or per-ID deletion, while GET and PATCH responses remain full saved settings', () => {
  const patch = { inputs: { undo: null, redo: [] }, snap: { grid: false } };
  expect(rest.patchSettings.request.parse({ body: patch }).body).toEqual(patch);
  expect(rest.patchSettings.request.safeParse({ body: { snap: {} } }).success).toBe(false);
  for (const response of [rest.patchSettings.response, rest.getSettings.response]) {
    for (const part of [{ inputs: patch.inputs }, { snap: patch.snap }])
      expect(response.safeParse({ new_mark: 'seen', ...part }).success).toBe(false);
  }
});
