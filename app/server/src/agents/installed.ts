import { BUILTIN_AGENT_KINDS, type BuiltinAgentKind } from '@sakkan/shared';
import { agentInstalled } from '../platform/agent-command.js';

export function installedAgentDiscovery(env?: NodeJS.ProcessEnv) {
  let expires = 0;
  let kinds: BuiltinAgentKind[] = [];
  return () => {
    const time = Date.now();
    if (time >= expires) {
      kinds = BUILTIN_AGENT_KINDS.filter((kind) => agentInstalled(kind === 'claude-code' ? 'claude' : kind, env));
      expires = time + 30_000;
    }
    return kinds;
  };
}
