import type { Work } from '@sakkan/shared';

type View = NonNullable<Work['viewport_json']>;

/** The workspace owns the debounce timer; page hide and work switches can flush the same queue. */
export function createViewSaver(saveView: (id: string, view: View) => Promise<unknown>) {
  // Each queueView call gets a distinct entry, even if the same coordinates are revisited.
  type Entry = { view: View };
  const pending = new Map<string, Entry>();
  const writing = new Map<string, { entry: Entry; done: Promise<void> }>();

  async function flushWork(id: string): Promise<void> {
    const entry = pending.get(id);
    if (!entry) return;
    const previous = writing.get(id);
    if (previous) {
      if (previous.entry === entry) return previous.done;
      // Never let an older PATCH arrive after a newer one for this work.
      await previous.done.catch(() => {});
      return flushWork(id);
    }
    const done = Promise.resolve()
      .then(() => saveView(id, entry.view))
      .then(() => {
        if (pending.get(id) === entry) pending.delete(id);
      })
      .finally(() => writing.delete(id));
    writing.set(id, { entry, done });
    return done;
  }

  return {
    queueView(id: string, view: View) {
      pending.set(id, { view });
    },
    async flushView() {
      await Promise.all(Array.from(pending.keys(), flushWork));
    },
  };
}

/** Cover capture/upload is optional; keep viewport and background errors on their normal path. */
export async function saveCoverSafely(cover: () => Promise<void>, notify: (message: string) => void) {
  try {
    await cover();
  } catch (error) {
    notify(error instanceof Error ? `作品封面儲存失敗：${error.message}` : '作品封面儲存失敗');
  }
}

type Navigation = {
  getWork: () => string | undefined;
  /** Load and install a scene using the normal switch path (including per-work comment drafts). */
  open: (id: string) => Promise<void>;
  /** Copy settings from the given work, if any. Only create; navigation owns the subsequent open. */
  create: (previous: string | undefined) => Promise<Pick<Work, 'id'>>;
  lists: () => Promise<readonly Pick<Work, 'id' | 'archived_at'>[]>;
};

export function createWorkNavigation({ getWork, open, create, lists }: Navigation) {
  let intent = 0;
  let switching = Promise.resolve();
  function atSafePoint(fn: () => Promise<void>) {
    const done = switching.then(fn);
    switching = done.catch(() => {}); // A failed switch still releases the next one.
    return done;
  }
  async function openIfLatest(id: string, order: number) {
    if (order === intent && getWork() !== id) await open(id);
  }

  return {
    openWork(id: string) {
      const order = ++intent;
      return atSafePoint(() => openIfLatest(id, order));
    },
    async newWork() {
      const order = ++intent;
      const work = await create(getWork());
      return atSafePoint(() => openIfLatest(work.id, order));
    },
    /** Both a successful archive request and an accepted archive event pass the pre-archive row index. */
    async afterArchive(id: string, position: number) {
      const order = intent;
      const current = getWork() === id;
      const rows = await lists();
      if (!current) return;
      await atSafePoint(async () => {
        // The other notification or a user selection may already have switched away.
        if (getWork() !== id || order !== intent) return;
        const active = rows.filter((row) => row.id !== id && !row.archived_at);
        const next = active[Math.max(0, Math.min(position, active.length - 1))] ?? (await create(id));
        await openIfLatest(next.id, order);
      });
    },
  };
}
