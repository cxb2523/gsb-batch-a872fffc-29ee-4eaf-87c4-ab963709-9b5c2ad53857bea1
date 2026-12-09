import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/apiError';

const { api, dismissPermission } = vi.hoisted(() => ({ api: vi.fn(), dismissPermission: vi.fn() }));
vi.mock('../src/api/client', () => ({ api }));
vi.mock('../src/api/workspace', () => ({ dismissPermission }));
import { answerPermission } from '../src/comments/permissionAnswer';

afterEach(() => {
  api.mockReset();
  dismissPermission.mockReset();
});

describe('permission answers', () => {
  it('posts the selected option id and removes the answered request', async () => {
    api.mockResolvedValue({});
    await expect(answerPermission('work-1', 'request-1', 'allow')).resolves.toBe('answered');
    expect(api).toHaveBeenCalledWith('answerPermission', {
      params: { id: 'work-1', request_id: 'request-1' },
      body: { option_id: 'allow' },
    });
    expect(dismissPermission).toHaveBeenCalledWith('request-1');
  });
  it('collapses a request that the server already ended with 409', async () => {
    api.mockRejectedValue(new ApiError('這個詢問已經結束', 409));
    await expect(answerPermission('work-1', 'request-1', 'deny')).resolves.toBe('ended');
    expect(dismissPermission).toHaveBeenCalledWith('request-1');
  });
  it('keeps retryable failures visible', async () => {
    api.mockRejectedValue(new Error('網路失敗'));
    await expect(answerPermission('work-1', 'request-1', 'allow')).rejects.toThrow('網路失敗');
    expect(dismissPermission).not.toHaveBeenCalled();
  });
});
