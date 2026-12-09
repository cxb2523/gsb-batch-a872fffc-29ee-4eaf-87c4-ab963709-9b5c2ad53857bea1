import { z } from 'zod';
import { emptyRequest, endpoint, okResponse } from './base.js';
import { folderEndpoints } from './folders.js';
import { workEndpoints } from './works.js';
import { canvasEndpoints } from './canvas.js';
import { psdEndpoints } from './psd.js';
import { mediaEndpoints } from './media.js';
import { agentEndpoints } from './agents.js';
import { discussionEndpoints } from './discussion.js';

export const rest = {
  health: endpoint('GET', '/api/health', emptyRequest, okResponse),
  postDebugLog: endpoint(
    'POST',
    '/api/debug-log',
    emptyRequest.extend({
      body: z.strictObject({
        source: z.enum(['error', 'unhandledrejection', 'notice', 'input']),
        message: z.string().min(1).max(8192),
      }),
    }),
    okResponse,
  ),
  ...folderEndpoints,
  ...workEndpoints,
  ...canvasEndpoints,
  ...mediaEndpoints,
  ...psdEndpoints,
  ...discussionEndpoints,
  ...agentEndpoints,
};
export type Endpoint = keyof typeof rest;
export type RequestOf<K extends Endpoint> = z.input<(typeof rest)[K]['request']>;
export type ResponseOf<K extends Endpoint> = z.infer<(typeof rest)[K]['response']>;
