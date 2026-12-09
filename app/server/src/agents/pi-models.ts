import type { ModelCatalog } from '@sakkan/shared';
import { AgentFailure } from './adapter.js';

const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
type PiModel = {
  provider: string;
  id: string;
  name: string;
  reasoning?: boolean;
  thinkingLevels?: string[];
  thinkingLevelMap?: Record<string, unknown>;
};
function piModel(value: unknown): PiModel | undefined {
  if (!value || typeof value !== 'object') return;
  const fields = value as Partial<PiModel>;
  if (typeof fields.provider === 'string' && typeof fields.id === 'string' && typeof fields.name === 'string')
    return fields as PiModel;
}
function piModelId(model: PiModel) {
  return `${model.provider}/${model.id}`;
}
function efforts(model: PiModel) {
  const supported = Array.isArray(model.thinkingLevels)
    ? levels.filter((level) => model.thinkingLevels!.includes(level))
    : model.reasoning
      ? levels.filter((level, index) => {
          const mapped = model.thinkingLevelMap?.[level];
          return mapped !== null && (index < 5 || mapped !== undefined);
        })
      : [];
  return supported.length === 1 && supported[0] === 'off' ? [] : supported;
}
export function piModels(data: Record<string, unknown>): ModelCatalog['models'] {
  if (!Array.isArray(data.models)) throw new AgentFailure('pi 沒有回傳可用模型清單');
  return data.models.flatMap((value) => {
    const model = piModel(value);
    return model ? [{ id: piModelId(model), name: model.name, detail: model.provider, efforts: efforts(model) }] : [];
  });
}
export function piChoice(data: Record<string, unknown>): ModelCatalog['current'] {
  const model = piModel(data.model);
  if (model && typeof data.thinkingLevel === 'string') return { model: piModelId(model), effort: data.thinkingLevel };
}
export function piModelTarget(id: string) {
  const slash = id.indexOf('/');
  if (slash < 1 || slash === id.length - 1) throw new AgentFailure('pi 模型缺少 provider/id');
  return { provider: id.slice(0, slash), modelId: id.slice(slash + 1) };
}
