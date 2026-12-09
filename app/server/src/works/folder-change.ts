import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, lstatSync, readdirSync } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { defaultConfigPath, portableConfigPath, type FolderSelection } from './environment.js';
import { fail, inside, programRoot } from './paths.js';

export const destinationNotEmpty = '新的作品資料夾不是空資料夾，無法將作品移入。選擇「不移動」可直接使用該資料夾。';
export function checkMove(from: FolderSelection, to: FolderSelection, move: boolean) {
  if (
    'VITEST' in process.env &&
    (!relative(defaultConfigPath, to.configPath) || !relative(portableConfigPath(), to.configPath))
  )
    fail(400, '測試變更設定必須提供 --config');
  if (!relative(from.worksDir, to.worksDir) || !move) return;
  if (
    dirname(from.worksDir) === from.worksDir ||
    [programRoot, from.configPath, from.agentDir, to.agentDir, to.worksDir].some((p) => inside(from.worksDir, p)) ||
    inside(to.worksDir, from.worksDir)
  )
    fail(400, '無法移動包含程式、設定檔或 agent 環境的資料夾，兩個作品資料夾也不能互相包含');
  if (existsSync(to.worksDir) && readdirSync(to.worksDir).length) fail(409, destinationNotEmpty);
}

// Each side effect has an inverse until both listeners and the new configuration are live.
export class FolderChange {
  private undo: (() => Promise<unknown>)[] = [];
  private cleanup: (() => Promise<unknown>)[] = [];
  async rollback() {
    for (const action of this.undo.reverse()) await action();
    this.undo = [];
  }
  async finish() {
    this.undo = [];
    for (const action of this.cleanup) await action();
  }
  async config(selection: FolderSelection) {
    const { agentDir, worksDir, configPath } = selection;
    const previous = await readFile(configPath).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
      return null;
    });
    const save = async (bytes: string | Buffer) => {
      await mkdir(dirname(configPath), { recursive: true });
      const tmp = join(dirname(configPath), `.sakkan-${randomUUID()}.tmp`);
      await writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 });
      try {
        await rename(tmp, configPath);
      } finally {
        await rm(tmp, { force: true });
      }
    };
    await save(JSON.stringify({ agentDir, worksDir }, null, 2) + '\n');
    this.undo.push(() => (previous === null ? rm(configPath) : save(previous)));
  }
  async move(source: FolderSelection, dest: FolderSelection) {
    checkMove(source, dest, true);
    const from = source.worksDir,
      to = dest.worksDir;
    if (!relative(from, to)) return;
    await mkdir(dirname(to), { recursive: true });
    if (existsSync(to)) {
      await rmdir(to); // fails safely if no longer empty
      this.undo.push(() => mkdir(to));
    }
    try {
      await rename(from, to);
      this.undo.push(() => rename(to, from));
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    }
    const staging = await mkdtemp(join(dirname(to), '.sakkan-copy-'));
    this.undo.push(() => rm(staging, { recursive: true, force: true }));
    // Verify names, types and actual contents, not just byte counts. Never follow links into other trees.
    const copy = join(staging, 'works');
    await cp(from, copy, {
      recursive: true,
      verbatimSymlinks: true,
      errorOnExist: true,
      force: false,
      filter(path) {
        const s = lstatSync(path);
        if (!s.isDirectory() && !s.isFile() && !s.isSymbolicLink()) fail(400, '跨磁碟移動不支援特殊檔案');
        return true;
      },
    });
    const backup = await mkdtemp(join(dirname(from), '.sakkan-original-'));
    this.undo.push(() => rmdir(backup));
    await rename(from, join(backup, 'works'));
    this.undo.push(() => rename(join(backup, 'works'), from));
    // Compare the final original at its private name before publishing or deleting anything.
    await verify(join(backup, 'works'), copy);
    await rename(copy, to);
    this.undo.push(() => rename(to, copy));
    this.cleanup.push(
      () => rmdir(staging),
      () => rm(backup, { recursive: true }),
    );
  }
}
async function hash(path: string) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}
async function verify(source: string, copy: string) {
  const entries = (await readdir(source)).sort();
  if (JSON.stringify(entries) !== JSON.stringify((await readdir(copy)).sort()))
    fail(409, '移動核對失敗：資料夾內容不符');
  for (const name of entries) {
    const a = join(source, name),
      b = join(copy, name);
    const src = await lstat(a),
      dst = await lstat(b);
    if (src.isSymbolicLink() && dst.isSymbolicLink() && (await readlink(a)) === (await readlink(b))) continue;
    if (src.isDirectory() && dst.isDirectory()) await verify(a, b);
    else if (!(src.isFile() && dst.isFile() && src.size === dst.size && (await hash(a)) === (await hash(b))))
      fail(409, '移動核對失敗：檔案內容不符');
  }
}
