import { useState, type CSSProperties } from 'react';
import type { Background } from '@sakkan/shared';
import { asset } from '../api/client';

type Frame = { key: string; setting: Background; id: string };
function paint({ setting, id }: Frame): CSSProperties | undefined {
  if (setting.kind !== 'image') return;
  return {
    backgroundImage: `url("${asset('getBlob', { id, sha: setting.sha })}")`,
    inset: -2 * setting.blur,
    filter: `brightness(${setting.brightness}) blur(${setting.blur}px)`,
  };
}
export function Backdrop({ setting, id }: { setting: Background; id: string }) {
  const key = `${id}:${setting.kind === 'image' ? setting.sha : setting.kind}`;
  const frame = { key, setting, id };
  const [current, setCurrent] = useState(frame);
  const [previous, setPrevious] = useState<Frame | null>(null);
  if (key !== current.key) {
    setPrevious(current);
    setCurrent(frame);
  } else if (setting !== current.setting) setCurrent(frame);
  return (
    <div className="backdrop" aria-hidden="true">
      {previous && (
        <div className="back-frame" key={previous.key}>
          <div className={'back-art ' + previous.setting.kind} style={paint(previous)} />
        </div>
      )}
      <div className="back-frame incoming" key={key} onAnimationEnd={() => setPrevious(null)}>
        <div className={'back-art ' + setting.kind} style={paint(frame)} />
      </div>
    </div>
  );
}
