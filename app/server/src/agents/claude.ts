import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  forkSession,
  query,
  type EffortLevel,
  type ModelInfo,
  type Options,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import {
  defaultModelChoice,
  modelCatalogSchema,
  MCP_SERVER_NAME,
  type ModelCatalog,
  type ModelChoice,
  type SlashCommand,
} from '@sakkan/shared';
import { debugError } from '../debug-log.js';
import { agentCommand } from '../platform/agent-command.js';
import { closeChild, startChild } from '../platform/agent-process.js';
import {
  AgentFailure,
  isRecoverableSessionError,
  publicError,
  SESSION_FORK_WARNING,
  SESSION_RESUME_WARNING,
  type AgentAdapter,
  type AgentContext,
  type AgentInput,
  type AgentProcess,
  type AgentResult,
} from './adapter.js';

import { terminalCommand, terminalOption, claudeOccupied } from '../platform/terminal.js';
import { claudePermission } from './claude-permission.js';
import { displayToolValue, permissionDisplayText } from './permission-display.js';
import { changeModel, ModelRollbackFailure, modelRequest } from './model-control.js';
import { claudeTranscriptPosition, transcriptTail } from './claude-transcript.js';

const efforts = new Set<string>(['low', 'medium', 'high', 'xhigh', 'max']);
function claudeEffort(effort: string | null) {
  if (effort === null) return null;
  if (!efforts.has(effort)) throw new AgentFailure('Claude Code 不支援這個思考強度');
  return effort as EffortLevel;
}
async function claudeCurrent(stream: Query) {
  // This control is available at runtime in some SDK versions; older CLIs may reject it.
  const settings = stream as Query & { getSettings?(): Promise<{ applied?: { model?: unknown; effort?: unknown } }> };
  const applied = (await settings.getSettings?.().catch(() => undefined))?.applied;
  const parsed = modelCatalogSchema.shape.current.safeParse(
    applied && { model: applied.model, effort: applied.effort },
  );
  return parsed.success ? parsed.data : undefined;
}
function claudeModels(models: ModelInfo[]): ModelCatalog['models'] {
  return models.map((model) => ({
    id: model.value,
    name: model.displayName,
    ...(model.description?.trim() ? { detail: model.description } : {}),
    efforts: model.supportedEffortLevels ?? [],
  }));
}
function modelRow(models: ModelInfo[], model: string | null) {
  return models.find((entry) => entry.value === model) ?? models.find((entry) => entry.resolvedModel === model);
}
function assertModel(models: ModelInfo[], model: string | null, effort: EffortLevel | null) {
  const selected = modelRow(models, model);
  if (model && models.length && !selected) throw new AgentFailure('Claude Code 已不提供指定的模型');
  if (selected && effort && !selected.supportedEffortLevels?.includes(effort))
    throw new AgentFailure('這個模型不支援指定的思考強度');
}

const own = new Set<number>();
function userMessage(input: AgentInput, uuid: ReturnType<typeof randomUUID>, session: string): SDKUserMessage {
  return {
    type: 'user',
    uuid,
    session_id: session,
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [
        { type: 'text', text: input.text },
        ...input.images.map(({ base64, mime }) => {
          if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp' && mime !== 'image/gif')
            throw new AgentFailure('Claude Code 不支援這個截圖格式');
          return {
            type: 'image' as const,
            source: { type: 'base64' as const, media_type: mime, data: base64 },
          } as const;
        }),
      ],
    },
  };
}
async function connectCanvas(stream: Query, ctx: AgentContext) {
  // Passing mcpServers to query() would serialize its credentials into --mcp-config argv.
  await modelRequest(stream.initializationResult(), 'Claude Code 初始化逾時');
  const result = await modelRequest(
    stream.setMcpServers({
      [MCP_SERVER_NAME]: { type: 'http', url: ctx.mcp.url, headers: { Authorization: `Bearer ${ctx.mcp.token}` } },
    }),
    'Claude Code 連接畫布工具逾時',
  );
  if (result.errors[MCP_SERVER_NAME]) throw new AgentFailure('Claude Code 無法連接畫布工具');
}
function claudeTransport(cwd: string, path: string, options: Options, debugLabel: string) {
  const input = new Readable({ objectMode: true, read() {} });
  let child: ReturnType<typeof startChild> | undefined;
  const stream = query({
    prompt: input,
    options: {
      ...options,
      cwd,
      pathToClaudeCodeExecutable: path,
      spawnClaudeCodeProcess: ({ command, args, cwd, env }) => {
        child = startChild(command, args, cwd, env, debugLabel);
        const pid = child.pid;
        if (pid) {
          own.add(pid);
          child.once('close', () => own.delete(pid));
        }
        return child;
      },
    },
  });
  return {
    stream,
    input,
    async close() {
      try {
        if (child) await closeChild(child);
      } finally {
        input.push(null);
        stream.close();
      }
    },
  };
}
class FreshEffortRequired extends Error {}

