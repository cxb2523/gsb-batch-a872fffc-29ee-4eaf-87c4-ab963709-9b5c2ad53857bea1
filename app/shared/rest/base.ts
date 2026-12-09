import { z } from 'zod';
import { id } from '../schemas/common.js';

export const emptyRequest = z.strictObject({});
export const idRequest = z.strictObject({ params: z.strictObject({ id }) });
export const itemRequest = idRequest.extend({ params: idRequest.shape.params.extend({ item_id: id }) });
export const itemPath = '/api/works/:id/items/:item_id';
export const okResponse = z.strictObject({ ok: z.literal(true) });
export function endpoint<const M extends string, const P extends string, Q extends z.ZodType, R extends z.ZodType>(
  method: M,
  path: P,
  request: Q,
  response: R,
  auth: 'cookie' | 'bearer' = 'cookie',
) {
  return { method, path, request, response, auth } as const;
}
