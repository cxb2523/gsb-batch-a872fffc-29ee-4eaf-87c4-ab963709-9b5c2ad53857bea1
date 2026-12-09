import { describe, expect, it } from 'vitest';
import { cspDomainsSchema, mediaKind, pageUrl, sandboxOrigin, versionSchema, rest } from '../index.js';
import { selectionSchema } from '../schemas/discussion.js';

const id = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const sha = 'a'.repeat(64);
const version = (extra: Record<string, unknown> = {}) => ({
  id,
  item_id: id,
  num: 1,
  parent_version_id: null,
  blob_sha: sha,
  mime: 'image/png',
  width: 10,
  height: 10,
  source_tool: null,
  gen_meta_json: null,
  created_by: 'user',
  created_at: '2026-01-01T00:00:00.000Z',
  ...extra,
});

describe('canvas media contracts', () => {
  it('validates media JSON and emits a poster-aware version', () => {
    expect(versionSchema.parse(version({ poster_sha: null, media_json: { duration_sec: 1.5 } })).media_json).toEqual({
      duration_sec: 1.5,
    });
    expect(versionSchema.safeParse(version({ poster_sha: null, media_json: { frames: 1 } })).success).toBe(false);
    expect(
      versionSchema.safeParse(version({ poster_sha: null, media_json: { csp_domains: ['http://bad'] } })).success,
    ).toBe(false);
  });
  it('keeps unknown video duration as null in the version payload', () => {
    expect(versionSchema.parse(version({ mime: 'video/webm', media_json: { duration_sec: null } })).media_json).toEqual(
      {
        duration_sec: null,
      },
    );
  });
  it('stores selection media context', () => {
    expect(selectionSchema.shape.context_json.parse({ time_sec: 2 })).toEqual({ time_sec: 2 });
  });
  it('derives media kind and sandbox urls from shared helpers', () => {
    expect(mediaKind({ kind: 'image' }, { mime: 'image/svg+xml' })).toBe('svg');
    expect(mediaKind({ kind: 'image' }, { mime: 'image/gif', media_json: { frames: 3 } })).toBe('animated');
    expect(mediaKind({ kind: 'video' }, { mime: 'video/mp4' })).toBe('video');
    expect(mediaKind({ kind: 'html' }, { mime: 'text/html' })).toBe('html');
    expect(sandboxOrigin('127.0.0.1')).toBe('http://localhost:8801');
    expect(sandboxOrigin('127.0.0.1', 18821)).toBe('http://localhost:18821');
    expect(sandboxOrigin('localhost', 18821)).toBe('http://127.0.0.1:18821');
    expect(pageUrl('http://localhost:8801', id, id)).toBe(`http://localhost:8801/p/${id}/${id}/index.html`);
  });
  it('publishes upload source context and poster endpoint', () => {
    expect(
      rest.upload.request.safeParse({
        params: { id },
        body: {
          kind: 'file',
          bytes: new Uint8Array([1]),
          mime: 'video/mp4',
          name: 'clip.mp4',
          source_version_id: id,
          at_sec: 1,
        },
      }).success,
    ).toBe(true);
    expect(rest.putPoster.path).toBe('/api/works/:id/items/:item_id/versions/:version_id/poster');
  });
  it('blocks localhost, local/internal, single-label, private IPv4 and IPv6 literals in cspDomainsSchema', () => {
    for (const allowed of [
      'https://example.com',
      'https://cdn.example.org:443',
      'https://cdn.example.org:9443',
      'https://*.example.net',
      'https://1.1.1.1',
      'https://172.15.0.1',
      'https://172.32.0.1',
      'https://100.63.0.1',
      'https://100.128.0.1',
    ]) {
      expect(cspDomainsSchema.safeParse([allowed]).success, allowed).toBe(true);
    }
    for (const blocked of [
      'https://localhost',
      'https://localhost:8800',
      'https://sub.localhost',
      'https://*.localhost',
      'https://*.sub.localhost',
      'https://printer.local',
      'https://*.local',
      'https://metadata.google.internal',
      'https://*.internal',
      'https://intranet',
      'https://*.com',
      'https://127.0.0.1',
      'https://127.0.0.1:8800',
      'https://127.255.255.254',
      'https://127.1',
      'https://2130706433',
      'https://0x7f000001',
      'https://0177.0.0.1',
      'https://0.0.0.0',
      'https://0',
      'https://10.0.0.1',
      'https://172.16.0.1',
      'https://172.31.255.255',
      'https://192.168.1.1',
      'https://169.254.169.254',
      'https://100.64.0.1',
      'https://100.127.255.254',
      'https://224.0.0.1',
      'https://255.255.255.255',
      'https://[::1]',
      'https://[::1]:8800',
      'https://[fe80::1]',
      'https://[fc00::1]',
      'https://[fd12::1]',
      'https://[::ffff:127.0.0.1]',
      'https://*.1.1.1.1',
    ]) {
      expect(cspDomainsSchema.safeParse([blocked]).success, blocked).toBe(false);
    }
  });
});
