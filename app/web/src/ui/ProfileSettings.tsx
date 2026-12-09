import { useRef, useState, type ReactNode } from 'react';
import { AGENT_INFO, AGENT_KINDS, DEFAULT_USER_NAME, type AvatarTarget } from '@sakkan/shared';
import { deleteAvatar, saveUserName, uploadAvatar, useProfile } from '../api/agentView';
import { Avatar } from '../comments/AgentMenu';
import { AvatarCropDialog } from './AvatarCropDialog';

function NameField() {
  const saved = useProfile((s) => s.user_name);
  const [draft, setDraft] = useState<string | null>(null),
    [error, setError] = useState(''),
    [saving, setSaving] = useState(false);
  async function commit() {
    if (draft === null || saving) return;
    const next = draft.trim();
    if (!next || next.length > 30) {
      setError(!next ? '名稱不能空白' : '名稱最多 30 個字');
      return;
    }
    if (next === saved) {
      setDraft(null);
      return;
    }
    setSaving(true);
    try {
      await saveUserName(next);
      setDraft(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '無法儲存名稱');
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="profile-name">
      <label htmlFor="profile-user-name">使用者名稱</label>
      <input
        id="profile-user-name"
        type="text"
        maxLength={30}
        value={draft ?? saved}
        readOnly={saving}
        aria-invalid={!!error}
        aria-describedby={error ? 'profile-name-error' : 'profile-name-help'}
        onChange={(e) => {
          setDraft(e.currentTarget.value);
          setError('');
        }}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
      {error ? (
        <small role="alert" id="profile-name-error">
          {error}
        </small>
      ) : (
        <small id="profile-name-help">1～30 字，按 Enter 或離開欄位儲存。</small>
      )}
    </div>
  );
}
function AvatarRow({ target, label, children }: { target: AvatarTarget; label: string; children?: ReactNode }) {
  const custom = useProfile((s) => !!s.avatars[target]);
  const input = useRef<HTMLInputElement>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function change(write: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await write();
    } catch (e) {
      setError(e instanceof Error ? e.message : '無法變更頭像');
    } finally {
      setBusy(false);
    }
  }
  const choose = () => input.current?.click();
  return (
    <div className="profile-row" role="group" aria-label={label} aria-busy={busy}>
      <button
        type="button"
        className="profile-preview"
        aria-label={`選擇${label}頭像`}
        disabled={busy}
        onClick={choose}
      >
        <Avatar kind={target} />
      </button>
      {children ?? <span className="profile-agent-name">{label}</span>}
      <input
        type="file"
        hidden
        accept="image/*"
        ref={input}
        aria-label={`${label}的圖片檔`}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (file) {
            setError('');
            setPendingFile(file);
          }
        }}
      />
      <div className="profile-actions">
        <button type="button" disabled={busy} onClick={choose}>
          換頭像
        </button>
        {custom && (
          <button type="button" disabled={busy} onClick={() => void change(() => deleteAvatar(target))}>
            恢復預設
          </button>
        )}
      </div>
      {error && <small role="alert">{error}</small>}
      {pendingFile && (
        <AvatarCropDialog
          file={pendingFile}
          label={label}
          onSelect={setPendingFile}
          onApply={(png) => uploadAvatar(target, png)}
          onDismiss={() => setPendingFile(null)}
        />
      )}
    </div>
  );
}
export function ProfileSettings() {
  return (
    <>
      <section className="settings-field profile-user">
        <h3>使用者（{DEFAULT_USER_NAME}）</h3>
        <AvatarRow target="user" label="使用者">
          <NameField />
        </AvatarRow>
      </section>
      <section className="settings-field profile-agents">
        <h3>Agent 頭像</h3>
        {AGENT_KINDS.map((kind) => (
          <AvatarRow key={kind} target={kind} label={AGENT_INFO[kind].name} />
        ))}
      </section>
    </>
  );
}
