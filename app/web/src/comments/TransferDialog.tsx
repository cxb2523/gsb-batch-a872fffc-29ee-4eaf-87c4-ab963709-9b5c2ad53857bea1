import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRightLeft, Check, Copy, X } from 'lucide-react';
import { ulid } from 'ulid';
import {
  defaultModelChoice,
  type Agent,
  type HandoffOptions,
  type ModelChoice,
  type TransferSessionBody,
} from '@sakkan/shared';
import { api } from '../api/client';
import { showCommand, toast } from '../api/workspace';
import type { Scene } from '../canvas/geometry';
import { Avatar } from './AgentMenu';
import { menuAgents, type MenuAgent } from './menuAgents';
import { viewThread } from './state';

const sections = [
  ['include_messages', '對話重點與未完成'],
  ['include_assets', '相關畫布素材'],
  ['include_notes', '畫布備註'],
] as const;
const defaults: HandoffOptions = { include_messages: true, include_assets: true, include_notes: true };
const reason = (e: unknown) => (e instanceof Error ? e.message : '請稍後再試');

// A different request (agent or checkbox combination) never displays a previous response.
function useRequest<T>(load: () => Promise<T>) {
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{ load: typeof load; attempt: number; data?: T; error?: string }>();
  useEffect(() => {
    let live = true;
    load().then(
      (data) => {
        if (live) setAnswer({ load, attempt, data });
      },
      (e) => {
        if (live) setAnswer({ load, attempt, error: reason(e) });
      },
    );
    return () => {
      live = false;
    };
  }, [load, attempt]);
  const current = answer?.load === load && answer.attempt === attempt ? answer : undefined;
  return { data: current?.data, error: current?.error, loading: !current, retry: () => setAttempt((n) => n + 1) };
}

function RequestError({ error, retry }: { error: string; retry: () => void }) {
  return (
    <div className="transfer-error" role="alert">
      {error}{' '}
      <button type="button" className="link" onClick={retry}>
        重試
      </button>
    </div>
  );
}

