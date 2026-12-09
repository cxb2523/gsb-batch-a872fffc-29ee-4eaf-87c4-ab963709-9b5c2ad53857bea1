import { expect, it, vi } from 'vitest';
import { rest } from '@sakkan/shared';

it('mock work folders use local creation time and id and survive a busy-agent rename', async () => {
  vi.setSystemTime(new Date(2026, 10, 20, 15, 30));
  vi.stubGlobal('location', { search: '' });
  try {
    const { dispatch } = await import('../src/api/mock');
    const works = rest.listWorks.response.parse(await dispatch('listWorks', {}));
    const busy = works.find((w) => w.busy)!;
    expect(busy.folder).toBe(`2026-11-20_1530_${busy.id.slice(-6).toLowerCase()}`);
    const renamed = await dispatch('patchWork', { params: { id: busy.id }, body: { title: '新作品' } });
    expect(renamed).toMatchObject({ title: '新作品', folder: busy.folder });
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
