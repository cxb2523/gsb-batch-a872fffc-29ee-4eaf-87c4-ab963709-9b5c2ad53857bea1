import { expect, it } from 'vitest';
import { inputOverridesSchema, permissionRequestSchema, rest } from '../index.js';
import { id as idSchema } from '../schemas/common.js';
import { id } from './fixtures.js';

const png = 'data:image/png;base64,iVBORw0KGgo=';

it('214: enforces canonical uppercase ULIDs', () => {
  expect(idSchema.safeParse(id).success).toBe(true);
  expect(idSchema.safeParse(id.toLowerCase()).success).toBe(false);
  expect(idSchema.safeParse('01ARZ3NDEKTSV4RRFFQ69G5FAi').success).toBe(false);
});

it('220: rejects zero-area selection rectangles in createMessage requests', () => {
  const make = (w: number, h: number) =>
    rest.createMessage.request.safeParse({
      params: { id },
      body: {
        anchor_x: 0,
        anchor_y: 0,
        client_key: id,
        session_id: id,
        text: 'check',
        selections: [{ kind: 'area', world_rect_json: { x: 0, y: 0, w, h }, screenshot: png, images: [] }],
      },
    }).success;
  expect(make(10, 20)).toBe(true);
  expect(make(0, 20)).toBe(false);
  expect(make(10, 0)).toBe(false);
});

it('222: allows valid IPv4, IPv6 and IDN http(s) URLs while rejecting non-http protocols', () => {
  const accepts = (url: string) =>
    rest.upload.request.safeParse({ params: { id }, body: { kind: 'url', url } }).success;
  expect(accepts('https://example.com/a.png')).toBe(true);
  expect(accepts('http://93.184.216.34/a.png')).toBe(true);
  expect(accepts('http://[2606:2800:220:1::]/a.png')).toBe(true);
  expect(accepts('https://例え.jp/圖.png')).toBe(true);
  expect(accepts('ftp://example.com/a.png')).toBe(false);
  expect(accepts('javascript:alert(1)')).toBe(false);
});

it('223: preserves unknown action IDs with future binding formats while strictly validating known action IDs', () => {
  const future = {
    futureGesture: [{ type: 'stylus', barrel: 2 }],
    undo: [],
  };
  expect(inputOverridesSchema.parse(future)).toEqual(future);
  expect(rest.patchSettings.request.parse({ body: { inputs: future } })).toEqual({ body: { inputs: future } });
  expect(rest.patchSettings.request.safeParse({ body: { inputs: { duplicate: [{ type: 'stylus' }] } } }).success).toBe(
    false,
  );
  expect(rest.patchSettings.request.safeParse({ body: { inputs: { futureGesture: null } } }).success).toBe(true);
});

it('validates input permission requests and optional answer values', () => {
  const req = permissionRequestSchema.parse({
    id,
    session_id: id,
    kind: 'input',
    title: 'Codex 想問你：API Key',
    detail: '請輸入金鑰',
    options_json: [
      { id: 'submit', label: '送出', role: 'allow' },
      { id: 'cancel', label: '取消', role: 'deny' },
    ],
    input_json: { type: 'password', required: true, placeholder: '輸入金鑰' },
    default_option: 'cancel',
    status: 'pending',
    choice: null,
    created_at: '2026-12-01T00:00:00.000Z',
    answered_at: null,
  });
  expect(req.input_json?.type).toBe('password');
  expect(
    rest.answerPermission.request.parse({
      params: { id, request_id: id },
      body: { option_id: 'submit', value: 'hello' },
    }).body.value,
  ).toBe('hello');
});
