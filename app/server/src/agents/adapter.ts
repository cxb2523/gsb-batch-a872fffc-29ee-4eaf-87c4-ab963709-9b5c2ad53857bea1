import type { Agent, AskRequest, CommandCatalog, ModelChoice, ModelCatalog } from '@sakkan/shared';

export type ProgressUpdate =
  | { type: 'thinking'; delta: string }
  | { type: 'text'; delta: string }
  | { type: 'step'; id: string; title: string; detail?: string; status: 'running' | 'done' | 'error' };

type SessionRef = {
  cwd: string;
  nativeSessionId: string | null;
  forkPending?: boolean;
  nativePosition?: string | null;
};
export type TerminalRef = SessionRef &
  Partial<ModelChoice> & {
    directory: string;
    fresh: boolean;
    heartbeat: number;
  };
export type AgentContext = SessionRef & {
  modelChoice?: ModelChoice;
  defaultModel?(): Promise<ModelCatalog['current']>;
  mcp: { url: string; token: string };
  debugLabel?: string;
  onProgress?(update: ProgressUpdate): void;
  onSessionId(id: string): void;
  onNativePosition?(id: string, position: string | null): void;
  onSessionWarning?(text: string): void;
  onSessionReset?(): void;
  ask(request: AskRequest): Promise<string | null>;
  onExit(): void;
};
export type AgentInput = {
  text: string;
  rawText?: string;
  isSlashCommand?: boolean;
  images: { mime: string; base64: string }[];
};
export type AgentResult = { text: string; ok: boolean; error?: string };
export interface AgentProcess {
  readonly nativeSessionId: string | null;
  // A non-fatal warning from applying the initial model choice during open.
  readonly modelWarning?: AgentFailure;
  applyModel(choice: ModelChoice): Promise<AgentFailure | void>;
  // Discovery on an idle process must not report a session override as the agent default.
  listModels?(): Promise<ModelCatalog | undefined>;
  listCommands?(): Promise<CommandCatalog | undefined>;
  run(input: AgentInput): Promise<AgentResult>;
  interrupt(): Promise<void>;
  close(): Promise<void>;
}
export interface AgentAdapter {
  readonly kind: Agent['kind'];
  readonly idleMs: number;
  open(ctx: AgentContext): Promise<AgentProcess>;
  prepareTerminalFork?(ctx: AgentContext): Promise<void>;
  listModels(ref: Pick<SessionRef, 'cwd'>): Promise<ModelCatalog>;
  listCommands?(ref: Pick<SessionRef, 'cwd'>): Promise<CommandCatalog>;
  prepareTerminalCommand?(ref: TerminalRef, os?: NodeJS.Platform): Promise<string>;
  terminalCommand(ref: TerminalRef, os?: NodeJS.Platform): string;
  terminalOccupied(ref: TerminalRef): Promise<boolean>;
}
export const SESSION_FORK_WARNING = '未能分岔先前的對話紀錄，已改開新對話繼續處理畫布。';
export const SESSION_RESUME_WARNING = '未能接續先前的對話紀錄，已改開新對話繼續處理畫布。';

const authErrorPattern =
  /\bunauthori[sz]ed\b|\bunauthenticated\b|auth(?:entication)?\s*(?:failed|required|error)?|not\s+(?:logged|signed)\s+in|invalid[ _]api[ _]key|\b(?:log[ -]?in|sign[ -]?in)\b|\b401\b|登入失敗|還沒登入|認證失敗/i;
const quotaErrorPattern =
  /rate[ ._-]?limit|quota|\b429\b|usage[ ._-]?limit|usageLimitExceeded|sessionBudgetExceeded|too many requests|使用額度已達上限/i;
const abortErrorPattern =
  /\b(?:abort(?:ed)?|interrupt(?:ed)?|cancel(?:led|ed)?)\b|伺服器已停止|已中斷這一輪|已中止這一輪/i;
const startupErrorPattern =
  /找不到 .+ 指令|程序無法啟動|ACP 版本不受支援|protocol version|不提供指定的模型|不支援這個思考強度|不支援指定的思考強度|沒有提供這個選項|無法確認 .+ 預設模型/i;
const modelErrorNames = new Set(['ModelDefaultUnavailable', 'ModelRollbackFailure']);

function collectErrorDetails(error: unknown) {
  const parts: string[] = [];
  const codes: string[] = [];
  let name: string | undefined;
  let spawnFailure = false;
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const obj = current as Record<string, unknown>;
    if (!name && typeof obj.name === 'string') name = obj.name;
    if (typeof obj.constructor?.name === 'string' && modelErrorNames.has(obj.constructor.name)) {
      name = obj.constructor.name;
    }
    if (typeof obj.message === 'string' && obj.message) parts.push(obj.message);
    if (typeof obj.detail === 'string' && obj.detail) parts.push(obj.detail);
    if (typeof obj.code === 'string' || typeof obj.code === 'number') codes.push(String(obj.code));
    if (typeof obj.syscall === 'string' && obj.syscall) {
      parts.push(obj.syscall);
      if (obj.syscall.startsWith('spawn')) spawnFailure = true;
    }
    if ('spawnargs' in obj) spawnFailure = true;
    current = obj.cause;
  }
  if (typeof error === 'string') parts.push(error);
  else if (!parts.length) parts.push(String(error));
  return { text: parts.join('\n'), codes, name, spawnFailure };
}

export function isRecoverableSessionError(error: unknown, stopped = false): boolean {
  if (stopped) return false;
  const { text, codes, name, spawnFailure } = collectErrorDetails(error);
  if (name === 'AbortError' || (name && modelErrorNames.has(name))) return false;
  if (codes.includes('-32800')) return false;
  if (spawnFailure) return false;
  if (codes.includes('EACCES') || /\bEACCES\b/.test(text)) return false;
  if ((codes.includes('ENOENT') || /\bENOENT\b/.test(text)) && !/\.jsonl\b|transcript/i.test(text)) return false;
  if (authErrorPattern.test(text)) return false;
  if (quotaErrorPattern.test(text)) return false;
  if (abortErrorPattern.test(text)) return false;
  if (startupErrorPattern.test(text)) return false;
  return true;
}

// Only controlled diagnostics may be persisted; provider/SDK errors may contain credentials.
export class AgentFailure extends Error {}
export function publicError(error: unknown) {
  if (error instanceof AgentFailure) return error.message;
  const detail = String(error);
  if (/unauthori[sz]ed|authentication|not logged in|invalid api key|login|401/i.test(detail))
    return 'agent 登入失敗，請到終端確認登入狀態';
  if (/rate.limit|quota|429|usage limit/i.test(detail)) return 'agent 的使用額度已達上限';
  return 'agent 處理失敗，請到終端檢查連線和設定';
}
