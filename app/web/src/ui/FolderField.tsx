import { useCallback, useEffect, useId, useState } from 'react';
import { Folder } from 'lucide-react';
import { checkFolder, pickFolder, type FolderKind, type FolderCheck } from '../api/folders';
import './setup.css';

const titles = { agent: 'agent 的環境資料夾', works: '作品資料夾' };
const descriptions = {
  agent:
    'Sakkan 啟動的 agent 在此資料夾中工作，並讀取其中的設定與技能（例如 CLAUDE.md、AGENTS.md）。變更後，新的對話使用新的資料夾，既有的對話仍使用原本的資料夾。',
  agentSetup:
    'Sakkan 啟動的 agent 在此資料夾中工作，並讀取其中的設定與技能（例如 CLAUDE.md、AGENTS.md）。還沒有設定檔時，先選任一個現有資料夾即可，隨時可改。',
  works: '所有作品的存放位置。',
  worksSetup: '所有作品的存放位置（輸入新資料夾名稱會自動建立）。',
};
export function suggestWorksDir(agentDir: string): string {
  const trimmed = agentDir.trim();
  if (!trimmed) return '';
  const sep = trimmed.includes('\\') ? '\\' : trimmed.includes('/') ? '/' : /^[A-Za-z]:/.test(trimmed) ? '\\' : '/';
  const base = trimmed.replace(/[\\/]+$/, '');
  if (!base) return `${sep}SakkanWorks`;
  if (/^[A-Za-z]:$/.test(base)) return `${base}\\SakkanWorks`;
  return `${base}${sep}SakkanWorks`;
}
export function useFolderPath(initial: string) {
  const [value, setValue] = useState(initial);
  const [checked, setChecked] = useState<string | null>(null);
  const onChange = (next: string) => {
    if (next === value) return;
    setValue(next);
    setChecked(null);
  };
  const onCheck = useCallback((path: string, check: FolderCheck) => setChecked(check.ok ? path : null), []);
  return { value, onChange, onCheck, valid: !!value && value === checked };
}
export type FolderFieldProps = {
  which: FolderKind;
  value: string;
  canPick: boolean;
  disabled?: boolean;
  isSetup?: boolean;
  suggestedPath?: string;
  onChange: (value: string) => void;
  onCheck?: (path: string, check: FolderCheck) => void;
};
export function FolderField({
  which,
  value,
  canPick,
  disabled,
  isSetup,
  suggestedPath,
  onChange,
  onCheck,
}: FolderFieldProps) {
  const id = useId();
  const [error, setError] = useState('');
  const [picking, setPicking] = useState(false);
  const [edited, setEdited] = useState(false);
  useEffect(() => {
    setError(!value && edited ? '請輸入完整路徑' : '');
    if (!value) return;
    let current = true;
    const timer = setTimeout(async () => {
      let check: FolderCheck;
      try {
        check = await checkFolder(which, value);
      } catch (e) {
        check = { ok: false, reason: e instanceof Error ? e.message : '無法檢查路徑' };
      }
      if (!current) return;
      setError(check.reason ?? '');
      onCheck?.(value, check);
    }, 180);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [which, value, onCheck, edited]);
  async function browse() {
    setPicking(true);
    try {
      const { path } = await pickFolder(which);
      if (path) onChange(path);
    } catch (e) {
      setError(e instanceof Error ? e.message : '無法開啟選擇資料夾視窗');
    } finally {
      setPicking(false);
    }
  }
  const help = isSetup ? (which === 'agent' ? descriptions.agentSetup : descriptions.worksSetup) : descriptions[which];
  return (
    <div className="folder-field">
      <label htmlFor={id}>{titles[which]}</label>
      <p id={id + '-help'}>{help}</p>
      <div className="folder-input">
        <div className="folder-input-box">
          <Folder size={14} aria-hidden="true" />
          <input
            id={id}
            value={value}
            onChange={(e) => {
              setEdited(true);
              onChange(e.currentTarget.value);
            }}
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            placeholder="尚未設定"
            aria-invalid={!!error}
            aria-describedby={`${id}-help ${id}-error`}
          />
        </div>
        {canPick && (
          <button type="button" onClick={browse} disabled={disabled || picking}>
            瀏覽…
          </button>
        )}
      </div>
      {suggestedPath && !value && (
        <button
          type="button"
          className="folder-suggestion"
          title={suggestedPath}
          disabled={disabled}
          onClick={() => onChange(suggestedPath)}
        >
          直接設為 {suggestedPath}
        </button>
      )}
      <span id={id + '-error'} role="status">
        {error}
      </span>
    </div>
  );
}
