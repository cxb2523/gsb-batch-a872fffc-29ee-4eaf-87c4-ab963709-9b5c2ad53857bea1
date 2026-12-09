import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Agent, request, type IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import { HOST, rest, type RequestOf } from '@sakkan/shared';
import type { BridgeConfig } from './terminal-files.js';

export const positionHeader = 'x-sakkan-native-position';
export const environmentProofEndpoint = '/api/environment-proof';
export type ProofScope = 'agent' | 'launcher';
const proofDomain: Record<ProofScope, string> = {
  agent: 'sakkan:environment-proof:v1:',
  launcher: 'sakkan:launcher-proof:v1:',
};
export const environmentProof = (token: string, nonce: string, scope: ProofScope = 'agent') =>
  createHmac('sha256', token).update(`${proofDomain[scope]}${nonce}`).digest('hex');
export class EnvironmentProofError extends Error {
  constructor() {
    super('無法確認是這個環境的 Sakkan，請關閉佔用埠的程式，再重開 Sakkan。');
  }
}

async function readJson(response: IncomingMessage, max: number): Promise<unknown> {
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of response) {
    bytes += chunk.length;
    if (bytes > max) throw new Error('本機服務回應太大');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// A private keep-alive agent connects directly (no proxy or redirects). Even if the port
// changes owners between POSTs, the credential and payload may only go on the proven socket.
export async function verifiedPost(
  origin: string,
  token: string,
  path: string,
  {
    body,
    headers,
    timeoutMs,
    responseLimit = Infinity,
    scope = 'agent',
  }: {
    body?: unknown;
    headers?: Record<string, string>;
    timeoutMs: number;
    responseLimit?: number;
    scope?: ProofScope;
  },
) {
  const base = new URL(origin);
  if (base.protocol !== 'http:' || base.hostname !== HOST || base.username || base.password)
    throw new EnvironmentProofError();
  const agent = new Agent({ keepAlive: true });
  const signal = AbortSignal.timeout(timeoutMs);
  function post(route: string, payload: unknown, proven?: Socket) {
    return new Promise<IncomingMessage>((resolve, reject) => {
      const data = JSON.stringify(payload);
      const req = request(
        base,
        {
          path: route,
          method: 'POST',
          agent,
          signal,
          headers: {
            ...(data !== undefined && { 'Content-Type': 'application/json' }),
            ...(proven && { ...headers, Authorization: `Bearer ${token}` }),
          },
        },
        resolve,
      ).once('error', reject);
      req.once('socket', (socket) => {
        if (proven && socket !== proven) return req.destroy(new EnvironmentProofError());
        req.end(data);
      });
    });
  }
  try {
    const nonce = randomBytes(32).toString('hex');
    const proofPayload = scope === 'agent' ? { nonce } : { nonce, scope };
    const check = await post(environmentProofEndpoint, proofPayload).catch((error: unknown) => {
      // A closed port is the normal offline case (and lets --open start the environment).
      if ((error as NodeJS.ErrnoException).code === 'ECONNREFUSED') throw error;
      throw new EnvironmentProofError();
    });
    const socket = check.socket;
    if (check.statusCode !== 200 || !socket) throw new EnvironmentProofError();
    const data = await readJson(check, 512).catch(() => {
      throw new EnvironmentProofError();
    });
    const proof = (data as { proof?: unknown } | null)?.proof;
    if (
      typeof proof !== 'string' ||
      !/^[0-9a-f]{64}$/.test(proof) ||
      !timingSafeEqual(Buffer.from(proof), Buffer.from(environmentProof(token, nonce, scope)))
    )
      throw new EnvironmentProofError();
    const response = await post(path, body, socket);
    const status = response.statusCode!;
    return { status, value: status >= 200 && status < 300 ? await readJson(response, responseLimit) : undefined };
  } finally {
    agent.destroy();
  }
}

let warned = false;
export async function postHook<K extends 'claudeStop' | 'piHeartbeat' | 'piSettled'>(
  config: Pick<BridgeConfig, 'origin' | 'tokenPath'>,
  name: K,
  body: RequestOf<K>['body'],
  position?: string | null,
) {
  const token = await readFile(config.tokenPath, 'utf8');
  const route = rest[name];
  try {
    const { status, value } = await verifiedPost(config.origin, token, route.path, {
      body,
      timeoutMs: 4000,
      headers: position !== undefined ? { [positionHeader]: position ?? '' } : {},
    });
    warned = false;
    if (status < 200 || status >= 300) return;
    return route.response.parse(value) as ReturnType<(typeof rest)[K]['response']['parse']>;
  } catch (error) {
    if (error instanceof EnvironmentProofError && !warned) {
      console.warn(error.message); // Hook callers ignore failures; give the terminal one actionable warning.
      warned = true;
    }
    throw error;
  }
}
