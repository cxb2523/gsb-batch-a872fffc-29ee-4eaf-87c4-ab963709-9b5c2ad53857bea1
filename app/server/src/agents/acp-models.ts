import type { SessionConfigOption, SessionConfigSelectOption } from '@agentclientprotocol/sdk/unstable';
import type { ModelCatalog, ModelChoice } from '@sakkan/shared';
import { AgentFailure } from './adapter.js';
import { changeModel, ModelDefaultUnavailable } from './model-control.js';

type LegacyModels = {
  currentModelId: string;
  availableModels: { modelId: string; name: string; description?: string | null }[];
};
export type ModelState = { configOptions?: SessionConfigOption[] | null; models?: LegacyModels | null };
type Change = (id: string, value: string) => Promise<ModelState>;

type SelectOption = Extract<SessionConfigOption, { type: 'select' }>;
const select = (state: ModelState, category: 'model' | 'thought_level') =>
  state.configOptions?.find(
    (option): option is SelectOption =>
      option.type === 'select' && option.category === category && option.id !== 'mode',
  );
function values(option: ReturnType<typeof select>): SessionConfigSelectOption[] {
  return option?.options.flatMap((value) => ('options' in value ? value.options : [value])) ?? [];
}
function current(state: ModelState): ModelChoice {
  return {
    model: select(state, 'model')?.currentValue ?? state.models?.currentModelId ?? null,
    effort: select(state, 'thought_level')?.currentValue ?? null,
  };
}

export class AcpModels {
  private state: ModelState = {};
  private baseline: ModelChoice | undefined;
  private readonly efforts = new Map<string, string[]>();
  constructor(
    private setConfig: Change,
    private setLegacy: (model: string) => Promise<void>,
  ) {}

  update(state: ModelState, fresh = false) {
    this.state = { ...this.state, ...state };
    const { model } = current(this.state);
    if (model)
      this.efforts.set(
        model,
        values(select(this.state, 'thought_level')).map(({ value }) => value),
      );
    if (fresh) this.baseline = current(this.state);
  }
  get needsProbe() {
    return values(select(this.state, 'model')).some(({ value }) => !this.efforts.has(value));
  }
  // Only a disposable, unprompted session may switch models for discovery.
  async probeCatalog() {
    for (const { value } of values(select(this.state, 'model'))) {
      if (!this.efforts.has(value)) await this.set('model', value);
    }
    return this.catalog();
  }
  catalog(): ModelCatalog {
    const { model, effort } = this.baseline ?? {};
    const modelOption = select(this.state, 'model');
    const models = modelOption
      ? values(modelOption).map(({ value, name, description }) => ({
          id: value,
          name,
          ...(description?.trim() && { detail: description }),
          efforts: this.efforts.get(value) ?? [],
        }))
      : (this.state.models?.availableModels ?? []).map(({ modelId, name, description }) => ({
          id: modelId,
          name,
          ...(description?.trim() && { detail: description }),
          efforts: this.efforts.get(modelId) ?? [],
        }));
    return { models, ...(model && { current: { model, effort: effort ?? null } }) };
  }
  private async set(category: 'model' | 'thought_level', value: string) {
    const option = select(this.state, category);
    if (option) {
      if (option.currentValue === value) return;
      if (!values(option).some((entry) => entry.value === value)) throw new AgentFailure('agent 沒有提供這個選項');
      this.update(await this.setConfig(option.id, value));
    } else if (category === 'model' && this.state.models) {
      const models = this.state.models;
      if (models.currentModelId === value) return;
      if (!models.availableModels.some((entry) => entry.modelId === value))
        throw new AgentFailure('agent 沒有提供這個模型');
      await this.setLegacy(value);
      this.update({ models: { ...models, currentModelId: value } });
    }
    const applied = current(this.state);
    if ((category === 'model' ? applied.model : applied.effort) !== value)
      throw new AgentFailure('agent 未套用指定的選項');
  }
  async apply(choice: ModelChoice, defaultModel?: () => Promise<ModelCatalog['current']>) {
    if (!this.baseline && (!choice.model || !choice.effort)) {
      // A resumed session can report its own override, not the agent default.
      this.baseline = await defaultModel?.().catch(() => undefined);
      if (!choice.model && !this.baseline?.model)
        throw new ModelDefaultUnavailable('無法確認 agent 的預設模型，請重試或指定模型');
    }
    const before = current(this.state);
    const model = choice.model ?? this.baseline?.model;
    const effort = choice.effort ?? (model === this.baseline?.model ? this.baseline?.effort : undefined);
    let warning: AgentFailure | undefined;
    await changeModel(
      async () => {
        if (model && model !== before.model) await this.set('model', model);
        if (!effort) return;
        const option = select(this.state, 'thought_level');
        if (option && values(option).some(({ value }) => value === effort)) await this.set('thought_level', effort);
        else if (choice.effort)
          warning = new AgentFailure(
            option ? '此模型不支援指定的思考強度，使用 agent 目前的強度' : '此模型沒有思考強度選項',
          );
      },
      async () => {
        const actual = current(this.state);
        if (before.model && actual.model !== before.model) await this.set('model', before.model);
        if (before.effort && current(this.state).effort !== before.effort)
          await this.set('thought_level', before.effort);
      },
    );
    return warning;
  }
}
