import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Layers, Trash2 } from 'lucide-react';
import { between, type ImageLayer, type RequestOf, THUMB_SIZES } from '@sakkan/shared';
import { api } from '../api/client';
import { actorAgent } from '../api/agentView';
import { token } from '../ui/components';
import { run, useSpace } from '../api/workspace';
import { Avatar } from '../comments/AgentMenu';
import type { Size } from '../comments/model';
import type { Scene, Tile, Point } from './geometry';
import { imageUrl } from './layerAssets';
import { useLayerPosition } from './layerPosition';
import { isRaster } from './media/session';
import './layers.css';
type Props = {
  scene: Scene;
  t: Tile;
  layers: ImageLayer[];
  size: Size;
  at: Point;
  preview: (v: { id: string; opacity: number } | null) => void;
};
type Patch = RequestOf<'patchLayer'>['body'];
function Controls({
  layer,
  locked,
  preview,
  patch,
  remove,
}: {
  layer?: ImageLayer;
  locked: boolean;
  preview: Props['preview'];
  patch: (fields: Patch) => Promise<unknown>;
  remove: () => void;
}) {
  const [value, setValue] = useState<number | null>(null),
    draft = useRef<number | null>(null);
  useEffect(
    () => () => {
      preview(null);
    },
    [preview],
  );
  const commit = () => {
    const opacity = draft.current;
    if (opacity === null) return;
    draft.current = null;
    run(async () => {
      try {
        await patch({ opacity });
      } finally {
        preview(null);
        setValue(null);
      }
    });
  };
  const pct = Math.round(100 * (value ?? layer?.opacity ?? 1));
  return (
    <div className="layer-controls">
      <input
        type="range"
        aria-label="圖層透明度"
        min="0"
        max="100"
        value={pct}
        disabled={!layer || locked}
        onChange={(e) => {
          const opacity = Number(e.target.value) / 100;
          draft.current = opacity;
          setValue(opacity);
          preview({ id: layer!.id, opacity });
        }}
        onKeyUp={commit}
        onPointerUp={commit}
        onPointerCancel={commit}
        onBlur={commit}
      />
      <span>{pct}%</span>
      {layer && (
        <button aria-label="刪除圖層" disabled={locked} onClick={remove}>
          <Trash2 size={14} />
        </button>
      )}
    </div>
  );
}
function LayerRow({
  scene,
  t,
  layer,
  selected,
  choose,
  preview,
  drop,
}: Pick<Props, 'scene' | 't' | 'preview'> & {
  layer?: ImageLayer;
  selected: string | null;
  choose: (id: string) => void;
  drop: (from: string, target: ImageLayer) => void;
}) {
  const id = scene.work.id,
    key = layer?.id ?? 'base',
    chosen = selected === key,
    editable = !!layer && !t.locked;
  const params = { id, layer_id: key };
  const patch = (body: Patch) => api('patchLayer', { params, body });
  const name = layer?.name ?? `原圖 v${t.current_version!.num}`;
  const agent = actorAgent(layer?.created_by ?? t.current_version!.created_by, scene.agents);
  const transfer = 'application/x-sakkan-layer';
  return (
    <div
      className={chosen ? 'chosen' : ''}
      draggable={editable}
      onDragStart={(e) => e.dataTransfer.setData(transfer, key)}
      onDragOver={(e) => {
        if (editable) e.preventDefault();
      }}
      onDrop={(e) => {
        if (editable) {
          e.preventDefault();
          drop(e.dataTransfer.getData(transfer), layer!);
        }
      }}
    >
      <div className="layer-row">
        <button className="layer-name" aria-pressed={chosen} onClick={() => choose(key)}>
          <img
            draggable={false}
            src={imageUrl(id, layer?.blob_sha ?? t.current_version!.blob_sha, THUMB_SIZES[0])}
            alt=""
          />
          <Avatar agent={agent} />
          <span>{name}</span>
        </button>
        <button
          aria-label={`${layer?.visible === false ? '顯示' : '隱藏'}${name}`}
          disabled={!editable}
          onClick={() => layer && run(() => patch({ visible: !layer.visible }))}
        >
          {layer?.visible === false ? <EyeOff size={14} /> : <Eye size={14} />}
        </button>
      </div>
      {chosen && (
        <Controls
          layer={layer}
          locked={t.locked}
          preview={preview}
          patch={patch}
          remove={() => run(() => api('archiveLayer', { params }))}
        />
      )}
    </div>
  );
}
function Panel({ scene, t, layers, size, at, preview, closing }: { closing: boolean } & Props) {
  const ref = useLayerPosition(at, size),
    [selected, choose] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  const id = scene.work.id;
  const rows: (ImageLayer | undefined)[] = [undefined, ...layers].reverse();
  function drop(from: string, target: ImageLayer) {
    if (from === target.id) return;
    const stack = layers.filter((l) => l.id !== from);
    const a = layers.findIndex((l) => l.id === from);
    if (a < 0) return;
    const b = layers.indexOf(target);
    run(() =>
      api('patchLayer', { params: { id, layer_id: from }, body: { z: between(stack[b - 1]?.z, stack[b]?.z) } }),
    );
  }
  return (
    <div
      className={'glass panel image-layers' + (closing ? ' closing' : '')}
      aria-label="圖片圖層"
      ref={ref}
      inert={closing}
    >
      <header>
        <Layers size={14} />
        圖層<small>{layers.length + 1} 層</small>
      </header>
      <div className="layer-list">
        {rows.map((layer) => (
          <LayerRow key={layer?.id ?? 'base'} {...{ scene, t, layer, selected, choose, preview, drop }} />
        ))}
      </div>
      <button
        className="layer-compose"
        disabled={busy || t.locked || closing}
        onClick={() =>
          run(async () => {
            setBusy(true);
            try {
              await api('composeLayers', { params: { id, item_id: t.id } });
            } finally {
              setBusy(false);
            }
          })
        }
      >
        合成新版本
      </button>
    </div>
  );
}
export function LayerPanel({
  scene,
  t,
  layers,
  size,
  preview,
}: {
  scene: Scene;
  t?: Tile;
  layers?: ImageLayer[];
  size: Size;
  preview: Props['preview'];
}) {
  const at = useSpace((s) => s.selectAt),
    view = useSpace((s) => s.view);
  const props =
    t?.current_version && isRaster(t) && layers?.length
      ? { scene, t, layers, size, at: at ?? { x: t.x * view.scale + view.x, y: t.y * view.scale + view.y }, preview }
      : null;
  const last = useRef<Props | null>(null),
    [, refresh] = useState(0);
  useLayoutEffect(() => {
    if (props) last.current = props;
  });
  const visible = !!props;
  useEffect(() => {
    if (!visible && last.current) {
      const timer = setTimeout(
        () => {
          last.current = null;
          refresh((n) => n + 1);
        },
        matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : parseFloat(token('panel-time')),
      );
      return () => clearTimeout(timer);
    }
  }, [visible]);
  const row = props ?? last.current;
  return row ? <Panel key={row.t.current_version_id} {...row} closing={!props} /> : null;
}
