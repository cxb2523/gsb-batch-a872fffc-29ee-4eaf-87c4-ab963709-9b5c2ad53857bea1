import type { AgentContext } from './adapter.js';

type Dialog = { method?: string; title?: string; message?: string; options?: string[]; timeout?: number };
const cancelled = { cancelled: true } as const;
export async function piPermission(dialog: Dialog, ask: AgentContext['ask'], signal: AbortSignal) {
  const { method, title, message, options, timeout } = dialog;
  const prompt = { title: `pi 想問你：${title ?? ''}`, detail: message ?? '', signal, timeout_ms: timeout };
  if (method === 'confirm') {
    const choice = await ask({
      ...prompt,
      kind: 'confirm',
      options: [
        { id: 'yes', label: '是', role: 'allow' },
        { id: 'no', label: '否', role: 'deny' },
      ],
    });
    return choice === null ? cancelled : { confirmed: choice === 'yes' };
  }
  if (method === 'select' && options?.length) {
    const choice = await ask({
      ...prompt,
      kind: 'select',
      options: options.map((label, index) => ({ id: String(index), label, role: 'choice' })),
    });
    if (choice !== null) return { value: options[Number(choice)] };
  }
  return cancelled;
}
