import { useEffect, useState } from 'react';
import { getFolders, setupFolders, type FolderInfo } from '../api/folders';
import { FolderField, suggestWorksDir, useFolderPath } from './FolderField';
import { disconnected } from '../api/connection';
import { DisconnectedError } from '../api/apiError';
import { Disconnected } from './Disconnected';

export function Setup({ info, onReady }: { info: FolderInfo; onReady: () => void }) {
  const agent = useFolderPath(info.agent_dir),
    works = useFolderPath(info.works_dir);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  return (
    <main className="setup-page">
      <form
        className="setup-card"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || !agent.valid || !works.valid) return;
          setBusy(true);
          setError('');
          try {
            await setupFolders({ agent_dir: agent.value, works_dir: works.value });
            onReady();
          } catch (e) {
            setError(e instanceof Error ? e.message : '無法完成資料夾設定');
            setBusy(false);
          }
        }}
      >
        <div className="setup-eyebrow">SAKKAN · IMAGENATION IS ALL YOU NEED</div>
        <h1>設定資料夾</h1>
        <p>開始使用 Sakkan 前，請先設定以下兩個資料夾。</p>
        <FolderField which="agent" {...agent} canPick={info.can_pick} disabled={busy} isSetup />
        <FolderField
          which="works"
          {...works}
          canPick={info.can_pick}
          disabled={busy}
          isSetup
          suggestedPath={agent.valid && !works.value ? suggestWorksDir(agent.value) : undefined}
        />
        {error && (
          <p className="setup-error" role="alert">
            {error}
          </p>
        )}
        <footer>
          <button className="setup-start" disabled={!agent.valid || !works.valid || busy}>
            開始使用
          </button>
        </footer>
      </form>
    </main>
  );
}
export function FolderGate({ children }: { children: React.ReactNode }) {
  const [info, setInfo] = useState<FolderInfo>();
  const [retry, setRetry] = useState(0),
    [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  useEffect(
    () =>
      disconnected.subscribe((disconnected) => {
        setOffline(disconnected);
        if (!disconnected) setRetry((count) => count + 1);
      }),
    [],
  );
  useEffect(() => {
    let valid = true;
    getFolders().then(
      (result) => {
        if (valid) {
          setInfo(result);
          setError(result.restart_error ?? '');
        }
      },
      (e) => {
        if (valid && !(e instanceof DisconnectedError)) setError(e instanceof Error ? e.message : '無法讀取資料夾設定');
      },
    );
    return () => {
      valid = false;
    };
  }, [retry]);
  if (!info && offline) return <Disconnected />;
  if (error)
    return (
      <main className="setup-page">
        <section className="setup-card" role="alert">
          <p>{error}</p>
          <footer>
            <button
              className="setup-start"
              onClick={() => {
                setError('');
                if (!info) setRetry((count) => count + 1);
              }}
            >
              {info ? '繼續' : '重試'}
            </button>
          </footer>
        </section>
      </main>
    );
  if (!info) return null;
  return info.source === 'setup' ? <Setup info={info} onReady={() => setRetry(retry + 1)} /> : children;
}
