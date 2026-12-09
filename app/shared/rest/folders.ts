import { z } from 'zod';
import { emptyRequest, endpoint, okResponse } from './base.js';

const which = z.enum(['agent', 'works']);
const path = z.string().max(32767);
const folders = z.strictObject({ agent_dir: path, works_dir: path });
export const folderEndpoints = {
  getFolders: endpoint(
    'GET',
    '/api/folders',
    emptyRequest,
    folders.extend({
      source: z.enum(['env', 'config', 'setup']),
      can_pick: z.boolean(),
      html_port: z.int().min(1).max(65535).optional(),
      restart_error: z.string().optional(),
    }),
  ),
  checkFolder: endpoint(
    'POST',
    '/api/folders/check',
    emptyRequest.extend({ body: z.strictObject({ which, path }) }),
    z.strictObject({
      ok: z.boolean(),
      reason: z.string().optional(),
      has_works: z.boolean().optional(),
      nonempty: z.boolean().optional(),
    }),
  ),
  pickFolder: endpoint(
    'POST',
    '/api/folders/pick',
    emptyRequest.extend({ body: z.strictObject({ which }) }),
    z.strictObject({ path: path.nullable() }),
  ),
  setFolders: endpoint(
    'POST',
    '/api/folders',
    emptyRequest.extend({ body: folders.extend({ move_works: z.boolean() }) }),
    z.strictObject({ restarting: z.literal(true) }),
  ),
  setupFolders: endpoint('POST', '/api/setup', emptyRequest.extend({ body: folders }), okResponse),
};
