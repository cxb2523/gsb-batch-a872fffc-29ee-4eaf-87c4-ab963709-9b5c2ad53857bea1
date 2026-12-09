import { setTimeout as delay } from 'node:timers/promises';
import { launchLocalChrome } from '../platform/chrome.js';
import type { Browser } from 'playwright-core';
import type { SnapshotBrowser } from './queue.js';

const readyTimeout = 10_000;

function isAllowedSnapshotRequest(pageUrl: string, allowedOrigin: string, reqUrl: string, isNavigation: boolean) {
  if (isNavigation && reqUrl !== pageUrl) return false;
  let parsed: URL;
  try {
    parsed = new URL(reqUrl);
  } catch {
    return false;
  }
  if (parsed.protocol === 'data:' || parsed.protocol === 'blob:') return true;
  return allowedOrigin !== 'null' && parsed.origin === allowedOrigin;
}

export async function launchSnapshotBrowser(): Promise<SnapshotBrowser | undefined> {
  const browser = await launchLocalChrome();
  if (browser) return snapshotBrowser(browser);
}

export function snapshotBrowser(browser: Browser, settle = () => delay(1000)): SnapshotBrowser {
  return {
    isConnected: () => browser.isConnected(),
    close: () => browser.close(),
    async capture(url, viewport, onMeasure) {
      // scrollHeight includes the viewport; start below the minimum card height to measure short documents too.
      const context = await browser.newContext({
        viewport: onMeasure ? { ...viewport, height: 1 } : viewport,
        acceptDownloads: false,
        serviceWorkers: 'block',
      });
      try {
        const page = await context.newPage();
        let pageError: Error | undefined;
        page.once('pageerror', () => {
          pageError = new Error('網頁執行 JavaScript 時發生錯誤');
        });
        const allowedOrigin = new URL(url).origin;
        // Keep top-level navigation on the preview and block all external network requests during snapshots.
        await context.route('**/*', (route) => {
          const req = route.request();
          return isAllowedSnapshotRequest(url, allowedOrigin, req.url(), req.isNavigationRequest())
            ? route.continue()
            : route.abort();
        });
        const end = performance.now() + readyTimeout;
        const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: readyTimeout });
        if (!response?.ok()) throw new Error(`網頁回應 ${response?.status() ?? '無'}`);
        await page.waitForFunction(
          () => (window as Window & { __sakkanReady?: boolean }).__sakkanReady === true,
          undefined,
          { timeout: Math.max(1, end - performance.now()) },
        );
        await settle();
        if (pageError) throw pageError;
        if (onMeasure) {
          const height = Math.max(
            200,
            Math.min(4000, await page.evaluate(() => document.documentElement.scrollHeight)),
          );
          onMeasure(height);
          const scale = viewport.width > 2048 ? 2048 / Math.max(viewport.width, height) : 1;
          if (scale < 1) {
            // Preserve the measured line breaks when the thumbnail viewport shrinks.
            await page.evaluate((zoom) => {
              document.documentElement.style.zoom = String(zoom);
            }, scale);
          }
          await page.setViewportSize({ width: Math.round(viewport.width * scale), height: Math.round(height * scale) });
        }
        const png = await page.screenshot({ type: 'png', timeout: readyTimeout });
        if (pageError) throw pageError;
        return png;
      } finally {
        await context.close();
      }
    },
  };
}
