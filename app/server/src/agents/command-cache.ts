import { commandCatalogSchema, type CommandCatalog } from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { fail } from '../works/paths.js';
import { publicError, type AgentAdapter } from './adapter.js';

const ttl = 600_000;
type Entry = { pending: Promise<CommandCatalog>; expires: number };

export class CommandCache {
  private entries = new Map<string, Entry>();

  get(
    h: WorkHandle,
    agentId: string,
    adapter: AgentAdapter,
    {
      cwd = h.agentDir,
      live,
      refresh = false,
    }: {
      cwd?: string;
      live?: () => Promise<CommandCatalog | undefined>;
      refresh?: boolean;
    } = {},
  ) {
    const key = JSON.stringify([h.id, agentId, adapter.kind, cwd]);
    const existing = this.entries.get(key);
    // A refresh bypasses a completed result, but joins any discovery already in flight.
    if (existing && (existing.expires === Infinity || (!refresh && Date.now() < existing.expires)))
      return existing.pending;
    const entry: Entry = {
      expires: Infinity,
      pending: Promise.resolve()
        .then(async () => {
          const catalog =
            (await live?.()) ?? (adapter.listCommands ? await adapter.listCommands({ cwd }) : { commands: [] });
          const { commands } = commandCatalogSchema.parse(catalog);
          const names = new Set<string>();
          const unique = commands.filter(({ name }) => {
            if (names.has(name)) return false;
            names.add(name);
            return true;
          });
          entry.expires = Date.now() + ttl;
          return { commands: unique };
        })
        .catch((error: unknown) => {
          // Failed refreshes neither replace a successful result nor extend its original TTL.
          if (existing) this.entries.set(key, existing);
          else this.entries.delete(key);
          return fail(503, publicError(error));
        }),
    };
    this.entries.set(key, entry);
    return entry.pending;
  }
}
