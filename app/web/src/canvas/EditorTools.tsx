import { canCrop, toggleTool, useArtistTools } from './artist/useArtistTools';
import { isRaster } from './media/session';
import {
  Eraser,
  ArrowDown,
  ArrowUp,
  ClipboardCopy,
  Copy,
  Crop,
  Download,
  Eye,
  EyeOff,
  FolderSearch,
  Lock,
  Trash2,
  Unlock,
} from 'lucide-react';
import { IconButton } from '../ui/components';
import { run } from '../api/workspace';
import type { Scene, Tile } from './geometry';
import { step, update } from './actions';
import { itemActions, runItemAction } from './itemExport';
import { bindingHint } from '../input/match';
import { useInputs } from '../input/store';
import { FreezeButton } from './media/MediaControls';
export function EditorTools({ scene, t }: { scene: Scene; t: Tile }) {
  const tool = useArtistTools((s) => s.tool);
  return (
    <div className="tools">
      <IconButton
        icon={ArrowUp}
        label="上移一層"
        disabled={t.locked}
        title={t.locked ? '已鎖定' : undefined}
        onClick={() => run(() => step(scene, t, 1))}
      />
      <IconButton
        icon={ArrowDown}
        label="下移一層"
        disabled={t.locked}
        title={t.locked ? '已鎖定' : undefined}
        onClick={() => run(() => step(scene, t, -1))}
      />
      <IconButton
        icon={t.hidden ? EyeOff : Eye}
        label={t.hidden ? '顯示' : '隱藏'}
        onClick={() => run(() => update(scene, t, { hidden: !t.hidden }))}
      />
      <IconButton
        icon={t.locked ? Lock : Unlock}
        label={t.locked ? '解除鎖定' : '鎖定'}
        onClick={() => run(() => update(scene, t, { locked: !t.locked }))}
      />
      {t.kind !== 'note' && (
        <IconButton
          icon={Crop}
          label="裁切"
          disabled={!canCrop(t)}
          aria-pressed={tool?.kind === 'crop' && tool.id === t.id}
          onClick={() => toggleTool({ kind: 'crop', id: t.id })}
        />
      )}
      {t.current_version && isRaster(t) && (
        <IconButton
          icon={Eraser}
          label="軟邊遮罩"
          disabled={t.locked}
          aria-pressed={tool?.kind === 'mask' && tool.id === t.id}
          onClick={() => toggleTool({ kind: 'mask', id: t.id })}
        />
      )}
      <ItemButton action="duplicate" scene={scene} t={t} />
      <FreezeButton id={scene.work.id} t={t} />
      <ItemButton action="delete" scene={scene} t={t} />
    </div>
  );
}

const itemButtons = {
  download: [Download, '另存'],
  clipboard: [ClipboardCopy, '複製到剪貼簿'],
  reveal: [FolderSearch, '在資料夾中顯示'],
  duplicate: [Copy, '複製一份'],
  delete: [Trash2, '刪除'],
} as const;
function ItemButton({ action, scene, t }: { action: keyof typeof itemButtons; scene: Scene; t: Tile }) {
  const [icon, label] = itemButtons[action];
  const hint = useInputs((s) => bindingHint(action, s.bindings));
  return (
    <IconButton
      icon={icon}
      label={label}
      title={hint ? `${label}（${hint}）` : label}
      className={action === 'delete' ? 'danger' : undefined}
      onClick={() => runItemAction(action, scene, t)}
    />
  );
}
export function TakeOut({ scene, t }: { scene: Scene; t: Tile }) {
  const actions = itemActions(t);
  if (!actions.length) return null;
  const label = '儲存';
  return (
    <div className="take-out" role="group" aria-label={label}>
      <span>{label}</span>
      {actions.map((action) => (
        <ItemButton key={action} action={action} scene={scene} t={t} />
      ))}
    </div>
  );
}
