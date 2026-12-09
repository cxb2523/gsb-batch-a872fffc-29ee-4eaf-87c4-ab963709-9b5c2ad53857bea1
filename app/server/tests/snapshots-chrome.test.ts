import { expect } from 'vitest';
import sharp from 'sharp';
import { createSandbox, listenSandbox } from '../src/sandbox/server.js';
import { SnapshotQueue } from '../src/snapshots/queue.js';
import { launchSnapshotBrowser } from '../src/snapshots/chrome.js';
import { filePath, fileRecord } from '../src/blobs/store.js';
import { test } from './fixture.js';
import { placePage } from './page-fixture.js';

test.skipIf(process.env.SAKKAN_TEST_CHROME !== '1')(
  'saves a PNG from a page rendered in installed Chrome',
  async ({ f }) => {
    const sandbox = createSandbox(f.works, { port: 0 });
    const origin = await listenSandbox(sandbox, 0);
    const logs: string[] = [];
    const queue = new SnapshotQueue(f.works, origin, launchSnapshotBrowser, (message) => logs.push(message));
    try {
      const h = f.works.get(f.works.create().id);
      queue.start();
      const { version: broken } = await placePage(h, '<script>throw new Error("test page failure")</script>');
      const page =
        '<html><head><style>body{background:#305090}</style></head><body><script>setTimeout(() => document.body.style.background="#e04020", 150)</script></body></html>';
      const { version } = await placePage(h, page, { design: { width: 320, height: 200 } });
      await queue.drain();
      const query = h.db.prepare('SELECT poster_sha FROM versions WHERE id=?');
      expect(logs).toEqual([expect.stringContaining(broken.id)]);
      expect(query.get(broken.id)?.poster_sha).toBeNull();
      const sha = query.get(version.id)?.poster_sha;
      expect(sha).toMatch(/^[a-f0-9]{64}$/);
      const file = fileRecord(h, String(sha));
      expect(file).toMatchObject({ mime: 'image/png', width: 320, height: 200 });
      const pixel = await sharp(filePath(h, file))
        .extract({ left: 0, top: 0, width: 1, height: 1 })
        .removeAlpha()
        .raw()
        .toBuffer();
      expect([...pixel]).toEqual([224, 64, 32]);
      console.log(`Chrome PNG ${file.width}×${file.height}, ${file.bytes} bytes, RGB ${[...pixel].join(',')}`);
      console.log('故障頁只記錄一次，下一頁已存 poster。');
    } finally {
      await queue.close();
      await sandbox.close();
    }
  },
  45000,
);
