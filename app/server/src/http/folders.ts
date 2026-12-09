import { readdirSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { RequestOf } from '@sakkan/shared';
import { checkFolder, folderPath, type FolderSelection } from '../works/environment.js';
import { fail } from '../works/paths.js';
import { folderPicker } from '../platform/pick-folder.js';
import { register } from './register.js';

export type FolderControl = {
  select?: ReturnType<typeof folderPicker>;
  error?: () => string | undefined;
  change?: (next: FolderSelection, move: boolean, reply: FastifyReply) => Promise<void>;
  htmlPort?: () => number | undefined;
};
export function folderRoutes(app: FastifyInstance, selection: FolderSelection, control: FolderControl = {}) {
  const generation = randomUUID();
  app.addHook('onSend', async (req, reply) => {
    if (req.url === '/api/health' || req.url === '/api/folders') reply.header('X-Sakkan-Generation', generation);
  });
  const pick = control.select === undefined ? folderPicker() : control.select;
  register(app, 'getFolders', (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const error = control.error?.();
    const htmlPort = control.htmlPort?.();
    return {
      agent_dir: selection.agentDir,
      works_dir: selection.worksDir,
      source: selection.source,
      can_pick: !!pick,
      ...(htmlPort && htmlPort > 0 && { html_port: htmlPort }),
      ...(error && { restart_error: error }),
    };
  });
  register(app, 'checkFolder', ({ body }) => {
    const checked = checkFolder(body.which, body.path);
    if (!checked.ok || body.which !== 'works') return checked;
    try {
      return { ...checked, nonempty: existsSync(body.path) && readdirSync(body.path).length > 0 };
    } catch {
      return { ok: false, reason: '無法讀取作品資料夾' };
    }
  });
  register(app, 'pickFolder', async () => {
    if (!pick) fail(400, '這台電腦沒有可用的資料夾選擇視窗');
    return { path: await pick() };
  });
  const change = async (body: RequestOf<'setupFolders'>['body'], move: boolean, reply: FastifyReply) => {
    const next = {
      configPath: selection.configPath,
      source: 'config' as const,
      agentDir: folderPath('agent', body.agent_dir),
      worksDir: folderPath('works', body.works_dir),
    };
    if (!control.change) fail(503, '未啟用資料夾設定服務');
    await control.change(next, move, reply);
  };
  if (selection.source === 'setup')
    register(app, 'setupFolders', async ({ body }, reply) => {
      await change(body, false, reply);
      return { ok: true };
    });
  else
    register(app, 'setFolders', async ({ body }, reply) => {
      await change(body, body.move_works, reply);
      return { restarting: true };
    });
}
