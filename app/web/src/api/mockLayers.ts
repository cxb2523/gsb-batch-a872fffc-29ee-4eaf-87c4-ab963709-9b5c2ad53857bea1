import {
  rest,
  visibleLayers,
  compositeParts,
  type Agent,
  type ImageLayer,
  type Item,
  type Version,
  type CanvasEvent,
  type Endpoint,
} from '@sakkan/shared';
import { byZ, titleOf } from '../canvas/geometry';
import { illustration, uid } from './fixtures';
import type { MockHistory } from './mockHistory';
export class MockLayers {
  private readonly rows = new Map<string, ImageLayer>();
  constructor(
    private media: Map<string, string>,
    private items: Map<string, Item>,
    private versions: Map<string, Version[]>,
    private history: MockHistory,
    private emit: (id: string, e: CanvasEvent) => void,
  ) {}
  seed(t: Item, agents: Agent[]) {
    for (const [i, name] of ['山谷冷色', '山脊暖光'].entries()) {
      const l: ImageLayer = {
        id: uid(),
        item_id: t.id,
        base_version_id: t.current_version_id!,
        created_at: t.created_at,
        archived_at: null,
        created_by: `agent:${agents[i % agents.length].id}`,
        name,
        z: String(i),
        blob_sha: String(10 + i).padStart(64, '0'),
        visible: i === 0,
        opacity: i === 0 ? 0.5 : 1,
      };
      this.rows.set(l.id, l);
      this.media.set(l.blob_sha, illustration(i + 1));
    }
  }
  snapshot(id: string) {
    return [...this.rows.values()]
      .filter((l) => {
        const t = this.items.get(l.item_id);
        return t?.work_id === id && !t.archived_at && !l.archived_at;
      })
      .sort(byZ);
  }
  async dispatch(key: Endpoint, input: unknown, id: string) {
    if (key === 'composeLayers') {
      const t = this.items.get(rest.composeLayers.request.parse(input).params.item_id)!;
      const before = structuredClone(t);
      const versions = this.versions.get(t.id)!;
      const base = versions.find((v) => v.id === t.current_version_id)!;
      const layers = visibleLayers(this.snapshot(id).filter((l) => l.base_version_id === base.id));
      const canvas = document.createElement('canvas');
      canvas.width = base.width!;
      canvas.height = base.height!;
      const ctx = canvas.getContext('2d')!;
      for (const l of [{ blob_sha: base.blob_sha, opacity: 1 }, ...layers]) {
        const img = new Image();
        img.src = this.media.get(l.blob_sha)!;
        await img.decode();
        ctx.globalAlpha = l.opacity;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      }
      const v = {
        ...base,
        id: uid(),
        blob_sha: uid().padStart(64, '0').toLowerCase(),
        num: versions.length + 1,
        parent_version_id: base.id,
        mime: 'image/png',
        created_by: 'user' as const,
        created_at: new Date().toISOString(),
        gen_meta_json: { composite: compositeParts(layers) },
      };
      this.media.set(v.blob_sha, canvas.toDataURL());
      versions.push(v);
      t.current_version_id = v.id;
      t.rev++;
      this.history.record(id, 'user', `合成了「${titleOf(t)}」 v${v.num}`, [before], [t]);
      this.emit(id, { type: 'version.created', seq: 0, payload: v });
      return v;
    }
    if (key !== 'archiveLayer' && key !== 'patchLayer') return;
    const req = rest[key].request.parse(input);
    const l = this.rows.get(req.params.layer_id)!;
    const changes =
      key === 'patchLayer' ? rest.patchLayer.request.parse(input).body : { archived_at: new Date().toISOString() };
    const recorded = Object.fromEntries(Object.entries(changes).filter(([k]) => !['visible', 'opacity'].includes(k)));
    const old = Object.fromEntries(Object.keys(recorded).map((k) => [k, l[k as keyof ImageLayer]]));
    Object.assign(l, changes);
    if (Object.keys(recorded).length)
      this.history.record(id, 'user', `${key === 'archiveLayer' ? '刪除' : '修改'}了圖層「${l.name}」`, [], [], {
        item: l.item_id,
        apply: (redo) => Object.assign(l, redo ? recorded : old),
      });
    this.emit(id, { type: l.archived_at ? 'layer.archived' : 'layer.updated', seq: 0, payload: l });
    return l;
  }
}
