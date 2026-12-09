import { renameSync, rmSync } from 'node:fs';
import type { WorkHandle } from '../works/catalog.js';
import type { PendingFiles } from '../blobs/store.js';
import { mutation, type Notify } from './events.js';

export function withMessageFiles<T>(h: WorkHandle, run: (notify: Notify, pending: PendingFiles) => T) {
  const pending: PendingFiles = new Map();
  const published: string[] = [];
  try {
    return mutation(
      h,
      (notify) => {
        const result = run(notify, pending);
        // Only newly staged files are in this map; deduplicated files already exist.
        for (const [path, tmp] of pending) {
          renameSync(tmp, path);
          published.push(path);
        }
        return result;
      },
      () => {
        // COMMIT succeeded. Even if a listener throws, committed references must keep their files.
        published.length = 0;
      },
    );
  } finally {
    for (const path of published) rmSync(path, { force: true });
    for (const tmp of pending.values()) rmSync(tmp, { force: true });
  }
}
