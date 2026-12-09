export const DEFAULT_USER_NAME = 'User';
export const DEFAULT_SESSION_TITLE = '新的對話';
export const HOST = '127.0.0.1';
export const API_PORT = 8800;
export const HTML_PORT = 8801;
export const DEV_PORT = 5173;
export const THUMB_SIZES = [320, 1600] as const;
export const BACKGROUND_PATTERNS = ['dots', 'lines', 'major', 'cross', 'iso', 'diag', 'paper'] as const;
export const DEFAULT_BACKGROUND = { kind: 'garden', grid: 0.5, pattern: 'dots' } as const;
export const IMAGE_BACKGROUND = {
  brightness: { min: 0.2, max: 1, initial: 0.45 },
  blur: { min: 0, max: 24, initial: 0 },
} as const;
export const PSD_MAX_MB_RANGE = { min: 128, max: 2048, default: 512 } as const;
export const PSD_MAX_MB_PRESETS = [128, 256, 512, 768, 1024, 1536, 2048] as const;
export const DEFAULT_DISPLAY_SETTINGS = {
  ui_scale: 100,
  bubble_scale: 100,
  agent_cursor: true,
  psd_max_mb: PSD_MAX_MB_RANGE.default,
} as const;
export const PERMISSIONS = ['view', 'edit', 'full'] as const;
export const AGENT_INFO = {
  'claude-code': { name: 'Claude Code', avatar: 'C', color: '#f5c27a', canHandoff: true },
  pi: { name: 'pi', avatar: 'π', color: '#9be0c0', canHandoff: true },
  agy: {
    name: 'agy',
    avatar: 'A',
    color: '#c9a4ff',
    canHandoff: false,
    avatarStyle: { background: 'linear-gradient(140deg,#ecdcff,#b28cf2)', color: '#2a1450' },
  },
  codex: {
    name: 'Codex',
    avatar: 'Cx',
    color: '#9fb8f5',
    canHandoff: false,
    avatarStyle: { background: 'linear-gradient(140deg,#dbe6ff,#8eaef5)', color: '#0f2147' },
  },
  external: {
    name: '其他 agent',
    avatar: '?',
    color: '#7f838c',
    canHandoff: false,
    avatarStyle: { background: 'var(--text-faint)', color: 'var(--send-ink)' },
  },
} as const;
export const AGENT_KINDS = Object.keys(AGENT_INFO) as (keyof typeof AGENT_INFO)[];
export const AVATAR_TARGETS = ['user', ...AGENT_KINDS] as const;
export type AvatarTarget = (typeof AVATAR_TARGETS)[number];
export const MAX_AVATAR_BYTES = 8 * 1024 * 1024;
export function userAvatar(name: string) {
  return Array.from(name.trim())[0] ?? 'U';
}
export const BUILTIN_AGENT_KINDS = AGENT_KINDS.filter((kind) => kind !== 'external');
export type BuiltinAgentKind = (typeof BUILTIN_AGENT_KINDS)[number];
export function agentAvatar(kind: keyof typeof AGENT_INFO, connectedName?: string) {
  return kind === 'external' && connectedName ? Array.from(connectedName)[0] : AGENT_INFO[kind].avatar;
}
export const AGENT_COLORS = Object.fromEntries(AGENT_KINDS.map((kind) => [kind, AGENT_INFO[kind].color])) as {
  [Kind in keyof typeof AGENT_INFO]: (typeof AGENT_INFO)[Kind]['color'];
};
export const WRITER_MODES = ['idle', 'managed', 'attached'] as const;
export const ITEM_KINDS = ['image', 'video', 'note', 'html', 'stroke', 'group'] as const;
export const RELATIONS = ['edit_from', 'frame_from', 'composite_part', 'style_ref'] as const;
export const SAKKAN_AUTHOR = 'Sakkan';
export const MCP_SERVER_NAME = 'sakkan';
export const MESSAGE_STATUSES = ['queued', 'claimed', 'resolved', 'skipped'] as const;
export const SELECTION_KINDS = ['area', 'element', 'point'] as const;
