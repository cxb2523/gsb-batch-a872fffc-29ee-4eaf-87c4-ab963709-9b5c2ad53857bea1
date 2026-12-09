import { DatabaseSync } from 'node:sqlite';
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ulid } from 'ulid';
import {
  DEFAULT_BACKGROUND,
  type CanvasEvent,
  type WorkSummary,
  type Work,
  agentSchema,
  workSchema,
} from '@sakkan/shared';
import { fileRecord, filePath } from '../blobs/store.js';
import { openDb, transaction } from '../db/schema.js';
import { resetCopiedSessions } from '../db/agents.js';
import { agentBusy } from '../db/runtime.js';
import { getWork, insert, isBusy, now } from '../db/records.js';
import { directPath, diskName, fail } from './paths.js';
import type { environment } from './environment.js';
import { scanWorkFolders } from './storage-migration.js';

type Env = Pick<ReturnType<typeof environment>, 'agentDir' | 'root' | 'platform' | 'thumbs'>;
type WorkListener = (h: WorkHandle, event: CanvasEvent) => void;
type SummaryFlags = Pick<WorkSummary, 'unread_count' | 'busy' | 'asking'>;
function flags(db: DatabaseSync, active: boolean, readOnly = false): SummaryFlags {
  // Read-only catalog scans must also accept older work folders that have not yet been opened.
  const hasPermissions = !readOnly || db.prepare("SELECT 1 FROM sqlite_schema WHERE name='permission_requests'").get();
  return {
    unread_count: Number(db.prepare('SELECT COUNT(*) n FROM threads WHERE unread=1').get()?.n),
    busy: isBusy(db) || active,
    asking: !!hasPermissions && !!db.prepare("SELECT 1 FROM permission_requests WHERE status='pending' LIMIT 1").get(),
  };
}
function summarize(work: Work, dir: string, summary: SummaryFlags): WorkSummary {
  return { ...work, ...summary, has_cover: existsSync(directPath(dir, 'cover.webp')) };
}
class WorkChanged extends Error {
  readonly statusCode = 404;
  constructor() {
    super('作品資料庫已移走或更換，請重新整理作品清單');
  }
}
const sharedDatabase = '多個路徑共用 work.db（例如硬連結），請將作品資料夾獨立複製後再開啟';
function fileIdentity(path: string, expected?: string) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isFile()) throw new WorkChanged();
  if (stat.nlink > 1n) fail(409, sharedDatabase);
  const key = stat.ino ? `${stat.dev}:${stat.ino}` : path;
  if (expected !== undefined && expected !== key) throw new WorkChanged();
  return key;
}
function checkId(db: DatabaseSync, id: string) {
  if (db.prepare('SELECT id FROM works').get()?.id !== id) throw new WorkChanged();
}
function readExisting<T>(path: string, identity: string, read: (db: DatabaseSync) => T) {
  fileIdentity(path, identity);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    // Pin the read view, including when a sandbox lookup reads both identity and version metadata.
    db.exec('PRAGMA trusted_schema=OFF; BEGIN');
    fileIdentity(path, identity);
    return read(db);
  } finally {
    db.close();
  }
}
function openExisting(path: string, identity: string, id: string) {
  // openDb migrates. Check identity first, and never let SQLite create a replacement at a stale path.
  readExisting(path, identity, (ro) => checkId(ro, id));
  const db = openDb(`${pathToFileURL(path).href}?mode=rw`);
  try {
    fileIdentity(path, identity);
    checkId(db, id);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
function warnFolder(folder: string, error: unknown) {
  console.warn(`已略過作品資料夾 ${JSON.stringify(folder)}：${error instanceof Error ? error.message : String(error)}`);
}
function scanWork(root: string, folder: string) {
  if (!workSchema.shape.folder.safeParse(folder).success)
    throw new Error('資料夾名稱無法跨平台使用，請重新命名（可用英數字、底線或連字號）後再重新整理作品清單');
  const dir = directPath(root, folder),
    path = directPath(dir, 'work.db'),
    identity = fileIdentity(path);
  return readExisting(path, identity, (ro) => ({
    folder,
    dir,
    path,
    identity,
    work: getWork(ro, folder),
    home: ro.prepare('SELECT folder FROM works').get()?.folder === folder,
    summary: flags(ro, false, true),
  }));
}
type Scanned = ReturnType<typeof scanWork>;
function rekeyCopy(entry: Scanned) {
  const { path, folder, identity, work } = entry;
  const db = openExisting(path, identity, work.id);
  try {
    return transaction(db, () => {
      fileIdentity(path, identity);
      const time = now();
      const { changes } = db
        .prepare('UPDATE works SET id=?,folder=?,rev=rev+1,updated_at=? WHERE id=?')
        .run(ulid(), folder, time, work.id);
      if (changes) resetCopiedSessions(db, time);
      // A different catalog may already have assigned an ID. Use the row it committed; do not reset twice.
      return { ...entry, work: getWork(db, folder), summary: flags(db, false) };
    });
  } finally {
    db.close();
  }
}
const summaryEvents = new Set<CanvasEvent['type']>([
  'session.updated',
  'agent.status',
  'thread.updated',
  'permission.created',
  'permission.updated',
]);
export class WorkHandle {
  private released = false;
  touched = Date.now();
  pending = 0;
  readonly listeners = new Set<(event: CanvasEvent) => void>();
  private readonly observers = new Set<(event: CanvasEvent) => void>();
  constructor(
    readonly root: string,
    readonly agentDir: string,
    readonly folder: string,
    readonly id: string,
    readonly identity: string,
    private readonly publish?: WorkListener,
    private connection?: DatabaseSync,
  ) {}
  get isOpen() {
    return !!this.connection;
  }
  get path() {
    return directPath(this.dir, 'work.db');
  }
  observe(listener: (event: CanvasEvent) => void) {
    this.observers.add(listener);
    return () => this.observers.delete(listener);
  }
  emit(event: CanvasEvent) {
    for (const listener of this.observers) listener(event);
    this.publish?.(this, event);
    for (const send of this.listeners) send(event);
  }
  get dir() {
    return directPath(this.root, this.folder);
  }
  get db() {
    if (this.released) {
      fileIdentity(this.path, this.identity);
      throw new WorkChanged();
    }
    this.touched = Date.now();
    return (this.connection ??= openExisting(this.path, this.identity, this.id));
  }
  readPassive<T>(read: (db: DatabaseSync) => T): T {
    if (this.released) {
      fileIdentity(this.path, this.identity);
      throw new WorkChanged();
    }
    if (this.connection) return read(this.connection);
    return readExisting(this.path, this.identity, (db) => {
      checkId(db, this.id);
      return read(db);
    });
  }
  release() {
    this.released = true;
    this.close();
  }
  verified() {
    if (this.connection) {
      fileIdentity(this.path, this.identity);
      checkId(this.connection, this.id);
    } else {
      void this.db; // openExisting checks both identities before returning the connection.
    }
    return this;
  }
  get work() {
    return getWork(this.db, this.folder);
  }
  agents() {
    return this.db
      .prepare('SELECT * FROM agents')
      .all()
      .map((row) => agentSchema.parse({ ...row, work_id: this.id }));
  }
  expire() {
    if (
      this.connection &&
      !this.pending &&
      !this.listeners.size &&
      Date.now() - this.touched >= 300_000 &&
      !isBusy(this.connection)
    )
      this.close();
  }
  close() {
    const db = this.connection;
    if (!db) return;
    try {
      db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    } finally {
      db.close();
      this.connection = undefined;
    }
  }
}
export class Catalog {
  private activeId?: string;
  private readonly openListeners = new Set<(h: WorkHandle) => void>();
  private readonly opened = new WeakSet<WorkHandle>();
  private readonly handles = new Map<string, WorkHandle>();
  private readonly listeners = new Set<WorkListener>();
  private readonly summaryListeners = new Set<(summary: WorkSummary) => void>();
  private readonly summaryFlags = new Map<string, SummaryFlags>();
  private summaryTimers = new Map<string, NodeJS.Timeout>();
  private timer = setInterval(() => {
    for (const h of this.handles.values()) h.expire();
  }, 30_000).unref();
  constructor(readonly env: Env) {}
  close() {
    clearInterval(this.timer);
    this.listeners.clear();
    this.openListeners.clear();
    this.summaryListeners.clear();
    for (const timer of this.summaryTimers.values()) clearTimeout(timer);
    this.summaryTimers.clear();
    for (const h of this.handles.values()) h.release();
  }
  subscribeOpened(listener: (h: WorkHandle) => void) {
    this.openListeners.add(listener);
    return () => this.openListeners.delete(listener);
  }
  subscribe(listener: WorkListener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  subscribeSummaries(listener: (summary: WorkSummary) => void) {
    this.summaryListeners.add(listener);
    return () => {
      this.summaryListeners.delete(listener);
    };
  }
  *workHandles() {
    this.list();
    for (const h of this.handles.values()) {
      try {
        h.verified();
      } catch (error) {
        warnFolder(h.folder, error);
        this.discard(h);
        continue;
      }
      yield h;
    }
  }
  private handle(folder: string, id: string, identity: string, db?: DatabaseSync) {
    return new WorkHandle(
      this.env.root,
      this.env.agentDir,
      folder,
      id,
      identity,
      (h, event) => {
        for (const listener of this.listeners) listener(h, event);
        if (summaryEvents.has(event.type)) this.scheduleSummary(h);
      },
      db,
    );
  }
  private discard(h: WorkHandle) {
    if (this.activeId === h.id) this.activeId = undefined;
    this.handles.delete(h.id);
    this.summaryFlags.delete(h.id);
    clearTimeout(this.summaryTimers.get(h.id));
    this.summaryTimers.delete(h.id);
    try {
      h.release();
    } catch (error) {
      warnFolder(h.folder, error);
    }
  }
  private scheduleSummary(h: WorkHandle) {
    const before = this.summaryFlags.get(h.id);
    const next = flags(h.db, agentBusy(h));
    if (before?.busy === next.busy && before.unread_count === next.unread_count && before.asking === next.asking)
      return;
    this.summaryFlags.set(h.id, next);
    if (!this.summaryListeners.size || this.summaryTimers.has(h.id)) return;
    this.summaryTimers.set(
      h.id,
      setTimeout(() => {
        this.summaryTimers.delete(h.id);
        if (!this.summaryListeners.size || this.handles.get(h.id) !== h) return;
        let summary: WorkSummary;
        try {
          fileIdentity(h.path, h.identity);
          const work = h.work;
          if (work.id !== h.id) throw new WorkChanged();
          summary = summarize(work, h.dir, this.summaryFlags.get(h.id)!);
        } catch (error) {
          warnFolder(h.folder, error);
          this.discard(h);
          return;
        }
        for (const listener of this.summaryListeners) listener(summary);
      }, 200).unref(),
    );
  }
  private folder(created: Date, id: string) {
    const input = { kind: 'work' as const, created, id };
    let name = diskName(input);
    for (let i = 2; existsSync(join(this.env.root, name)); i++) name = diskName(input, i);
    return name;
  }
  private scan() {
    const byFile = new Map<string, Scanned | null>();
    for (const folder of scanWorkFolders(this.env.root)) {
      try {
        const entry = scanWork(this.env.root, folder),
          previous = byFile.get(entry.identity);
        // Directory aliases (e.g. a bind mount) need not increase the database's link count.
        if (previous === undefined) byFile.set(entry.identity, entry);
        else {
          if (previous) warnFolder(previous.folder, sharedDatabase);
          warnFolder(folder, sharedDatabase);
          byFile.set(entry.identity, null);
        }
      } catch (error) {
        warnFolder(folder, error);
      }
    }
    const priority = ({ folder, identity, work, home }: Scanned) => {
      const h = this.handles.get(work.id);
      return h?.isOpen && h.folder === folder && h.identity === identity ? 2 : Number(home);
    };
    return [...byFile.values()].filter((entry) => entry !== null).sort((a, b) => priority(b) - priority(a));
  }
  private record(entry: Scanned) {
    const { folder, identity, work } = entry;
    const summary = summarize(work, entry.dir, entry.summary);
    let h = this.handles.get(work.id);
    if (!h || h.folder !== folder || h.identity !== identity) {
      if (h) this.discard(h);
      h = this.handle(folder, work.id, identity);
      this.handles.set(work.id, h);
    }
    summary.busy ||= agentBusy(h);
    this.summaryFlags.set(work.id, { unread_count: summary.unread_count, busy: summary.busy, asking: summary.asking });
    return summary;
  }
  list(archived = false) {
    const found: WorkSummary[] = [],
      seen = new Set<string>();
    for (let entry of this.scan()) {
      try {
        if (seen.has(entry.work.id)) {
          try {
            entry = rekeyCopy(entry);
          } catch (error) {
            if (!(error instanceof WorkChanged)) throw error;
            entry = scanWork(this.env.root, entry.folder);
          }
          if (seen.has(entry.work.id)) throw new WorkChanged();
        }
        const summary = this.record(entry);
        seen.add(summary.id);
        if (!!summary.archived_at === archived) found.push(summary);
      } catch (error) {
        warnFolder(entry.folder, error);
      }
    }
    for (const [id, h] of this.handles) if (!seen.has(id)) this.discard(h);
    return found.sort((a, b) => (b.opened_at ?? b.created_at).localeCompare(a.opened_at ?? a.created_at));
  }
  // Sandbox reads never discover, migrate or rekey works, even when a cached connection has expired.
  readKnown<T>(id: string, read: (h: WorkHandle) => T): T {
    const h = this.handles.get(id) ?? fail(404, '找不到作品');
    return readExisting(h.path, h.identity, (db) => {
      checkId(db, id);
      return read(new WorkHandle(h.root, h.agentDir, h.folder, id, h.identity, undefined, db));
    });
  }
  markActive(id: string) {
    this.activeId = id;
  }
  activeWork(): WorkHandle {
    if (this.activeId) {
      try {
        const h = this.get(this.activeId);
        if (!h.work.archived_at) return h;
      } catch (error) {
        if ((error as { statusCode?: number }).statusCode !== 404) throw error;
      }
      this.activeId = undefined;
    }
    const candidates = this.list(false).sort(
      (a, b) => (b.opened_at ?? b.updated_at).localeCompare(a.opened_at ?? a.updated_at) || b.id.localeCompare(a.id),
    );
    for (const work of candidates) {
      try {
        const h = this.get(work.id);
        if (!h.work.archived_at) return h;
      } catch (error) {
        if ((error as { statusCode?: number }).statusCode !== 404) throw error;
      }
    }
    fail(404, '目前沒有開啟中的作品，請先在 Sakkan 建立或開啟一個作品');
  }
  get(id: string) {
    if (!this.handles.has(id)) this.list();
    const h = this.handles.get(id) ?? fail(404, '找不到作品');
    // Some callers only use the directory (e.g. writing the cover), without going through h.db.
    h.verified();
    if (!this.opened.has(h)) {
      for (const listener of this.openListeners) listener(h);
      this.opened.add(h);
    }
    return h;
  }
  create(title = '未命名', source?: string) {
    const previous = source ? this.get(source) : undefined;
    const agents = previous?.agents().filter((a) => a.kind !== 'external') ?? [];
    const background = previous?.work.background_json ?? DEFAULT_BACKGROUND;
    const file = previous && background.kind === 'image' ? fileRecord(previous, background.sha) : null;
    const stamp = new Date();
    const time = stamp.toISOString();
    const id = ulid();
    const folder = this.folder(stamp, id);
    const work: Work = {
      id,
      title,
      folder,
      created_at: time,
      updated_at: time,
      opened_at: time,
      archived_at: null,
      rev: 1,
      viewport_json: null,
      background_json: background,
    };
    const dir = directPath(this.env.root, folder);
    mkdirSync(dir);
    let db: DatabaseSync | undefined;
    try {
      const path = directPath(dir, 'work.db');
      db = openDb(path); // Only creation, in a newly created directory, may create a database.
      const h = this.handle(folder, work.id, fileIdentity(path), db);
      mkdirSync(join(dir, 'images'));
      // A deduplicated background may already be stored as a selection screenshot.
      if (file?.rel_path.split(/[\\/]/)[0] === 'selections') mkdirSync(directPath(h.dir, 'selections'));
      transaction(h.db, () => {
        if (file && previous) {
          copyFileSync(filePath(previous, file), filePath(h, file), constants.COPYFILE_EXCL);
          insert(h.db, 'files', file);
        }
        insert(h.db, 'works', work);
        for (const a of agents) insert(h.db, 'agents', { ...a, id: ulid(), created_at: time });
      });
      this.handles.set(h.id, h);
      this.summaryFlags.set(h.id, { unread_count: 0, busy: false, asking: false });
      return work;
    } catch (error) {
      db?.close();
      // The directory was exclusively created by this operation and has never been published.
      rmSync(dir, { recursive: true });
      throw error;
    }
  }
}
