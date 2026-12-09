import { AGENT_INFO, BUILTIN_AGENT_KINDS, type Agent, type BuiltinAgentKind, type Session } from '@sakkan/shared';

export type MenuAgent = { key: string; kind: Agent['kind']; name: string; saved?: Agent };
export function menuAgents(agents: Agent[], sessions: Session[], installed: readonly BuiltinAgentKind[]): MenuAgent[] {
  const used = new Set(sessions.map((s) => s.agent_id));
  const builtin: MenuAgent[] = BUILTIN_AGENT_KINDS.flatMap((kind) => {
    const saved = agents.find((a) => a.kind === kind);
    return installed.includes(kind) || (saved && used.has(saved.id))
      ? [{ key: kind, kind, name: saved?.name ?? AGENT_INFO[kind].name, saved }]
      : [];
  });
  const external = agents
    .filter((a) => a.kind === 'external')
    .sort(
      (a, b) =>
        (a.external_connected_at ?? '9999').localeCompare(b.external_connected_at ?? '9999') ||
        a.created_at.localeCompare(b.created_at) ||
        a.id.localeCompare(b.id),
    );
  return [
    ...builtin,
    ...external.map((saved) => ({
      key: saved.id,
      kind: saved.kind,
      name: saved.external_connected_at ? saved.name : `${AGENT_INFO.external.name}（還沒接上）`,
      saved,
    })),
  ];
}
