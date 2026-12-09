import { Info } from 'lucide-react';
import { SAKKAN_AUTHOR, type Agent, type Message } from '@sakkan/shared';
import { useProfile } from '../api/agentView';
export function MessageText({ message, agent }: { message: Message; agent: Agent }) {
  const userName = useProfile((s) => s.user_name);
  if (message.role === 'agent' && message.author === SAKKAN_AUTHOR)
    return (
      <div className="sakkan-message">
        <small>
          <Info size={14} aria-hidden="true" />
          {SAKKAN_AUTHOR}
        </small>
        <p>{message.text}</p>
      </div>
    );
  return (
    <>
      <small className={message.role === 'agent' ? `author-${agent.kind}` : ''}>
        {message.role === 'user' ? userName : (message.author ?? agent.name)}
      </small>
      <p>{message.text}</p>
    </>
  );
}
