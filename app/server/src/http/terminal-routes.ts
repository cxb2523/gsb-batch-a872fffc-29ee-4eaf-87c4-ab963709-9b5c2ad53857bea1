import type { FastifyInstance } from 'fastify';
import type { Agent } from '@sakkan/shared';
import type { AgentRunner } from '../agents/runner.js';
import { terminalFeedback } from '../agents/terminal-feedback.js';
import { transcriptTail } from '../agents/claude-transcript.js';
import { positionHeader } from '../agents/hook-client.js';
import type { Catalog } from '../works/catalog.js';
import { getAgent, saveNativePosition, saveNativeSession } from '../db/agents.js';
import { fail } from '../works/paths.js';
import { register } from './register.js';

export function terminalRoutes(app: FastifyInstance, works: Catalog, runner: AgentRunner) {
  const pending = new Map<string, Promise<unknown>>();
  function identify(body: { work: string; agent: string; session: string; file?: string | null }, kind: Agent['kind']) {
    const h = works.get(body.work);
    if (h.work.archived_at || getAgent(h, body.agent).kind !== kind) fail(404, '找不到終端對話');
    const row =
      h.db
        .prepare(`SELECT id FROM sessions WHERE agent_id=? AND fork_pending=0 AND native_session_id IN (?,?)`)
        .get(body.agent, body.session, body.file ?? null) ?? fail(404, '找不到終端對話');
    const id = String(row.id);
    const native = kind === 'pi' ? (body.file ?? body.session) : body.session;
    if (kind === 'pi' && body.file) saveNativeSession(h, id, native);
    return { h, id, native, key: `${h.id}:${id}` };
  }
  // Receipt/cursor deduplication belongs to terminalFeedback, after all earlier deliveries have committed.
  async function settled<T>(key: string, run: () => Promise<T>) {
    const previous = pending.get(key) ?? Promise.resolve();
    const current = previous.then(run, run);
    pending.set(key, current);
    try {
      return await current;
    } finally {
      if (pending.get(key) === current) pending.delete(key);
    }
  }
  register(app, 'handoff', ({ params }) => runner.terminal.handoff(works.get(params.id), params.session_id));
  register(app, 'claudeStop', async ({ body }) => {
    const { h, id, key, native } = identify(body, 'claude-code');
    const snapshot = transcriptTail(body.transcript_path, body.session).catch(() => undefined);
    return settled(key, async () => {
      await runner.terminal.attach(h, id);
      const tail = await snapshot;
      if (tail?.position) saveNativePosition(h, id, native, tail.position);
      const input = await terminalFeedback(h, id, tail?.end, false);
      return input ? { decision: 'block', reason: input.text } : {};
    });
  });
  // pi explicitly sends an empty header for a known empty branch, and omits it on a read failure.
  function savePiPosition({ h, id, native }: ReturnType<typeof identify>, value: string | string[] | undefined) {
    if (value === '' || (typeof value === 'string' && /^[\w.-]{1,128}$/.test(value)))
      saveNativePosition(h, id, native, value || null);
  }
  register(app, 'piHeartbeat', async ({ body }, reply) => {
    const ref = identify(body, 'pi');
    await runner.terminal.attach(ref.h, ref.id, true);
    savePiPosition(ref, reply.request.headers[positionHeader]);
    return {};
  });
  register(app, 'piSettled', async ({ body }, reply) => {
    const ref = identify(body, 'pi');
    return settled(ref.key, async () => {
      await runner.terminal.attach(ref.h, ref.id, true);
      savePiPosition(ref, reply.request.headers[positionHeader]);
      return { input: await terminalFeedback(ref.h, ref.id, body, true) };
    });
  });
}
