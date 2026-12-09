import { useRef, useState, type KeyboardEvent, type ReactNode, type MouseEvent } from 'react';
import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import {
  AGENT_INFO,
  agentAvatar,
  userAvatar,
  DEFAULT_SESSION_TITLE,
  type Agent,
  type AvatarTarget,
} from '@sakkan/shared';
import { avatarUrl, useProfile } from '../api/agentView';
import type { Scene, Point } from '../canvas/geometry';
import { edited } from '../ui/WorkRow';
import { agentSessions, type Target } from './model';
import { useAgentMenu } from './useAgentMenu';
import { ExternalPrompt } from './ExternalPrompt';
import type { MenuAgent } from './menuAgents';
const AGENT_HINTS: Partial<Record<Agent['kind'], string>> = {
  pi: '終端 agent',
  agy: 'Antigravity',
};
export function agentMenuHint(row: Pick<MenuAgent, 'kind' | 'name'>): string | undefined {
  const hint = AGENT_HINTS[row.kind];
  return hint && row.name === AGENT_INFO[row.kind].name ? hint : undefined;
}
function AvatarImage({ src, fallback }: { src: string; fallback: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    fallback
  ) : (
    <img className="avatar-image" src={src} alt="" draggable={false} onError={() => setFailed(true)} />
  );
}
export function Avatar({ agent, kind = agent?.kind ?? 'user' }: { agent?: Agent; kind?: AvatarTarget }) {
  const url = useProfile((s) => avatarUrl(s.avatars[kind]));
  const letter = useProfile((s) =>
    kind === 'user'
      ? userAvatar(s.user_name)
      : agentAvatar(kind, agent?.external_connected_at ? agent.name : undefined),
  );
  const info = kind === 'user' ? undefined : AGENT_INFO[kind];
  return (
    <span
      aria-hidden="true"
      className={`comment-avatar av-${kind}`}
      style={info && 'avatarStyle' in info ? info.avatarStyle : undefined}
    >
      {url ? <AvatarImage key={url} src={url} fallback={letter} /> : letter}
    </span>
  );
}
function keys(e: KeyboardEvent, open: (id: string | null) => void) {
  const root = e.currentTarget,
    button = (e.target as HTMLElement).closest('button'),
    sub = button?.closest('.agent-sub');
  const rows = Array.from(
    root.querySelectorAll<HTMLButtonElement>(sub ? '.agent-sub button:not(:disabled)' : '.branch-row > button'),
  );
  const i = button ? rows.indexOf(button) : -1;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp')
    rows[
      ((i < 0 && e.key === 'ArrowUp' ? 0 : i) + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
    ]?.focus();
  else if (!sub && (e.key === 'ArrowRight' || e.key === 'Enter')) {
    const id = (button ?? rows[0])?.parentElement?.dataset.branch;
    if (!id) return;
    open(id);
    requestAnimationFrame(() => root.querySelector<HTMLButtonElement>('.agent-sub button')?.focus());
  } else if (sub && e.key === 'ArrowLeft') {
    root.querySelector<HTMLButtonElement>('.branch-row.active > button')?.focus();
    open(null);
  } else return;
  e.preventDefault();
}
function Branch({
  id,
  active,
  hover,
  open,
  children,
}: {
  id: string;
  active: boolean;
  hover: (e: MouseEvent) => void;
  open: () => void;
  children: ReactNode;
}) {
  return (
    <div className={'branch-row' + (active ? ' active' : '')} data-branch={id} onMouseMove={hover} onMouseEnter={hover}>
      <button onClick={open}>
        {children}
        <ChevronRight size={13} />
      </button>
    </div>
  );
}
type BranchMenu = Pick<ReturnType<typeof useAgentMenu>, 'busy' | 'create' | 'choose' | 'left'> & {
  row?: MenuAgent;
  branch: string;
  scene: Scene;
  target: Target;
  context: boolean;
};
function SubMenu({ row, branch, scene, target, context, left, busy, choose, create }: BranchMenu) {
  return (
    <div className={'glass agent-sub ' + (left ? 'to-left ' : '') + (branch === 'connect' ? 'external-prompt' : '')}>
      {branch === 'connect' ? (
        <ExternalPrompt work={scene.work.id} />
      ) : (
        row && (
          <>
            {context && <small>{row.name} 的對話</small>}
            {agentSessions(scene.sessions, row.saved?.id).map((s) => (
              <button
                key={s.id}
                aria-pressed={!context && target.sessionId === s.id}
                onClick={() => choose({ agentId: s.agent_id, sessionId: s.id })}
              >
                <span>{s.title}</span>
                {context && <time dateTime={s.updated_at}>{edited(s.updated_at)}</time>}
              </button>
            ))}
            <button disabled={busy} onClick={() => create(row)}>
              <Plus size={13} />
              {DEFAULT_SESSION_TITLE}
            </button>
          </>
        )
      )}
    </div>
  );
}
export function AgentMenu({ scene, target, context = false }: { scene: Scene; target: Target; context?: boolean }) {
  const { menu, branch, setBranch, left, busy, ref, main, rows, choose, create, toggle, position } = useAgentMenu(
    scene,
    context,
  );
  const last = useRef<Point | null>(null);
  const agent = scene.agents.find((a) => a.id === target.agentId),
    session = scene.sessions.find((s) => s.id === target.sessionId);
  const row = (id: string, body: ReactNode) => (
    <Branch
      key={id}
      id={id}
      active={id === branch}
      open={() => setBranch(id)}
      hover={(e) => {
        const at = { x: e.clientX, y: e.clientY },
          from = last.current,
          sub = main.current?.querySelector('.agent-sub')?.getBoundingClientRect();
        if (branch && branch !== id && from && sub) {
          const edge = left ? sub.right : sub.left,
            t = (at.x - from.x) / (edge - from.x);
          if (t > 0 && t < 1 && at.y >= from.y + t * (sub.top - from.y) && at.y <= from.y + t * (sub.bottom - from.y))
            return;
        }
        last.current = at;
        setBranch(id);
      }}
    >
      {body}
    </Branch>
  );
  return (
    <div className={'agent-picker' + (context ? ' context-picker' : '')} ref={ref}>
      {!context && (
        <button className="agent-trigger" aria-expanded={menu} onClick={toggle}>
          {agent ? (
            <>
              <Avatar agent={agent} />
              <span>
                {agent.name} · {session?.title ?? DEFAULT_SESSION_TITLE}
              </span>
            </>
          ) : (
            '選擇 agent'
          )}
          <ChevronDown size={12} />
        </button>
      )}
      {menu && (
        <div
          className={'glass agent-menu' + (context ? ' context-agent-menu' : '')}
          ref={main}
          tabIndex={-1}
          onKeyDown={(e) => keys(e, setBranch)}
        >
          {context && rows.length > 0 && <small>交給誰？</small>}
          <div className="agent-rows" onScroll={position}>
            {rows.map((a) => {
              const hint = agentMenuHint(a);
              return row(
                a.key,
                <>
                  <Avatar kind={a.kind} agent={a.saved} />
                  <span>
                    {a.name}
                    {hint && (
                      <span className="agent-hint" aria-hidden="true">
                        {hint}
                      </span>
                    )}
                    {!context && agent && agent.id === a.saved?.id && (
                      <small>{session?.title ?? DEFAULT_SESSION_TITLE}</small>
                    )}
                  </span>
                </>,
              );
            })}
          </div>
          {rows.length === 0 && (
            <p className="agent-empty-hint">未偵測到本機 CLI，可點下方接上 Antigravity、Cursor 等 AI</p>
          )}
          {row(
            'connect',
            <>
              <Plus size={14} />
              <span>接上其他 agent</span>
            </>,
          )}
          {branch && (
            <SubMenu
              row={rows.find((a) => a.key === branch)}
              {...{ branch, scene, target, context, left, busy, choose, create }}
            />
          )}
        </div>
      )}
    </div>
  );
}
