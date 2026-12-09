import { useStore } from 'zustand';
import { disconnected, restarting } from '../api/connection';
import { DisconnectedError } from '../api/apiError';
import { useSpace } from '../api/workspace';
import { Toast } from './components';
import './disconnected.css';

export function Disconnected() {
  const restart = useStore(restarting);
  const offline = useStore(disconnected);
  // Non-API reads (for example copying an image) may pass the browser's own error to the capsule.
  const networkNotice = useSpace((s) => {
    const text = s.notice?.text ?? '';
    return text.includes(DisconnectedError.text) || /failed to fetch|networkerror|load failed/i.test(text);
  });
  if (restart) return null;
  return (
    <>
      {offline && (
        <div className="disconnected-banner" role="alert">
          <strong>Sakkan 已經關掉了，重新點 Start-Sakkan.cmd 開啟</strong>
          <span>連回來這條會自己消失</span>
        </div>
      )}
      {!(offline && networkNotice) && <Toast />}
    </>
  );
}