// A managed process can have session overrides. Query the user's effective
// settings in the same cwd without an effort flag, a resumed session or a prompt.
async function personalSettings(cwd: string, path: string, model: string | null) {
  const probe = claudeTransport(cwd, path, { persistSession: false, ...(model && { model }) }, 'claude-code models');
  try {
    await modelRequest(probe.stream.initializationResult());
    return await modelRequest(claudeCurrent(probe.stream));
  } finally {
    await probe.close();
  }
}
const localCommands = new Set(
  'theme vim statusline terminal-setup login logout exit quit clear doctor config permissions mcp model cost memory'.split(
    ' ',
  ),
);
async function claudeCommands(stream: Query) {
  if (typeof stream.supportedCommands !== 'function') return { commands: [] };
  const commands = new Map<string, SlashCommand>();
  try {
    for (const row of await modelRequest(stream.supportedCommands(), 'Claude Code 沒有回傳指令清單')) {
      const name = typeof row?.name === 'string' ? row.name.trim().replace(/^\//, '') : '';
      if (!name || /[\s/]/.test(name) || localCommands.has(name) || (commands.has(name) && !row.builtin)) continue;
      commands.set(name, {
        name,
        description: typeof row.description === 'string' ? row.description : '',
        kind: row.builtin || name === 'compact' ? 'builtin' : 'custom',
        ...(typeof row.argumentHint === 'string' && row.argumentHint && { hint: row.argumentHint }),
      });
    }
  } catch (error) {
    if (
      (typeof error === 'object' && error !== null && 'code' in error && error.code === -32601) ||
      (error instanceof Error &&
        /^(?:unsupported|method not found|(?:supportedCommands|command discovery) (?:is )?(?:not supported|unsupported))$/i.test(
          error.message.trim(),
        ))
    )
      return { commands: [] };
    throw error;
  }
  return { commands: [...commands.values()] };
}
function managedClaudeModels(stream: Query, ctx: AgentContext, initial: ModelChoice, path: string) {
  let active = initial;
  let flaggedEffort = !!initial.effort;
  let freshDefault = !active.model && !active.effort && !ctx.nativeSessionId;
  let defaults: ModelCatalog['current'];
  let refreshed: ModelInfo[] | undefined;
  const readDefault = () => modelRequest(claudeCurrent(stream)).catch(() => undefined);
  const effectiveEffort = async (choice: ModelChoice, models: ModelInfo[]) => {
    if (choice.effort) return claudeEffort(choice.effort)!;
    const current = await personalSettings(ctx.cwd, path, choice.model).catch(() => undefined);
    const target = modelRow(models, choice.model);
    if (
      !current?.effort ||
      !efforts.has(current.effort) ||
      (choice.model && current.model !== choice.model && (!target || modelRow(models, current.model) !== target))
    )
      throw new FreshEffortRequired();
    return claudeEffort(current.effort)!;
  };
  return {
    listCommands: () => claudeCommands(stream),
    async listModels(): Promise<ModelCatalog | undefined> {
      // supportedModels() holds the original initialization result.
      await modelRequest(stream.initializationResult());
      refreshed = (await modelRequest(stream.reinitialize())).models;
      if (freshDefault) defaults = await readDefault();
      else defaults ??= await personalSettings(ctx.cwd, path, null).catch(() => undefined);
      return { models: claudeModels(refreshed), ...(defaults ? { current: defaults } : {}) };
    },
    async applyModel(choice: ModelChoice) {
      const effort = claudeEffort(choice.effort);
      const modelChanged = active.model !== choice.model;
      const effortChanged = active.effort !== choice.effort;
      if (!modelChanged && !effortChanged) return;
      const models = refreshed ?? (await modelRequest(stream.supportedModels()));
      assertModel(models, choice.model, effort);
      if (freshDefault && !defaults) defaults = await readDefault();
      if (modelChanged && !choice.model && !defaults) defaults = await ctx.defaultModel?.().catch(() => undefined);
      const setEffort = effortChanged || (modelChanged && (!!effort || flaggedEffort));
      // If there is no confirmed value, leave the running process untouched until replacement.
      const targetEffort = setEffort ? await effectiveEffort(choice, models) : undefined;
      freshDefault = false;
      await changeModel(
        async () => {
          if (modelChanged) await modelRequest(stream.setModel(choice.model ?? defaults?.model));
          if (targetEffort) await modelRequest(stream.applyFlagSettings({ effortLevel: targetEffort }));
        },
        async () => {
          if (modelChanged) await modelRequest(stream.setModel(active.model ?? defaults?.model));
          if (setEffort)
            await modelRequest(stream.applyFlagSettings({ effortLevel: await effectiveEffort(active, models) }));
        },
      );
      if (targetEffort) flaggedEffort = true;
      active = choice;
    },
  };
}
async function forkClaude(ctx: AgentContext) {
  const { nativeSessionId, nativePosition, cwd } = ctx;
  if (!nativeSessionId) throw new AgentFailure('無法分岔：找不到原本的 Claude Code 對話');
  let id: string;
  try {
    const fork = await forkSession(nativeSessionId, {
      dir: cwd,
      ...(nativePosition ? { upToMessageId: nativePosition } : {}),
    });
    id = fork.sessionId;
  } catch (error) {
    debugError(error, 'Claude Code 分岔對話失敗');
    const detail = error instanceof Error ? error.message : '';
    if (/^Message .* not found in session /.test(detail))
      throw new AgentFailure('無法分岔：在原本的 Claude Code 對話裡找不到複製時的位置');
    if (/^Session .* not found/.test(detail)) throw new AgentFailure('無法分岔：找不到原本的 Claude Code 對話檔');
    throw new AgentFailure('無法分岔 Claude Code 對話，請確認原本的對話檔可以讀取');
  }
  // Saving the new ID clears the source checkpoint: forkSession remaps message UUIDs.
  ctx.onSessionId(id);
  return id;
}
function workerOptions(ctx: AgentContext, rememberTranscript: (file: string) => void): Options {
  const choice = ctx.modelChoice ?? defaultModelChoice;
  return {
    includePartialMessages: true,
    ...(ctx.nativeSessionId ? { resume: ctx.nativeSessionId } : {}),
    hooks: {
      SessionStart: [
        {
          hooks: [
            async (event) => {
              rememberTranscript(event.transcript_path);
              return {};
            },
          ],
        },
      ],
    },
    ...(choice.model && { model: choice.model }),
    ...(choice.effort && { effort: claudeEffort(choice.effort)! }),
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    canUseTool: claudePermission(ctx.ask),
  };
}
const toolTitles = new Map(
  Object.entries({
    Bash: '執行指令',
    PowerShell: '執行指令',
    Write: '寫入檔案',
    Read: '讀取檔案',
    Edit: '修改檔案',
    MultiEdit: '修改檔案',
    NotebookEdit: '修改檔案',
    WebFetch: '讀取網頁',
    WebSearch: '搜尋網路',
  }),
);
function friendlyToolTitle(name: string) {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  return mcp
    ? mcp[1] === MCP_SERVER_NAME
      ? `使用畫布工具 ${mcp[2]}`
      : `使用 ${mcp[1]} 的 ${mcp[2]}`
    : (toolTitles.get(name) ?? `使用 ${name}`);
}
type ToolSummary = { title: string; detail?: string };
function claudeProgress(
  event: SDKMessage,
  tools: Map<string, ToolSummary>,
  emit: NonNullable<AgentContext['onProgress']>,
) {
  const running = (id: string, name: string, input?: unknown) => {
    const summary: ToolSummary = { title: permissionDisplayText(friendlyToolTitle(name)) };
    if (input && typeof input === 'object') {
      const fields = input as Record<string, unknown>;
      const first = ['file_path', 'command', 'path', 'url', 'query', 'item_id']
        .map((key) => fields[key])
        .find((v): v is string => typeof v === 'string' && !!v);
      const detail = first ?? displayToolValue(input);
      if (detail && detail !== '{}') summary.detail = permissionDisplayText(detail).slice(0, 300);
    }
    tools.set(id, summary);
    emit({ type: 'step', id, ...summary, status: 'running' });
  };
  if (event.type === 'stream_event') {
    const frame = event.event;
    if (frame.type === 'content_block_delta') {
      if (frame.delta.type === 'thinking_delta' && frame.delta.thinking)
        emit({ type: 'thinking', delta: frame.delta.thinking });
      if (frame.delta.type === 'text_delta' && frame.delta.text) emit({ type: 'text', delta: frame.delta.text });
    } else if (frame.type === 'content_block_start' && frame.content_block.type === 'tool_use') {
      running(frame.content_block.id, frame.content_block.name);
    }
  } else if (event.type === 'assistant' && Array.isArray(event.message.content)) {
    for (const block of event.message.content)
      if (block.type === 'tool_use') running(block.id, block.name, block.input);
  } else if (event.type === 'user' && Array.isArray(event.message.content)) {
    for (const block of event.message.content) {
      if (block.type !== 'tool_result') continue;
      const prior = tools.get(block.tool_use_id);
      if (prior) emit({ type: 'step', id: block.tool_use_id, ...prior, status: block.is_error ? 'error' : 'done' });
      tools.delete(block.tool_use_id);
    }
  }
}
type ClaudeResult = Extract<SDKMessage, { type: 'result' }>;
function turnResult(event: ClaudeResult): AgentResult {
  if (event.subtype === 'success' && !event.is_error) return { ok: true, text: event.result };
  return {
    ok: false,
    text: '',
    error: publicError(event.subtype === 'success' ? event.result : event.errors.join(' ')),
  };
}
async function openWorker(ctx: AgentContext, path: string) {
  const initial = ctx.modelChoice ?? defaultModelChoice;
  let transcript: string | undefined;
  let lastMessage: string | null = null;
  const options = workerOptions(ctx, (file) => {
    transcript = file;
  });
  const { stream, input, close } = claudeTransport(ctx.cwd, path, options, ctx.debugLabel ?? 'claude-code');
  let id = ctx.nativeSessionId;
  let turn: { uuid: string; tools: Map<string, ToolSummary>; finish(r: AgentResult): void } | undefined;
  let stopped = false;
  let sawAssistant = false;
  let lastRawError: unknown;
  let interrupted = false;
  const checkpoint = async (id: string) => {
    if (!ctx.onNativePosition) return;
    const tail =
      (transcript && (await transcriptTail(transcript, id).catch(() => undefined))) ||
      (await claudeTranscriptPosition(ctx.cwd, id));
    ctx.onNativePosition(id, tail?.position ?? lastMessage);
  };
  const events = (async () => {
    try {
      for await (const event of stream) {
        if (event.type === 'system' && event.subtype === 'init' && event.session_id && event.session_id !== id) {
          id = event.session_id;
          ctx.onSessionId(id);
        }
        if (
          event.type === 'assistant' ||
          (event.type === 'stream_event' &&
            (event.event.type === 'content_block_start' || event.event.type === 'content_block_delta'))
        ) {
          sawAssistant = true;
        }
        if (
          (event.type === 'assistant' || event.type === 'user') &&
          !event.parent_tool_use_id &&
          event.session_id === id &&
          event.uuid
        )
          lastMessage = event.uuid;
        if (turn && ctx.onProgress && (!id || event.session_id === id))
          claudeProgress(event, turn.tools, ctx.onProgress);
        if (turn && event.type === 'result' && matches(event, turn.uuid)) {
          if (id) await checkpoint(id);
          const result = turnResult(event);
          if (!result.ok) {
            const raw = event.subtype === 'success' ? event.result : event.errors.join(' ');
            lastRawError = raw || result.error;
          }
          turn.finish(result);
          turn = undefined;
        }
      }
    } catch (e) {
      lastRawError = e;
      turn?.finish({ ok: false, text: '', error: publicError(e) });
    } finally {
      stopped = true;
      ctx.onExit();
      lastRawError ??= new Error('Claude Code 程序已結束');
      turn?.finish({ ok: false, text: '', error: 'Claude Code 程序已結束' });
    }
  })();
  let connected = false;
  let closing: Promise<void> | undefined;
  const shutdown = () => (closing ??= close().then(() => events));
  if (initial.model || initial.effort) {
    try {
      const models = await modelRequest(stream.supportedModels());
      assertModel(models, initial.model, options.effort ?? null);
    } catch (error) {
      await shutdown();
      throw error;
    }
  }
  return {
    ...managedClaudeModels(stream, ctx, initial, path),
    get nativeSessionId() {
      return id;
    },
    get sawAssistant() {
      return sawAssistant;
    },
    get lastRawError() {
      return lastRawError;
    },
    get interrupted() {
      return interrupted;
    },
    get exited() {
      return stopped;
    },
    async run(prompt: AgentInput): Promise<AgentResult> {
      if (stopped || closing) throw new AgentFailure('Claude Code 程序已結束');
      if (!connected) {
        try {
          await connectCanvas(stream, ctx);
          connected = true;
        } catch (error) {
          await shutdown();
          throw error;
        }
      }
      if (stopped) throw new AgentFailure('Claude Code 程序已結束');
      if (turn) throw Error('Claude session busy');
      lastMessage = null;
      sawAssistant = false;
      lastRawError = undefined;
      const uuid = randomUUID();
      const message = userMessage(prompt, uuid, id ?? '');
      return new Promise((resolve) => {
        turn = { uuid, tools: new Map(), finish: resolve };
        input.push(message);
      });
    },
    async interrupt() {
      interrupted = true;
      await stream.interrupt();
    },
    async close() {
      ctx.onExit();
      await shutdown();
    },
  };
}
// Only one writer owns a transcript. Retire it before resuming the same session,
// without cancelling the runner's permission scope for the replacement worker.
async function openClaude(
  ctx: AgentContext,
  path: string,
  wasFork = false,
  initialWarning?: string,
): Promise<AgentProcess> {
  let generation = 0;
  let closed = false;
  let activeChoice = ctx.modelChoice;
  let firstTurnPending = !!ctx.nativeSessionId;
  let suppressExit = !!ctx.nativeSessionId;
  const fallbackLog = wasFork ? 'Claude Code 分岔對話失敗，改開新對話' : 'Claude Code 接續對話失敗，改開新對話';
  const fallbackWarning = wasFork ? SESSION_FORK_WARNING : SESSION_RESUME_WARNING;
  const start = (nativeSessionId: string | null, modelChoice?: ModelChoice, clearPosition = false) => {
    const token = ++generation;
    return openWorker(
      {
        ...ctx,
        nativeSessionId,
        modelChoice,
        onSessionId: (newId) => {
          ctx.onSessionId(newId);
          if (clearPosition) ctx.onNativePosition?.(newId, null);
        },
        onExit: () => {
          if (token === generation && !suppressExit) ctx.onExit();
        },
      },
      path,
    );
  };
  let worker: Awaited<ReturnType<typeof openWorker>>;
  try {
    worker = await start(ctx.nativeSessionId, ctx.modelChoice, !!initialWarning);
  } catch (error) {
    if (!ctx.nativeSessionId || !isRecoverableSessionError(error, closed)) throw error;
    debugError(error, fallbackLog);
    initialWarning ??= fallbackWarning;
    firstTurnPending = false;
    suppressExit = false;
    worker = await start(null, ctx.modelChoice, true);
  }
  if (initialWarning) ctx.onSessionWarning?.(initialWarning);
  return {
    get nativeSessionId() {
      return worker.nativeSessionId;
    },
    listModels: () => worker.listModels(),
    listCommands: () => worker.listCommands(),
    async applyModel(choice) {
      try {
        await worker.applyModel(choice);
        activeChoice = choice;
      } catch (error) {
        if (!(error instanceof FreshEffortRequired)) throw error;
        const id = worker.nativeSessionId;
        generation++;
        suppressExit = false;
        firstTurnPending = false;
        try {
          await worker.close();
          if (closed) throw new Error();
          worker = await start(id, choice);
          activeChoice = choice;
          if (closed) await worker.close();
        } catch {
          throw new ModelRollbackFailure('Claude Code 無法以個人思考強度重新啟動');
        }
      }
    },
    async run(prompt) {
      if (!firstTurnPending) return worker.run(prompt);
      firstTurnPending = false;
      let result: AgentResult | undefined;
      let thrown: unknown;
      try {
        result = await worker.run(prompt);
        if (result.ok || worker.sawAssistant) {
          suppressExit = false;
          if (worker.exited) ctx.onExit();
          return result;
        }
        thrown = worker.lastRawError ?? result.error;
      } catch (error) {
        thrown = error;
      }
      if (!isRecoverableSessionError(thrown, closed || worker.interrupted)) {
        suppressExit = false;
        if (worker.exited) ctx.onExit();
        if (result) return result;
        throw thrown;
      }
      debugError(thrown, fallbackLog);
      generation++;
      await worker.close().catch(() => undefined);
      if (closed) throw thrown instanceof Error ? thrown : new AgentFailure('Claude Code 程序已結束');
      suppressExit = false;
      worker = await start(null, activeChoice, true);
      ctx.onSessionWarning?.(fallbackWarning);
      return worker.run(prompt);
    },
    interrupt: () => worker.interrupt(),
    close() {
      closed = true;
      suppressExit = false;
      return worker.close();
    },
  };
}
function matches(event: ClaudeResult, uuid: string) {
  // The worker can fold our queued message into any kind of turn, including a
  // notification. Only a consumed UUID, not arrival order or origin, identifies it.
  return event.user_message_uuids?.includes(uuid) ?? event.user_message_uuid === uuid;
}
export function claudeAdapter(
  executable = () => {
    const found = agentCommand('claude');
    return found.args[0] ?? found.command;
  },
): AgentAdapter {
  return {
    terminalCommand: (ref, os) =>
      terminalCommand(
        ref,
        (id, file, q) =>
          `claude ${ref.fresh ? '--session-id' : '--resume'} ${id}` +
          ` --mcp-config ${file('mcp.json')} --settings ${file('settings.json')}` +
          terminalOption('--model', ref.model, q) +
          terminalOption('--effort', ref.effort, q),
        os,
      ),
    async listCommands({ cwd }) {
      const { stream, close } = claudeTransport(cwd, executable(), { persistSession: false }, 'claude-code commands');
      try {
        return await claudeCommands(stream);
      } finally {
        await close();
      }
    },
    async listModels({ cwd }) {
      const { stream, close } = claudeTransport(cwd, executable(), { persistSession: false }, 'claude-code models');
      try {
        const models = claudeModels(await modelRequest(stream.supportedModels()));
        const current = await modelRequest(claudeCurrent(stream)).catch(() => undefined);
        return { models, ...(current ? { current } : {}) };
      } finally {
        await close();
      }
    },
    terminalOccupied: async (ref) => claudeOccupied(ref.nativeSessionId, own),
    kind: 'claude-code',
    idleMs: 600_000,
    async prepareTerminalFork(ctx) {
      try {
        await forkClaude(ctx);
      } catch (error) {
        if (!isRecoverableSessionError(error, false)) throw error;
        debugError(error, 'Claude Code 終端交接分岔失敗，改開新對話');
        ctx.onSessionReset?.();
        ctx.onSessionWarning?.(SESSION_FORK_WARNING);
      }
    },
    async open(ctx) {
      const path = executable();
      let nativeSessionId = ctx.nativeSessionId;
      let initialWarning: string | undefined;
      if (ctx.forkPending) {
        try {
          nativeSessionId = await forkClaude(ctx);
        } catch (error) {
          if (!isRecoverableSessionError(error, false)) throw error;
          debugError(error, 'Claude Code 分岔對話失敗，改開新對話');
          nativeSessionId = null;
          initialWarning = SESSION_FORK_WARNING;
        }
      }
      return openClaude({ ...ctx, nativeSessionId }, path, !!ctx.forkPending, initialWarning);
    },
  };
}
