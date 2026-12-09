import sakkan from './pi-extension.js';

export const positionStatus = 'sakkan.nativePosition';
export const forkCommandEnv = 'SAKKAN_PI_FORK_COMMAND';
export const missingPosition = '找不到複製時的位置，這個副本不能接著原本的對話，請開新的 session';
type Position = { session: string; leafId: string | null };
export function piPosition(status: unknown): Position | undefined {
  if (typeof status !== 'string') return;
  try {
    const p = JSON.parse(status);
    if (
      p &&
      typeof p.session === 'string' &&
      p.session &&
      (p.leafId === null || (typeof p.leafId === 'string' && p.leafId))
    )
      return p;
  } catch {
    /* Missing/malformed status is not evidence of an empty session. */
  }
}

type Context = {
  sessionManager: { getSessionFile(): string | undefined; getSessionId(): string; getLeafId(): string | null };
  ui: { setStatus(key: string, text: string): void };
};
type ForkContext = Context & {
  sessionManager: { getBranch(): { id: string }[] };
  fork(id: string, options: { position: 'at' }): Promise<{ cancelled: boolean }>;
};
// Managed-only entry point. Native RPC has no leaf-only query; setStatus is a
// one-way RPC event, and pi runs these handlers before its agent_settled event.
export default function managedPi(
  pi: Parameters<typeof sakkan>[0] & {
    on(event: 'session_start' | 'agent_settled', fn: (event: unknown, ctx: Context) => void): void;
    registerCommand(
      name: string,
      command: { description: string; handler(position: string, ctx: ForkContext): Promise<void> },
    ): void;
  },
) {
  sakkan(pi);
  const report = (_: unknown, { sessionManager: sm, ui }: Context) => {
    const session = sm.getSessionFile() ?? sm.getSessionId();
    const leafId = sm.getLeafId();
    ui.setStatus(positionStatus, JSON.stringify({ session, leafId }));
  };
  pi.on('session_start', report);
  pi.on('agent_settled', report);
  // Only a pending copy needs this operation, and only until the first fork.
  // Native RPC can fork *before* a user, but cannot fork *at* an arbitrary entry.
  const name = process.env[forkCommandEnv];
  delete process.env[forkCommandEnv];
  if (name)
    pi.registerCommand(name, {
      description: '在副本停的位置分岔',
      async handler(position, ctx) {
        if (!ctx.sessionManager.getBranch().some((entry) => entry.id === position)) throw Error(missingPosition);
        await ctx.fork(position, { position: 'at' });
      },
    });
}

// get_entries(since) is in append order, including abandoned paths. Native
// fork stops at the user entry's *parent*. Its parent must be exactly the cutoff.
type Entry = { id: string; parentId: string | null; type: string; message?: { role: string } };
export type PiForkPlan = { type: 'clone' } | { type: 'fork' | 'at'; entryId: string };
export function piForkEntry(data: Record<string, unknown>, position: string): PiForkPlan | undefined {
  if (typeof data.leafId !== 'string' || !Array.isArray(data.entries)) return;
  if (data.leafId === position) return { type: 'clone' };
  const byId = new Map<string, Entry>(data.entries.map((entry: Entry) => [entry.id, entry]));
  let cursor: string | null = data.leafId;
  while (cursor !== null) {
    const entry = byId.get(cursor);
    if (!entry) return;
    byId.delete(cursor);
    if (entry.parentId === position) {
      if (entry.type === 'message' && entry.message?.role === 'user') return { type: 'fork', entryId: cursor };
      return { type: 'at', entryId: position };
    }
    cursor = entry.parentId;
  }
}
