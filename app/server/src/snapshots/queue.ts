import { isMarkdown, pageUrl } from '@sakkan/shared';
import { setPoster } from '../blobs/store.js';
import { setMarkdownHeight } from './markdown-height.js';
import type { Catalog, WorkHandle } from '../works/catalog.js';

export interface SnapshotBrowser {
  isConnected?(): boolean;
  capture(
    url: string,
    viewport: { width: number; height: number },
    onMeasure?: (height: number) => void,
  ): Promise<Buffer>;
  close(): Promise<void>;
}
type Job = { work: string; version: string };

export class SnapshotQueue {
  private readonly waiting = new Map<string, Job>();
  private capturing?: string;
  private unsubscribe?: () => void;
  private active?: Promise<void>;
  private browser?: SnapshotBrowser;
  private cooling?: Promise<void>;
  private idle?: ReturnType<typeof setTimeout>;
  private stopped = false;

  constructor(
    private readonly works: Catalog,
    private readonly origin: string,
    private readonly launch: () => Promise<SnapshotBrowser | undefined>,
    private readonly log: (message: string) => void = console.warn,
  ) {}

  start() {
    if (this.stopped || this.unsubscribe) return;
    const unsubscribeVersion = this.works.subscribe((h, event) => {
      if (event.type === 'version.created' && event.payload.mime === 'text/html') this.enqueue(h, event.payload.id);
    });
    const scanned = new WeakSet<WorkHandle>();
    const scan = (h: WorkHandle) => {
      if (scanned.has(h)) return;
      const missing = h.db.prepare("SELECT id FROM versions WHERE mime='text/html' AND poster_sha IS NULL").all();
      scanned.add(h);
      for (const row of missing) this.enqueue(h, String(row.id));
    };
    const unsubscribeOpened = this.works.subscribeOpened(scan);
    this.unsubscribe = () => {
      unsubscribeVersion();
      unsubscribeOpened();
    };
    for (const row of this.works.workHandles()) scan(row);
  }

  async drain() {
    await this.active;
  }

  async close() {
    this.stop();
    clearTimeout(this.idle);
    await this.closeBrowser();
    await this.drain();
    await this.cooling;
    // A pending launch may have acquired a browser while shutdown waited.
    await this.closeBrowser();
  }

  private stop() {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.waiting.clear();
  }

  private enqueue(h: WorkHandle, version: string) {
    if (this.stopped) return;
    clearTimeout(this.idle);
    const key = `${h.id}:${version}`;
    if (key === this.capturing) return;
    this.waiting.set(key, { work: h.id, version });
    this.active ??= Promise.resolve().then(() => this.run());
  }

  private async run() {
    await this.cooling;
    try {
      while (this.waiting.size && !this.stopped) {
        const [key, job] = this.waiting.entries().next().value!;
        this.waiting.delete(key);
        this.capturing = key;
        try {
          await this.capture(job);
        } catch (error) {
          if (!this.stopped && (error as { statusCode?: number })?.statusCode !== 409)
            this.log(`網頁版本 ${job.version} 的預覽圖拍攝失敗：${String(error)}`);
        }
      }
    } finally {
      this.capturing = undefined;
      this.active = undefined;
      if (this.browser && !this.stopped)
        this.idle = setTimeout(() => {
          this.cooling = this.closeBrowser();
        }, 60_000).unref();
    }
  }

  private async capture({ work, version }: Job) {
    const h = this.works.get(work);
    const row = h.db
      .prepare("SELECT width,height,media_json FROM versions WHERE id=? AND mime='text/html' AND poster_sha IS NULL")
      .get(version);
    if (!row) return;
    const url = pageUrl(this.origin, work, version);
    const meta = row.media_json ? JSON.parse(String(row.media_json)) : null;
    const measure =
      isMarkdown(meta) && meta.auto_height
        ? (height: number) => {
            if (!this.stopped) setMarkdownHeight(h, version, height);
          }
        : undefined;
    const viewport = {
      width: Math.min(Number(row.width ?? 1280), measure ? 8192 : 2048),
      height: Math.min(Number(row.height ?? 800), 2048),
    };
    const bytes = measure ? await this.shoot(url, viewport, measure) : await this.shoot(url, viewport);
    if (bytes && !this.stopped) await setPoster(h, version, bytes);
  }

  private async shoot(...args: Parameters<SnapshotBrowser['capture']>) {
    for (let attempt = 0; attempt < 2 && !this.stopped; attempt++) {
      const browser = (this.browser ??= await this.launch());
      if (!browser) {
        if (!this.stopped) this.log('找不到可用的 Chrome、Edge 或 SAKKAN_CHROME，已停用網頁預覽圖拍攝');
        this.stop();
        return;
      }
      if (this.stopped) return;
      try {
        return await browser.capture(...args);
      } catch (error) {
        // A broken page is not a broken browser. Only replace a disconnected browser and retry this page once.
        if (this.stopped || browser.isConnected?.() !== false) throw error;
        await this.closeBrowser();
        if (attempt === 1) throw error;
      }
    }
  }

  private async closeBrowser() {
    const browser = this.browser;
    this.browser = undefined;
    try {
      await browser?.close();
    } catch (error) {
      this.log(`網頁預覽圖瀏覽器關閉失敗：${String(error)}`);
    }
  }
}
