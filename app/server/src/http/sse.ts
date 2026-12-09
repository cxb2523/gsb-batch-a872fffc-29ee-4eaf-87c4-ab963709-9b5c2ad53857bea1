import type { FastifyReply } from 'fastify';
import { currentDebugLog } from '../debug-log.js';
import { debugResponse } from './debug-http.js';

export function streamEvents(reply: FastifyReply) {
  const res = reply.raw;
  reply.hijack();
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.write(': connected\n\n');
  if (currentDebugLog()) debugResponse(reply);
  const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15_000).unref();
  res.once('close', () => clearInterval(heartbeat));
  return {
    send(event: { type: string }, seq?: number) {
      if (res.destroyed) return;
      if (res.writableLength > 2 * 1024 * 1024) {
        res.destroy();
        return;
      }
      res.write(`${seq === undefined ? '' : `id: ${seq}\n`}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    },
    onClose(listener: () => void) {
      res.once('close', listener);
    },
  };
}