function Models({
  work,
  agent,
  choice,
  change,
}: {
  work: string;
  agent: string;
  choice: ModelChoice;
  change: (c: ModelChoice) => void;
}) {
  const load = useCallback(() => api('getAgentModels', { params: { id: work, agent_id: agent } }), [work, agent]);
  const { data, error, retry, loading } = useRequest(load);
  const current = data?.current;
  const model = data?.models.find((m) => m.id === (choice.model ?? current?.model));
  const defaultModel = data?.models.find((m) => m.id === current?.model);
  const defaultEffort = model && model.id === current?.model ? current.effort : null;
  return (
    <>
      <div className="transfer-models">
        <label>
          模型
          <select
            disabled={!data?.models.length}
            value={choice.model ?? ''}
            onChange={(e) => change({ model: e.target.value || null, effort: null })}
          >
            <option value="">{loading ? '讀取中…' : `預設${defaultModel ? ` · ${defaultModel.name}` : ''}`}</option>
            {data?.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          思考強度
          <select
            disabled={!model?.efforts.length}
            value={choice.effort ?? ''}
            onChange={(e) => change({ ...choice, effort: e.target.value || null })}
          >
            <option value="">{defaultEffort ? `預設 · ${defaultEffort}` : '預設'}</option>
            {model?.efforts.map((e) => (
              <option key={e}>{e}</option>
            ))}
          </select>
        </label>
      </div>
      {error && <RequestError error={`未取得模型，將使用預設。${error}`} retry={retry} />}
    </>
  );
}

const installedAgents = () => api('installedAgents', {});
function useDestination(scene: Scene, source: Agent) {
  const installed = useRequest(installedAgents);
  const [selection, setSelection] = useState<{ key: string; choice: ModelChoice }>();
  const rank = (r: MenuAgent) =>
    r.kind === 'external' ? (r.saved?.id === source.id ? 3 : 2) : Number(r.kind === source.kind);
  // Unlike the normal agent menu, a past session doesn't make an uninstalled CLI available for a new session.
  const rows = installed.loading
    ? []
    : menuAgents(scene.agents, [], installed.data ?? [])
        .filter((r) => r.kind !== 'external' || r.saved?.external_connected_at)
        .sort((a, b) => rank(a) - rank(b));
  const target = rows.find((r) => r.key === selection?.key) ?? rows[0];
  return {
    installed,
    rows,
    target,
    select: (key: string) => setSelection({ key, choice: defaultModelChoice }),
    choice: selection && selection.key === target?.key ? selection.choice : defaultModelChoice,
    change: (choice: ModelChoice) => {
      if (target) setSelection({ key: target.key, choice });
    },
  };
}

function Destination({
  work,
  source,
  destination: d,
}: {
  work: string;
  source: Agent;
  destination: ReturnType<typeof useDestination>;
}) {
  return (
    <section>
      <h3>
        <i>1</i>選擇接手的 Agent
      </h3>
      <div className="transfer-targets" role="radiogroup" aria-label="接手的 Agent">
        {d.rows.map((r) => (
          <label key={r.key} title={r.name}>
            <input
              type="radio"
              name="transfer-agent"
              value={r.key}
              checked={r.key === d.target?.key}
              onChange={() => d.select(r.key)}
            />
            <Avatar kind={r.kind} agent={r.saved} />
            <span>
              {r.name}
              <small>
                {r.kind === 'external'
                  ? r.saved?.id === source.id
                    ? '外部 agent · 新開乾淨對話'
                    : '外部 agent'
                  : r.kind === source.kind
                    ? '新開乾淨對話'
                    : '內建 Agent'}
              </small>
            </span>
          </label>
        ))}
      </div>
      {d.installed.loading && <small role="status">讀取本機 Agent…</small>}
      {d.installed.error && <RequestError error={d.installed.error} retry={d.installed.retry} />}
      {!d.rows.length && !d.installed.loading && !d.installed.error && (
        <small>沒有可接手的 Agent。請先安裝內建 Agent，或連接外部 Agent。</small>
      )}
      {d.target &&
        d.target.kind !== 'external' &&
        (d.target.saved ? (
          <Models key={d.target.key} work={work} agent={d.target.saved.id} choice={d.choice} change={d.change} />
        ) : (
          <small className="transfer-default">模型與思考強度：使用預設（送出時自動套用）</small>
        ))}
    </section>
  );
}

function useSummary(work: string, session: string) {
  const [options, setOptions] = useState(defaults);
  const load = useCallback(
    () => api('handoffSummary', { params: { id: work, session_id: session }, body: options }),
    [work, session, options],
  );
  const preview = useRequest(load);
  const [edit, setEdit] = useState<string | null>(null);
  const text = edit ?? preview.data?.summary ?? '';
  const dirty = edit !== null && edit !== preview.data?.summary;
  function toggle(key: keyof HandoffOptions) {
    if (dirty && !window.confirm('重新整理會取代手動編輯的交班單，要繼續嗎？')) return;
    setEdit(null);
    setOptions((o) => ({ ...o, [key]: !o[key] }));
  }
  return { preview, options, text, setEdit, dirty, toggle };
}
function Summary({ summary: s }: { summary: ReturnType<typeof useSummary> }) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [feedback, setFeedback] = useState<{ text: string; manual: boolean }>();
  const active = feedback?.text === s.text ? feedback : undefined;
  async function copy() {
    try {
      await navigator.clipboard.writeText(s.text);
      setFeedback({ text: s.text, manual: false });
      toast('已複製交班單');
    } catch {
      showCommand(s.text);
      area.current?.focus();
      area.current?.select();
      setFeedback({ text: s.text, manual: true });
    }
  }
  return (
    <section>
      <div className="transfer-step-row">
        <h3>
          <i>2</i>自動整理的交班單
        </h3>
        <button type="button" className="transfer-copy" disabled={!s.text.trim() || s.preview.loading} onClick={copy}>
          {active && !active.manual ? <Check size={13} /> : <Copy size={13} />}只複製交班單
        </button>
      </div>
      <div className="transfer-checks">
        {sections.map(([key, label]) => (
          <label key={key}>
            <input type="checkbox" checked={s.options[key]} onChange={() => s.toggle(key)} />
            {label}
          </label>
        ))}
      </div>
      <textarea
        aria-label="交班單全文"
        ref={area}
        rows={7}
        value={s.text}
        readOnly={!s.preview.data}
        placeholder={s.preview.loading ? '正在整理交班單…' : undefined}
        onChange={(e) => {
          setFeedback(undefined);
          s.setEdit(e.target.value);
        }}
      />
      <small aria-live="polite">
        {active
          ? active.manual
            ? '請按 Ctrl+C 或 ⌘C 複製已選取的交班單。'
            : '已複製交班單'
          : s.dirty
            ? '已手動編輯'
            : '可直接編輯交班單，再交給新 Agent。'}
      </small>
      {s.preview.error && <RequestError error={s.preview.error} retry={s.preview.retry} />}
    </section>
  );
}

