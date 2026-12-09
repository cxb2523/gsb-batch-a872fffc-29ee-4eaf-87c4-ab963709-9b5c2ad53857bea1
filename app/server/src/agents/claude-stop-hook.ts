import type { StopHookInput } from '@anthropic-ai/claude-agent-sdk';
import { postHook } from './hook-client.js';
// A hook failure must never interrupt an interactive conversation.
try {
  const [origin, work, agent, tokenPath] = process.argv.slice(2);
  let json = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) json += chunk;
  const input = JSON.parse(json) as StopHookInput;
  if (input.hook_event_name === 'Stop') {
    const result = await postHook({ origin, tokenPath }, 'claudeStop', {
      work,
      agent,
      session: input.session_id,
      transcript_path: input.transcript_path,
      stop_hook_active: input.stop_hook_active,
    });
    if (result && 'decision' in result) process.stdout.write(JSON.stringify(result) + '\n');
  }
} catch {
  /* Sakkan is optional in the terminal. */
}
