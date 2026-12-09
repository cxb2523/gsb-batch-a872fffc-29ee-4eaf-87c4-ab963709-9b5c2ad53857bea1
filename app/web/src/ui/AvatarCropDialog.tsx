import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import './avatar-crop.css';

const STAGE = 240;
const OUTPUT = 256;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

// Keep the centre in source-image pixels. Every display size, and the PNG, samples the same square.
type Crop = { image: HTMLImageElement; x: number; y: number; zoom: number };
type UpdateCrop = (change: (c: Crop) => Crop) => void;
const side = ({ image, zoom }: Crop) => Math.min(image.naturalWidth, image.naturalHeight) / zoom;
function initialCrop(image: HTMLImageElement): Crop {
  const { naturalWidth: w, naturalHeight: h } = image;
  return { image, x: w / 2, y: h / 2 - Math.max(0, h - w) / 4, zoom: 1 };
}
function bounded(c: Crop): Crop {
  const r = side(c) / 2;
  return { ...c, x: clamp(c.x, r, c.image.naturalWidth - r), y: clamp(c.y, r, c.image.naturalHeight - r) };
}
function zoomTo(c: Crop, value: number) {
  return bounded({ ...c, zoom: clamp(Math.round(value * 100) / 100, 1, 4) });
}
function paint(canvas: HTMLCanvasElement, crop: Crop) {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('無法建立裁切畫布');
  const s = side(crop);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(crop.image, crop.x - s / 2, crop.y - s / 2, s, s, 0, 0, canvas.width, canvas.height);
}
async function exportAvatar(crop: Crop) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = OUTPUT;
  paint(canvas, crop);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw Error('無法輸出 PNG 圖片');
  return new File([blob], 'avatar.png', { type: 'image/png' });
}
function useCropFile(file: File) {
  const [crop, setCrop] = useState<Crop | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    const url = URL.createObjectURL(file);
    const image = new Image();
    setCrop(null);
    setFailed(false);
    image.src = url;
    image.decode().then(
      () => {
        if (!active) return;
        if (image.naturalWidth && image.naturalHeight) setCrop(initialCrop(image));
        else setFailed(true);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
      URL.revokeObjectURL(url);
    };
  }, [file]);
  const update: UpdateCrop = useCallback((change) => setCrop((c) => c && change(c)), []);
  return { crop, failed, update };
}
function CropCanvas({ crop, size, label }: { crop: Crop; size: number; label?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => paint(ref.current!, crop), [crop]);
  return (
    <canvas
      ref={ref}
      width={size * 2}
      height={size * 2}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={!label}
    />
  );
}
function CropStage({ crop, update, busy }: { crop: Crop; update: UpdateCrop; busy: boolean }) {
  const stage = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const el = stage.current!;
    function wheel(e: WheelEvent) {
      e.preventDefault();
      e.stopPropagation();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? STAGE : 1;
      if (!busy) update((c) => zoomTo(c, c.zoom * Math.exp(-e.deltaY * unit * 0.002)));
    }
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [busy, update]);
  function pan(dx: number, dy: number) {
    const width = stage.current!.getBoundingClientRect().width;
    update((c) => bounded({ ...c, x: c.x - (dx * side(c)) / width, y: c.y - (dy * side(c)) / width }));
  }
  function end(e: PointerEvent<HTMLDivElement>) {
    if (pointer.current?.id !== e.pointerId) return;
    pointer.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  }
  return (
    <div
      ref={stage}
      className={'avatar-crop-stage' + (dragging ? ' dragging' : '')}
      role="group"
      aria-label="裁切區域"
      aria-disabled={busy}
      tabIndex={busy ? -1 : 0}
      title="拖曳或用方向鍵移動圖片"
      onKeyDown={(e) => {
        const offset = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!offset || busy) return;
        e.preventDefault();
        const step = ((e.shiftKey ? 12 : 3) * stage.current!.getBoundingClientRect().width) / STAGE;
        pan(offset[0] * step, offset[1] * step);
      }}
      onPointerDown={(e) => {
        if (busy || !e.isPrimary || e.button !== 0 || pointer.current) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        pointer.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        const p = pointer.current;
        if (busy || p?.id !== e.pointerId) return;
        pan(e.clientX - p.x, e.clientY - p.y);
        pointer.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
    >
      <CropCanvas crop={crop} size={STAGE} />
      <div className="avatar-crop-ring" />
    </div>
  );
}
function CropControls({ crop, update, busy }: { crop: Crop; update: UpdateCrop; busy: boolean }) {
  return (
    <div className="avatar-crop-controls">
      <div className="avatar-crop-previews">
        <div>
          設定頭像
          <CropCanvas crop={crop} size={52} label="設定頭像預覽" />
        </div>
        <div>
          畫布氣泡
          <span className="avatar-crop-bubble">
            <CropCanvas crop={crop} size={30} label="畫布氣泡預覽" />
            <i aria-hidden="true">···</i>
          </span>
        </div>
      </div>
      <div className="avatar-crop-zoom">
        <div>
          <span>縮放</span>
          <output>{crop.zoom.toFixed(2)}×</output>
        </div>
        <div>
          <button
            type="button"
            aria-label="縮小"
            disabled={busy || crop.zoom === 1}
            onClick={() => update((c) => zoomTo(c, c.zoom - 0.1))}
          >
            −
          </button>
          <input
            type="range"
            aria-label="縮放"
            min={1}
            max={4}
            step={0.01}
            value={crop.zoom}
            disabled={busy}
            onChange={(e) => {
              const zoom = e.currentTarget.valueAsNumber;
              update((c) => zoomTo(c, zoom));
            }}
          />
          <button
            type="button"
            aria-label="放大"
            disabled={busy || crop.zoom === 4}
            onClick={() => update((c) => zoomTo(c, c.zoom + 0.1))}
          >
            +
          </button>
        </div>
      </div>
      <small>拖曳圖片調整位置，滾動滑鼠可縮放。</small>
    </div>
  );
}

