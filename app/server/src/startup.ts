import { randomBytes } from 'node:crypto';
import { relative } from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { EnvironmentProofError, verifiedPost } from './agents/hook-client.js';
import { API_PORT, HOST, HTML_PORT } from '@sakkan/shared';
import { createServer, setupServer } from './http/app.js';
import {
  loadKeys,
  loginTicketEndpoint,
  newKeys,
  readLauncherSecret,
  setBrowserCookie,
  type Keys,
} from './http/security.js';
import type { FolderControl } from './http/folders.js';
import { openBrowser as defaultOpenBrowser } from './platform/open-browser.js';
import { createSandbox, listenSandbox } from './sandbox/server.js';
import { launchSnapshotBrowser } from './snapshots/chrome.js';
import { SnapshotQueue } from './snapshots/queue.js';
import { DebugLog, debugError } from './debug-log.js';
import { prepareEnvironment, readSelection, type FolderSelection } from './works/environment.js';
import { checkMove, FolderChange } from './works/folder-change.js';
import { directPath, fail, inside } from './works/paths.js';
import { settingsName, workFolders } from './works/storage-migration.js';
import type { Catalog } from './works/catalog.js';

const originFor = (port: number) => `http://${HOST}:${port}`;
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;
const message = (error: unknown) => (error instanceof Error ? error.message : '無法存取檔案或資料夾');
async function requestTicket(port: number, launcherSecret: string): Promise<unknown> {
  const { status, value } = await verifiedPost(originFor(port), launcherSecret, loginTicketEndpoint, {
    scope: 'launcher',
    timeoutMs: 3000,
    responseLimit: 4096,
  });
  if (status !== 200) throw new Error(`登入網址請求失敗（${status}）`);
  return (value as { path?: unknown } | null)?.path;
}
type StartupResult = { code: 0; close?: () => Promise<void> } | { code: 1; close?: never };
function occupied(port: number): StartupResult {
  console.error(`${port} 已被別的程式使用，請先關掉它`);
  return { code: 1 };
}
type Options = {
  apiPort?: number;
  htmlPort?: number;
  requestLoginPath?: typeof requestTicket;
  openBrowser?: typeof defaultOpenBrowser;
  select?: FolderControl['select'];
  adapters?: NonNullable<Parameters<typeof createServer>[1]>['adapters'];
};
async function waitingForSetup(port: number) {
  try {
    const r = await fetch(`${originFor(port)}/api/health`, { redirect: 'error', signal: AbortSignal.timeout(1500) });
    await r.body?.cancel();
    return r.status === 503 && r.headers.get('x-sakkan-mode') === 'setup';
  } catch {
    return false;
  }
}
export async function startup(args = process.argv.slice(2), options: Options = {}): Promise<StartupResult> {
  const { apiPort = API_PORT, requestLoginPath = requestTicket, openBrowser = defaultOpenBrowser } = options;
  const selection = readSelection(args),
    debug = args.includes('--debug'),
    open = args.includes('--open');
  async function openPage(url: string) {
    try {
      await openBrowser(url);
    } catch (e) {
      if (debug) debugError(e, '無法開啟預設瀏覽器');
      else console.warn(`無法開啟預設瀏覽器，請手動開啟登入網址：${url}`);
    }
  }
  if (open && selection.source === 'setup' && apiPort && (await waitingForSetup(apiPort))) {
    console.log('Sakkan 正在等待設定資料夾，請到已開啟的網頁完成設定');
    await openPage(`${originFor(apiPort)}/`);
    return { code: 0 };
  }
  const launcherSecret =
    open && selection.source !== 'setup' ? readLauncherSecret(directPath(selection.worksDir, settingsName)) : undefined;
  if (launcherSecret !== undefined) {
    let path: unknown;
    try {
      path = await requestLoginPath(apiPort, launcherSecret);
      if (typeof path !== 'string' || !/^\/login\?code=[0-9a-f]{32}$/.test(path)) return occupied(apiPort);
    } catch (error) {
      if (error instanceof EnvironmentProofError) {
        console.error(`${apiPort}：${error.message}`);
        return { code: 1 };
      }
      if (errorCode(error) !== 'ECONNREFUSED') return occupied(apiPort);
    }
    if (typeof path === 'string') {
      if (debug) {
        console.error('Sakkan 已經開著。要用除錯模式，請先關掉原本的 Sakkan 視窗再點一次。');
        return { code: 1 };
      }
      await openPage(`${originFor(apiPort)}${path}`);
      return { code: 0 };
    }
  }
  const service = new Service(options, args.includes('--dev'), debug);
  try {
    const generation = await service.start(selection);
    service.watch();
    const url = `${originFor(service.apiPort)}${generation.loginPath}`;
    console.log(`請在本機瀏覽器開啟一次性登入網址：${url}`);
    if (open) await (generation.log ? generation.log.run(() => openPage(url)) : openPage(url));
    return { code: 0, close: () => service.close() };
  } catch (e) {
    await service.close();
    if (open && errorCode(e) === 'EADDRINUSE') return occupied((e as { port: number }).port);
    if (!debug) throw e;
    console.error('Sakkan 啟動失敗：' + message(e));
    return { code: 1 };
  }
}

