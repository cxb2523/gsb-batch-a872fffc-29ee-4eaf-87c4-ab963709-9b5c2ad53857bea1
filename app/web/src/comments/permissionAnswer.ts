import { api } from '../api/client';
import { ApiError } from '../api/apiError';
import { dismissPermission } from '../api/workspace';

export async function answerPermission(
  workId: string,
  requestId: string,
  optionId: string,
  value?: string,
): Promise<'answered' | 'ended'> {
  try {
    await api('answerPermission', {
      params: { id: workId, request_id: requestId },
      body: { option_id: optionId, ...(value !== undefined && { value }) },
    });
    dismissPermission(requestId);
    return 'answered';
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      dismissPermission(requestId);
      return 'ended';
    }
    throw error;
  }
}