type Props = {
  file: File;
  label: string;
  onSelect: (file: File) => void;
  onApply: (file: File) => Promise<void>;
  onDismiss: () => void;
};
export function AvatarCropDialog({ file, label, onSelect, onApply, onDismiss }: Props) {
  const dialog = useRef<HTMLDialogElement>(null),
    input = useRef<HTMLInputElement>(null);
  const { crop, failed, update } = useCropFile(file);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  async function apply() {
    if (!crop || busy) return;
    setBusy(true);
    setError('');
    try {
      const png = await exportAvatar(crop);
      if (!dialog.current?.open) return;
      await onApply(png);
      if (dialog.current?.open) onDismiss();
    } catch (e) {
      setError(`無法套用頭像，請重試。${e instanceof Error ? e.message : ''}`);
    } finally {
      setBusy(false);
    }
  }
  // Mount beside SettingsWindow: a second showModal() stacks *above* it without inheriting its zoom.
  return createPortal(
    <dialog
      ref={dialog}
      className="glass avatar-crop-dialog"
      aria-label={`調整頭像區域（${label}）`}
      aria-busy={busy}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) onDismiss();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
    >
      <header>
        <h2>調整頭像區域</h2>
        <span>{label}</span>
      </header>
      <div className="avatar-crop-scroll">
        {crop ? (
          <div className="avatar-crop-body">
            <CropStage crop={crop} update={update} busy={busy} />
            <CropControls crop={crop} update={update} busy={busy} />
          </div>
        ) : failed ? (
          <div className="avatar-crop-message">
            <p role="alert">無法讀取這張圖片，請重新選擇圖片檔。</p>
            <button type="button" onClick={() => input.current?.click()}>
              重新選圖
            </button>
            <input
              ref={input}
              hidden
              type="file"
              accept="image/*"
              aria-label="重新選擇圖片檔"
              onChange={(e) => {
                const next = e.currentTarget.files?.[0];
                e.currentTarget.value = '';
                if (next) onSelect(next);
              }}
            />
          </div>
        ) : (
          <p className="avatar-crop-message" role="status">
            正在讀取圖片…
          </p>
        )}
        {error && (
          <p className="avatar-crop-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer>
        <button type="button" disabled={!crop || busy} onClick={() => update((c) => initialCrop(c.image))}>
          重設位置
        </button>
        <button type="button" disabled={busy} onClick={onDismiss}>
          取消
        </button>
        <button className="avatar-crop-apply" type="button" disabled={!crop || busy} onClick={() => void apply()}>
          {busy ? '套用中…' : '套用頭像'}
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}