const pendingKeys = new Map<string, string>();
function useTransfer(work: string, session: string, close: () => void) {
  const pending = useRef(false);
  const mounted = useRef(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function send(body: Omit<TransferSessionBody, 'client_key'>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(body)));
      const payload = JSON.stringify([work, session, Array.from(new Uint8Array(digest))]);
      const key = pendingKeys.get(payload) ?? ulid();
      pendingKeys.set(payload, key);
      const result = await api('transferSession', {
        params: { id: work, session_id: session },
        body: { ...body, client_key: key },
      });
      if (pendingKeys.get(payload) === key) pendingKeys.delete(payload);
      if (mounted.current) {
        close();
        viewThread(result.thread.id);
        toast(`已交接給 ${result.agent.name}`);
      }
    } catch (e) {
      if (mounted.current) setError(reason(e));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return { send, busy, error };
}

function TransferModal({
  source,
  busy,
  close,
  children,
}: {
  source: string;
  busy: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const dismiss = () => {
    if (!busy) close();
  };
  const backdropPress = useRef(false);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return createPortal(
    <dialog
      className="transfer-backdrop"
      aria-label="換 Agent 接手"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
      onPointerDown={(e) => {
        backdropPress.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (backdropPress.current && e.target === e.currentTarget) dismiss();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          dismiss();
        }
      }}
    >
      <div className="transfer-dialog glass">
        <div className="transfer-heading">
          <div className="transfer-emblem">
            <ArrowRightLeft size={19} />
          </div>
          <div>
            <h2>換 Agent 接手</h2>
            <small title={source}>來源：{source}</small>
          </div>
          <button type="button" className="icon" aria-label="關閉交接視窗" disabled={busy} onClick={dismiss}>
            <X size={17} />
          </button>
        </div>
        {children}
      </div>
    </dialog>,
    document.body,
  );
}

export function TransferDialog({
  scene,
  source,
  session,
  close,
}: {
  scene: Scene;
  source: Agent;
  session: string;
  close: () => void;
}) {
  const work = scene.work.id;
  const title = scene.sessions.find((s) => s.id === session)?.title;
  const destination = useDestination(scene, source);
  const summary = useSummary(work, session);
  const [note, setNote] = useState('');
  const transfer = useTransfer(work, session, close);
  const { target, choice } = destination;
  const ready = !!target && !transfer.busy && !!summary.preview.data && !!summary.text.trim();
  function submit() {
    if (!target || !ready) return;
    const to = target.saved
      ? { target_agent_id: target.saved.id }
      : target.kind !== 'external'
        ? { target_agent_kind: target.kind }
        : null;
    if (to) void transfer.send({ ...to, ...(target.kind !== 'external' && choice), summary: summary.text, note });
  }
  return (
    <TransferModal source={title ? `${source.name} · ${title}` : source.name} busy={transfer.busy} close={close}>
      <div className="transfer-body">
        <fieldset disabled={transfer.busy}>
          <Destination work={work} source={source} destination={destination} />
          <Summary summary={summary} />
          <section>
            <h3>
              <i>3</i>
              <label htmlFor="transfer-note">給新 Agent 的第一句交代</label>
              <small>可留空</small>
            </h3>
            <textarea
              id="transfer-note"
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="留空會請新 Agent 先讀交班單，再繼續處理。"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
          </section>
        </fieldset>
      </div>
      <div className="transfer-footer">
        {transfer.error && (
          <div className="transfer-error" role="alert">
            {transfer.error}
          </div>
        )}
        <button type="button" className="transfer-submit" disabled={!ready} onClick={submit}>
          <ArrowRightLeft size={15} />
          <span>{transfer.busy ? '交接中…' : target ? `交給 ${target.name} 並開始` : '交給新 Agent 並開始'}</span>
        </button>
      </div>
    </TransferModal>
  );
}
