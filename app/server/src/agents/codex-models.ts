import type { ModelCatalog } from '@sakkan/shared';
import { AgentFailure } from './adapter.js';
import type { CodexRpc } from './codex-rpc.js';

type Model = {
  model: string;
  displayName: string;
  description: string;
  isDefault: boolean;
  defaultReasoningEffort: string | null;
  supportedReasoningEfforts: { reasoningEffort: string }[];
};
type Page = { data: Model[]; nextCursor: string | null };
type Config = { model: string | null; model_reasoning_effort: string | null };
export async function codexModels(rpc: CodexRpc, cwd: string) {
  const { config } = await rpc.request<{ config: Config }>('config/read', { cwd });
  const all: Model[] = [];
  const seen = new Set<string>();
  let page: Page;
  let cursor: string | null = null;
  do {
    page = await rpc.request<Page>('model/list', cursor ? { cursor } : {});
    all.push(...page.data);
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new AgentFailure('Codex 的模型清單無法讀取');
    if (cursor) seen.add(cursor);
  } while (cursor);
  // `model` is the identifier accepted by turn/start (id identifies the catalog row).
  const model = config.model ?? all.find((m) => m.isDefault)?.model;
  const effort = config.model_reasoning_effort ?? all.find((m) => m.model === model)?.defaultReasoningEffort ?? null;
  const catalog: ModelCatalog = {
    models: all.map((m) => ({
      id: m.model,
      name: m.displayName || m.model,
      ...(m.description?.trim() && { detail: m.description }),
      efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort),
    })),
    ...(model && { current: { model, effort } }),
  };
  // Custom providers can run the configured model even when model/list only returns OpenAI models.
  if (config.model && !catalog.models.some((entry) => entry.id === config.model)) {
    catalog.models.push({ id: config.model, name: config.model, efforts: ['low', 'medium', 'high', 'xhigh'] });
  }
  return {
    catalog,
    defaultEffort: (id: string) =>
      config.model_reasoning_effort ?? all.find((m) => m.model === id)?.defaultReasoningEffort ?? null,
  };
}
