import { useState } from 'react';
import { Swatches } from './Swatches';
import { fontRange } from './textStyle';
const backgrounds = [
  { label: '無底色', value: null },
  { label: '黑底', value: '#000000' },
  { label: '白底', value: '#ffffff' },
];
export function TextStyles({
  size,
  background,
  custom,
  disabled,
  setSize,
  setBackground,
  pick,
}: {
  size: number;
  background: string | null;
  custom: string | null;
  disabled: boolean;
  setSize: (n: number) => void;
  setBackground: (c: string | null) => void;
  pick: (c: string) => void;
}) {
  const [preview, setPreview] = useState<number | null>(null);
  const commit = () => {
    if (preview !== null && preview !== size) setSize(preview);
    setPreview(null);
  };
  return (
    <div className="text-styles">
      <span>底色</span>
      <Swatches
        choices={backgrounds}
        value={background}
        custom={custom}
        change={setBackground}
        pick={pick}
        label="自訂底色"
        disabled={disabled}
      />
      <label className="opacity">
        字級
        <input
          aria-label="字級"
          type="range"
          disabled={disabled}
          min={fontRange.min}
          max={fontRange.max}
          value={preview ?? size}
          onChange={(e) => setPreview(e.currentTarget.valueAsNumber)}
          onPointerUp={commit}
          onKeyUp={commit}
          onBlur={commit}
        />
        <span>{preview ?? size}</span>
      </label>
    </div>
  );
}
