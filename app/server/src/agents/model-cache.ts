import { modelCatalogSchema, type ModelCatalog, type Agent } from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { fail } from '../works/paths.js';
import type { AgentAdapter } from './adapter.js';
import { publicError } from './adapter.js';

const ttl = 600_000;
type Entry = { pending: Promise<ModelCatalog>; expires: number };

export class ModelCache {
  private entries = new Map<string, Entry>();

  get(h: WorkHandle, agentId: Agent['id'], adapter: AgentAdapter, live?: () => Promise<ModelCatalog | undefined>) {
    const key = `${h.id}:${agentId}`;
    const now = Date.now();
    for (const [id, entry] of this.entries) if (entry.expires <= now) this.entries.delete(id);
    const existing = this.entries.get(key);
    if (existing) return existing.pending;
    if (this.entries.size >= 128) this.entries.delete(this.entries.keys().next().value!);
    const entry: Entry = {
      expires: Infinity,
      pending: Promise.resolve()
        .then(async () => {
          const active = await live?.();
          if (active?.current) return active;
          const independent = await adapter.listModels({ cwd: h.agentDir });
          // A resumed session may know its model options but not the user's default.
          return active ? { ...active, current: independent.current } : independent;
        })
        .then((data) => {
          const catalog = modelCatalogSchema.parse(data);
          entry.expires = Date.now() + ttl;
          return catalog;
        })
        .catch((error: unknown) => {
          if (this.entries.get(key) === entry) this.entries.delete(key);
          return fail(503, publicError(error));
        }),
    };
    this.entries.set(key, entry);
    return entry.pending;
  }
}
