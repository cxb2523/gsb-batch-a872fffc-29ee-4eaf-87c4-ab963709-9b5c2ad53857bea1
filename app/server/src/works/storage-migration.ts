import { lstatSync, readdirSync, renameSync } from 'node:fs';
import { directPath } from './paths.js';

export const worksName = 'SakkanWorks';
export const settingsName = '.sakkan';
const oldWorksName = 'ParallelWorks';
const oldSettingsName = '.parallel';

type Move = { from: string; to: string };

class StorageMigrationError extends Error {}

function planMove(parent: string, oldName: string, name: string): Move | undefined {
  const from = directPath(parent, oldName);
  const to = directPath(parent, name);
  const source = lstatSync(from, { throwIfNoEntry: false });
  if (!source) return;
  if (lstatSync(to, { throwIfNoEntry: false }))
    throw new StorageMigrationError(`${oldName} 和 ${name} 同時存在，請先手動處理（${parent}）`);
  if (!source.isDirectory()) throw new StorageMigrationError(`${from} 需要是資料夾`);
  return { from, to };
}

function rename({ from, to }: Move) {
  try {
    if (lstatSync(to, { throwIfNoEntry: false })) throw new Error(`目的地已存在：${to}`);
    renameSync(from, to);
  } catch (cause) {
    throw new StorageMigrationError(`無法將資料夾 ${from} 改名為 ${to}`, { cause });
  }
}

function applyMoves(moves: Move[]) {
  const completed: Move[] = [];
  try {
    for (const move of moves) {
      rename(move);
      completed.push(move);
    }
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    for (const { from, to } of completed.reverse()) {
      try {
        rename({ from: to, to: from });
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    if (rollbackErrors.length)
      throw new StorageMigrationError('搬家失敗，部分資料夾無法還原，請檢查下列路徑', {
        cause: new AggregateError([error, ...rollbackErrors]),
      });
    throw error;
  }
}

export function workFolders(root: string) {
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== settingsName && entry.name !== oldSettingsName)
    .map((entry) => entry.name)
    .filter((name) => lstatSync(directPath(directPath(root, name), 'work.db'), { throwIfNoEntry: false })?.isFile())
    .sort();
}

function planSettingsMoves(root: string, folders: string[]) {
  return folders.flatMap((folder) => {
    const move = planMove(directPath(root, folder), oldSettingsName, settingsName);
    return move ? [move] : [];
  });
}

export function migrateStorage(env: string) {
  const rootMove = planMove(env, oldWorksName, worksName);
  const root = rootMove?.from ?? directPath(env, worksName);
  if (!lstatSync(root, { throwIfNoEntry: false })) return;
  applyMoves(settingsMoves(root, rootMove));
}
function settingsMoves(root: string, rootMove?: Move) {
  const settingsMove = planMove(root, oldSettingsName, settingsName);
  const moves = planSettingsMoves(root, workFolders(root));
  if (settingsMove) moves.unshift(settingsMove);
  // Keep child paths stable until every child move succeeds, including during rollback.
  if (rootMove) moves.push(rootMove);
  return moves;
}
export function migrateSettings(root: string) {
  applyMoves(settingsMoves(root));
}

export function scanWorkFolders(root: string) {
  const folders = workFolders(root);
  applyMoves(planSettingsMoves(root, folders));
  return folders;
}
