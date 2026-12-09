import { useState } from 'react';
import { Brush, Circle, MoveUpRight, Type, Eye, EyeOff, Trash2 } from 'lucide-react';
import { strokeDataSchema } from '@sakkan/shared';
import { IconButton, token } from '../../ui/components';
import { patch, remove, run } from '../../api/workspace';
import type { Tile } from '../geometry';
import { naturalSize } from './geometry';
import { fontPixels, fontRatio } from './textStyle';
import { Swatches } from './Swatches';
import { TextStyles } from './TextStyles';
import { usePen } from './settings';
import { bindingHint } from '../../input/match';
import { useInputs } from '../../input/store';

const tools = [
  ['pen', '自由畫', Brush],
  ['ellipse', '圈', Circle],
  ['arrow', '箭頭', MoveUpRight],
  ['text', '文字', Type],
] as const;
const colors = [
  ['yellow', '黃色'],
  ['red', '紅色'],
  ['white', '白色'],
] as const;
function Weights({ value, disabled, change }: { value: number; disabled: boolean; change: (v: number) => void }) {
  return (
    <span className="weights">
      {[3, 6].map((width) => (
        <button
          type="button"
          key={width}
          disabled={disabled}
          aria-pressed={value === width}
          onClick={() => change(width)}
        >
          {width === 3 ? '細' : '粗'}
        </button>
      ))}
    </span>
  );
}
export function Brushes({ id, t, parent }: { id: string; t: Tile; parent?: Tile }) {
  const pen = usePen(),
    stroke = t.kind === 'stroke' ? strokeDataSchema.parse(t.data_json) : null;
  const [swatches] = useState(() => colors.map(([name, label]) => ({ label, value: token(name) })));
  const deleteHint = useInputs((s) => bindingHint('delete', s.bindings));
  const toolsDisabled = t.locked || t.hidden || !pen.show;
  const text = stroke ? stroke.tool === 'text' : pen.tool === 'text';
  const height = naturalSize(parent ?? t).height;
  function change(
    fields: { color: string } | { width: number } | { background: string | null } | { font_size: number },
  ) {
    if (stroke) run(() => patch(id, t.id, { rev: t.rev, data_json: { ...stroke, ...fields } }));
    else if ('color' in fields) pen.setColor(fields.color);
    else if ('width' in fields) pen.setWidth(fields.width);
    else if ('background' in fields) pen.setBackground(fields.background);
  }
  return (
    <>
      <div className="brushes">
        {!stroke &&
          tools.map(([tool, label, icon]) => (
            <IconButton
              key={tool}
              label={label}
              icon={icon}
              disabled={toolsDisabled}
              title={toolsDisabled ? '請先顯示圖片與標註並解除鎖定' : undefined}
              aria-pressed={pen.tool === tool}
              onClick={() => pen.setTool(pen.tool === tool ? null : tool)}
            />
          ))}
        <Swatches
          choices={swatches}
          value={stroke?.color ?? pen.color}
          disabled={t.locked || (!!stroke && t.owner !== 'user')}
          custom={pen.customColor}
          label="自訂字色或筆色"
          change={(color) => {
            if (color && color !== (stroke?.color ?? pen.color)) change({ color });
          }}
          pick={(color) => {
            pen.setCustomColor(color);
            change({ color });
          }}
        />
        {!text && (
          <Weights
            value={stroke?.width ?? pen.width}
            disabled={t.locked || (!!stroke && t.owner !== 'user')}
            change={(width) => change({ width })}
          />
        )}
        {stroke ? (
          <IconButton
            icon={Trash2}
            className="pen-end danger"
            label="刪除"
            title={deleteHint ? `刪除（${deleteHint}）` : '刪除'}
            onClick={() => run(() => remove(id, t.id))}
          />
        ) : (
          <IconButton
            icon={pen.show ? Eye : EyeOff}
            className="pen-end"
            label="顯示我的標註"
            aria-pressed={pen.show}
            onClick={() => pen.visibility(!pen.show)}
          />
        )}
      </div>
      {text && (
        <TextStyles
          disabled={t.locked}
          size={stroke?.tool === 'text' ? Math.round(fontPixels(stroke.font_size, height)) : pen.fontSize}
          background={stroke?.tool === 'text' ? (stroke.background ?? null) : pen.background}
          custom={pen.customBackground}
          setSize={(size) => (stroke ? change({ font_size: fontRatio(size, height) }) : pen.setFontSize(size))}
          setBackground={(background) => change({ background })}
          pick={(background) => {
            pen.setCustomBackground(background);
            change({ background });
          }}
        />
      )}
    </>
  );
}
