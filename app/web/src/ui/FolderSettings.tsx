import { useEffect, useState } from 'react';
import { checkFolder, getFolders, setFolders, type FolderInfo } from '../api/folders';
import { restartFolders } from '../api/connection';
import { FolderField, useFolderPath } from './FolderField';

export function FolderSettings() {
  const [info, setInfo] = useState<FolderInfo>();
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    getFolders().then(
      (data) => current && setInfo(data),
      (e) => current && setError(String(e.message ?? e)),
    );
    return () => {
      current = false;
    };
  }, []);
  return info ? <FolderPaths info={info} /> : <p role="status">{error || '正在讀取資料夾…'}</p>;
}
export function FolderPaths({ info }: { info: FolderInfo }) {
  const agent = useFolderPath(info.agent_dir),
    works = useFolderPath(info.works_dir);
  const [confirm, setConfirm] = useState<'empty' | 'occupied'>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const changed = agent.value !== info.agent_dir || works.value !== info.works_dir;
  async function submit(move?: boolean) {
    if (busy || !agent.valid || !works.valid) return;
    setBusy(true);
    setError('');
    try {
      if (move === undefined && works.value !== info.works_dir) {
        const [old, destination] = await Promise.all([
          checkFolder('works', info.works_dir),
          checkFolder('works', works.value),
        ]);
        if (!old.ok || !destination.ok) throw new Error(old.reason || destination.reason || '無法檢查作品資料夾');
        if (old.has_works) {
          setConfirm(destination.nonempty ? 'occupied' : 'empty');
          return;
        }
      }
      await restartFolders(!!move, () =>
        setFolders({ agent_dir: agent.value, works_dir: works.value, move_works: !!move }),
      );
    } catch (e) {
      setConfirm(undefined);
      setError(e instanceof Error ? e.message : '無法變更資料夾');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="settings-paths">
      {info.source === 'env' && (
        <p className="folder-env-note" role="note">
          目前以 --env 啟動；這裡儲存的路徑會寫入 config.json，下次不帶 --env 啟動時會套用。
        </p>
      )}
      {(['agent', 'works'] as const).map((which) => {
        const path = which === 'agent' ? agent : works;
        return (
          <FolderField
            key={which}
            which={which}
            {...path}
            disabled={busy}
            canPick={info.can_pick}
            onChange={(v) => {
              setConfirm(undefined);
              setError('');
              path.onChange(v);
            }}
          />
        );
      })}
      {changed && (
        <div className="folder-actions">
          {error && <p role="alert">{error}</p>}
          {confirm && (
            <section className="folder-confirm" aria-label="確認作品資料夾變更">
              <p>
                {confirm === 'occupied'
                  ? '新的作品資料夾不是空資料夾，無法將作品移入。選擇「不移動」可直接使用該資料夾。'
                  : '是否將現有作品移至新的作品資料夾？'}
              </p>
              <div>
                {confirm === 'empty' && (
                  <button disabled={busy} onClick={() => void submit(true)}>
                    移動作品
                  </button>
                )}
                <button disabled={busy} onClick={() => void submit(false)}>
                  不移動
                </button>
                <button disabled={busy} onClick={() => setConfirm(undefined)}>
                  取消
                </button>
              </div>
            </section>
          )}
          <footer>
            <span>資料夾變更將在重新啟動 Sakkan 後生效。</span>
            <button
              className="setup-start"
              disabled={busy || !!confirm || !works.valid || !agent.valid}
              onClick={() => void submit()}
            >
              儲存並重新啟動
            </button>
          </footer>
        </div>
      )}
    </div>
  );
}