type Generation = {
  app: FastifyInstance;
  selection: FolderSelection;
  keys: Keys;
  loginPath: string;
  log?: DebugLog;
  works?: Catalog;
  close: () => Promise<void>;
};
function pinSessions(works: Catalog, next: FolderSelection, move: boolean) {
  const seen = new Set<string>();
  for (const h of works.workHandles()) {
    seen.add(h.folder);
    if (move) {
      for (const row of h.db.prepare('SELECT DISTINCT agent_dir FROM sessions WHERE agent_dir IS NOT NULL').all())
        if (inside(works.env.root, String(row.agent_dir))) fail(409, '無法移動包含既有對話環境的作品資料夾');
    }
    if (relative(works.env.agentDir, next.agentDir))
      h.db.prepare('UPDATE sessions SET agent_dir=? WHERE agent_dir IS NULL').run(works.env.agentDir);
  }
  if (workFolders(works.env.root).some((f) => !seen.has(f))) fail(409, '有作品資料庫無法開啟，請檢查後重試');
}
class Service {
  apiPort: number;
  private htmlPort: number;
  private current?: Generation;
  private pending?: Promise<void>;
  private busy = false;
  private shuttingDown = false;
  private restartError?: string;
  constructor(
    private options: Options,
    private dev: boolean,
    private debug: boolean,
  ) {
    this.apiPort = options.apiPort ?? API_PORT;
    this.htmlPort = options.htmlPort ?? HTML_PORT;
  }
  private signal = () => {
    void this.close().catch(() => {
      console.error('Sakkan 關閉失敗');
      process.exitCode = 1;
    });
  };
  private exit = () => this.current?.works?.close();
  private fatal = (e: Error, origin: string) => {
    this.current?.log?.run(() => debugError(e, `未接住的錯誤 ${origin}`));
    process.stdout.write('', () => process.exit(1));
  };
  watch() {
    process.once('SIGINT', this.signal);
    process.once('SIGTERM', this.signal);
    process.once('exit', this.exit);
    if (this.debug) process.on('uncaughtException', this.fatal);
  }
  async close() {
    this.shuttingDown = true;
    process.off('SIGINT', this.signal);
    process.off('SIGTERM', this.signal);
    process.off('exit', this.exit);
    process.off('uncaughtException', this.fatal);
    await this.pending;
    await this.current?.close();
  }
  private control(): FolderControl {
    return {
      select: this.options.select,
      error: () => {
        const reason = this.restartError;
        this.restartError = undefined;
        return reason;
      },
      change: (next, move, reply) => this.change(next, move, reply),
    };
  }
  async start(selection: FolderSelection, seed?: Keys, transition?: string) {
    const env = selection.source === 'setup' ? undefined : prepareEnvironment(selection);
    const keys = env ? loadKeys(env.platform, seed) : (seed ?? newKeys());
    const log = this.debug ? new DebugLog(env?.platform) : undefined;
    const launch = async () => {
      const normal = env
        ? await createServer(env, {
            dev: this.dev,
            keys,
            transition,
            port: this.apiPort,
            htmlPort: () => this.htmlPort,
            folders: this.control(),
            debug: log,
            adapters: this.options.adapters,
          })
        : undefined;
      const { app, loginPath } =
        normal ?? (await setupServer(selection, keys, this.control(), this.dev, this.apiPort, log));
      const sandbox =
        normal &&
        createSandbox(normal.works, {
          dev: this.dev,
          port: this.htmlPort,
          apiPort: () => this.apiPort || API_PORT,
          log,
        });
      let snapshots: SnapshotQueue | undefined;
      const close = async () => {
        try {
          await snapshots?.close();
        } finally {
          try {
            await Promise.all([sandbox?.close(), app.close()]);
          } finally {
            log?.close();
          }
        }
      };
      try {
        if (sandbox && normal) {
          const origin = await listenSandbox(sandbox, this.htmlPort);
          this.htmlPort = Number(new URL(origin).port);
          snapshots = new SnapshotQueue(
            normal.works,
            origin,
            launchSnapshotBrowser,
            log ? (msg) => log.emit('錯誤', msg) : undefined,
          );
          snapshots.start();
        }
        const origin = await app.listen({ host: HOST, port: this.apiPort });
        this.apiPort = Number(new URL(origin).port);
        normal?.recoverOrphanPermissions();
        normal?.recoverQueued();
        return (this.current = { app, loginPath, keys, selection, works: normal?.works, close, log });
      } catch (e) {
        await close();
        throw e;
      }
    };
    try {
      return await (log ? log.run(launch) : launch());
    } catch (e) {
      log?.close();
      throw e;
    }
  }
  private async change(next: FolderSelection, move: boolean, reply: FastifyReply) {
    const old = this.current;
    if (!old || this.busy || this.shuttingDown) fail(409, '資料夾設定正在變更');
    checkMove(old.selection, next, move);
    this.busy = true;
    if (old.selection.source === 'setup') {
      this.pending = this.setup(old, next, reply);
      try {
        await this.pending;
      } finally {
        this.busy = false;
        this.pending = undefined;
      }
      return;
    }
    try {
      if (!old.works) fail(503, '尚未設定資料夾');
      const moving = move && !!relative(old.selection.worksDir, next.worksDir);
      if (moving || relative(old.selection.agentDir, next.agentDir)) pinSessions(old.works, next, moving);
      const transition = randomBytes(16).toString('hex');
      reply.setCookie('sakkan-change', transition, { httpOnly: true, sameSite: 'strict', path: '/', maxAge: 120 });
      // Wait for the acknowledgment to reach the browser before closing SSE and both sockets.
      // If the client disconnects before the acknowledgment, no change was promised.
      reply.raw.once('close', () => {
        if (!reply.raw.writableFinished) this.busy = false;
      });
      reply.raw.once('finish', () => {
        this.pending = this.restart(old, next, move, transition).finally(() => {
          this.busy = false;
          this.pending = undefined;
        });
      });
    } catch (e) {
      this.busy = false;
      throw e;
    }
  }
  private async setup(old: Generation, next: FolderSelection, reply: FastifyReply) {
    const tx = new FolderChange();
    const retire = () => {
      if (reply.raw.destroyed) void old.close();
      else reply.raw.once('close', () => void old.close());
    };
    let released = false;
    try {
      await tx.config(next);
      // Release only the listening socket. The setup POST stays open until the replacement is ready.
      old.app.server.close();
      released = true;
      const ready = await this.start(next, old.keys);
      setBrowserCookie(reply, ready.keys.browser);
      retire();
    } catch (e) {
      await tx.rollback();
      if (released) {
        await this.start(old.selection, old.keys);
        retire();
      }
      fail(400, `無法完成資料夾設定：${message(e)}`);
    }
  }
  private async restart(old: Generation, next: FolderSelection, move: boolean, transition: string) {
    const tx = new FolderChange();
    try {
      await old.close();
      if (move) await tx.move(old.selection, next);
      await tx.config(next);
      await this.start(next, old.keys, transition);
    } catch (e) {
      this.restartError = `無法變更資料夾：${message(e)}`;
      try {
        await tx.rollback();
        await this.start(old.selection, old.keys);
      } catch (restore) {
        console.error(`${this.restartError}；無法還原服務：${message(restore)}`);
      }
      return;
    }
    try {
      await tx.finish();
    } catch (e) {
      this.restartError = `作品已移動，但未能清除舊位置的暫存備份：${message(e)}`;
    }
  }
}
