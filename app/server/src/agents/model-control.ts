import { AgentFailure } from './adapter.js';

class ModelRequestTimeout extends AgentFailure {}
// The requested agent default could not be confirmed; running with the old override is unsafe.
export class ModelDefaultUnavailable extends AgentFailure {}

export async function modelRequest<T>(
  work: Promise<T>,
  timeoutMessage = '向 agent 詢問或切換模型逾時',
  timeoutMs = 10_000,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ModelRequestTimeout(timeoutMessage)), timeoutMs);
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// The runner can reopen with the previous settings if the transport cannot undo a partial switch.
export class ModelRollbackFailure extends AgentFailure {}
export async function changeModel(change: () => Promise<void>, restore: () => Promise<unknown>) {
  try {
    await change();
  } catch (error) {
    // A timed-out write can still reach the agent, even after a successful restore.
    if (error instanceof ModelRequestTimeout)
      throw new ModelRollbackFailure(`${error.message}，無法確認原程序使用的設定`);
    try {
      await restore();
    } catch {
      throw new ModelRollbackFailure('agent 拒絕切換模型或思考強度，且無法在原程序還原');
    }
    throw error;
  }
}
