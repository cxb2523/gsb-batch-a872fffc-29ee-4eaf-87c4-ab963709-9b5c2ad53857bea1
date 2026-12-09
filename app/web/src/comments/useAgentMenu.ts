import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AGENT_INFO, type BuiltinAgentKind } from '@sakkan/shared';
import { api } from '../api/client';
import { run, select } from '../api/workspace';
import type { Scene } from '../canvas/geometry';
import { agentSessions, type Target } from './model';
import { editDraft, useComments } from './state';
import { useAgentMenuPosition } from './useAgentMenuPosition';
import { menuAgents, type MenuAgent } from './menuAgents';

export function useAgentMenu(scene: Scene, context: boolean) {
  const draftId = useComments((s) => s.draft?.id);
  const menu = useComments((s) => (context ? s.picking : s.menu));
  const [branch, setBranch] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = scene.work.id;
  const intent = useRef(0),
    auto = useRef(true);
  const [installed, setInstalled] = useState<BuiltinAgentKind[]>();
  const rows = menuAgents(scene.agents, scene.sessions, installed ?? []);
  const { ref, main, left, position } = useAgentMenuPosition(menu, context, branch, rows.length);
  useEffect(() => {
    if (!menu) return;
    let live = true;
    setInstalled(undefined);
    run(async () => {
      const data = await api('installedAgents', {});
      if (live) setInstalled(data);
    });
    const close = (e: PointerEvent) => {
      if (ref.current?.contains(e.target as Node)) return;
      if (context) {
        useComments.setState({ draft: null, picking: false });
        select(null);
      } else useComments.setState({ menu: false });
    };
    window.addEventListener('pointerdown', close, true);
    return () => {
      live = false;
      window.removeEventListener('pointerdown', close, true);
    };
  }, [id, menu, context]);
  useLayoutEffect(() => {
    auto.current = true;
    setBusy(false);
    return () => {
      ++intent.current;
    };
  }, [id, draftId, menu]);
  const choose = (value: Target) => {
    ++intent.current;
    const s = useComments.getState();
    if (s.draft?.workId !== id || s.draft.id !== draftId || s.hidden || !(context ? s.picking : s.menu)) return;
    editDraft({ target: value });
    useComments.setState({ menu: false, picking: false });
    ref.current?.closest('.composer')?.querySelector('textarea')?.focus();
  };
  const create = (row: MenuAgent) => {
    if (row.saved) return choose({ agentId: row.saved.id, sessionId: null });
    if (row.kind === 'external' || busy) return;
    const kind = row.kind;
    const selection = ++intent.current;
    setBusy(true);
    run(async () => {
      try {
        const a = await api('createAgent', { params: { id }, body: { kind, name: AGENT_INFO[kind].name } });
        if (selection === intent.current) {
          setBusy(false);
          choose({ agentId: a.id, sessionId: null });
        }
      } finally {
        if (selection === intent.current) setBusy(false);
      }
    });
  };
  useEffect(() => {
    if (!context || !menu || installed === undefined || !auto.current || branch) return;
    auto.current = false;
    if (rows.length !== 1) return;
    const sessions = agentSessions(scene.sessions, rows[0].saved?.id);
    if (sessions.length === 0) create(rows[0]);
    else if (sessions.length === 1) choose({ agentId: sessions[0].agent_id, sessionId: sessions[0].id });
  }, [context, menu, installed, draftId, branch]);
  const toggle = () => {
    if (useComments.getState().sending) return;
    setBranch(null);
    useComments.setState({ menu: !menu, modelMenu: null });
  };
  return { menu, branch, setBranch, left, busy, ref, main, rows, choose, create, toggle, position };
}
