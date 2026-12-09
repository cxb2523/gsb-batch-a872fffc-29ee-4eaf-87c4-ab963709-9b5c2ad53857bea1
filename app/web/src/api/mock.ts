// Mock 只用來展示畫面；交易、去重、權限／鎖定、交接和截圖失敗等行為以正式伺服器測試驗收。
import {
  BUILTIN_AGENT_KINDS,
  DEFAULT_DISPLAY_SETTINGS,
  DEFAULT_USER_NAME,
  mergeSettings,
  titleOf,
  intersection,
  imageBackground,
  isMarkdown,
  isMarkdownFile,
  rest,
  workSchema,
  eventSchema,
  type CanvasEvent,
  type Endpoint,
  type Item,
  type Version,
} from '@sakkan/shared';
import type { ResponseOf } from '@sakkan/shared';
import { MockLayers } from './mockLayers';
import { MockHistory } from './mockHistory';
import { mockGroupMutation, patchMockGroupFields, refreshMockFrames } from './mockGroups';
import { itemTree } from '../canvas/groupGeometry';
import { seedAgentScene } from './mockAgentScene';
import { owner } from '../comments/model';
import { illustration, item, studyNames, uid, version, work } from './fixtures';

import { agents, commentDispatch, commentSnapshot, seedComments } from './mockComments';
const works = [work('山海之間 · 色彩研究'), work('林地光影'), work('霧港的午後'), work('夜行速寫'), work('海岸構圖')];
const items = new Map<string, Item>(),
  versions = new Map<string, Version[]>(),
  media = new Map<string, string>(),
  covers = new Map<string, string>();

const seq = new Map<string, number>(),
  subscribers = new Map<string, Set<(e: CanvasEvent) => void>>(),
  workSubscribers = new Set<(event: { type: 'work.summary'; payload: (typeof works)[number] }) => void>();
let settings: ResponseOf<'getSettings'> = {
  new_mark: 'click',
  ...DEFAULT_DISPLAY_SETTINGS,
  user_name: DEFAULT_USER_NAME,
  avatars: {},
};
const avatarImages = new Map<string, string>();
const working = new Map<string, Set<string>>();
const history = new MockHistory(items, emit, (actor) =>
  actor === 'user' ? settings.user_name : (agents.find((a) => a.id === actor.split(':')[1])?.name ?? 'agent'),
);
const layers = new MockLayers(media, items, versions, history, emit);
const stamp = () => new Date().toISOString();
const fixture = new URLSearchParams(location.search).get('fixture');
const penFixture = fixture === 'pen' || fixture === 'ink200';
const count =
  fixture === '500'
    ? 500
    : fixture === 'six' || fixture === 'threads' || fixture === 'asking' || fixture === 'models'
      ? 6
      : penFixture || fixture === 'agent'
        ? 1
        : fixture === 'groups' || fixture === 'groups-agent'
          ? 3
          : 0;
works.forEach((w, i) => {
  w.updated_at = new Date(Date.now() - i * 3610000).toISOString();
});
works[0].opened_at = stamp();
works[1].unread_count = 1;
works[2].busy = true;
covers.set(works[1].id, illustration(1));
works[1].has_cover = true;
for (let i = 0; i < count; i++) {
  const t = item(works[0].id, 'a' + i.toString(36).padStart(8, '0')),
    index = i % 6,
    sha = (index + 1).toString().padStart(64, '0');
  Object.assign(t, {
    x: 155 + (i % (count === 6 ? 3 : 25)) * 291,
    y: 122 + Math.floor(i / (count === 6 ? 3 : 25)) * 257 + (fixture === 'groups' ? (i === 1 ? 52 : i * 5) : 0),
    w: 251,
    h: 177,
    data_json: { name: studyNames[index] },
  });
  if (penFixture) Object.assign(t, { x: 80, y: 100, w: 640, h: 450 });
  const v = version(t, sha);
  if (penFixture) v.height = 450;
  t.current_version_id = v.id;
  versions.set(t.id, [v]);
  if (i === 0 && count === 6) {
    const v2 = { ...v, id: uid(), num: 2, parent_version_id: v.id, blob_sha: '4'.padStart(64, '0') };
    versions.set(t.id, [v, v2]);
  }
  media.set(sha, illustration(index));
  items.set(t.id, t);
}
const first = items.values().next().value;
if (fixture === 'ink200' && first) {
  for (let i = 0; i < 200; i++) {
    const s = item(works[0].id, 'b' + String(i).padStart(3, '0'));
    const x = (i % 20) / 20 + 0.006,
      y = Math.floor(i / 20) / 10 + 0.015;
    Object.assign(s, {
      kind: 'stroke',
      parent_id: first.id,
      data_json: {
        tool: 'pen',
        color: '#ffd64a',
        width: 3,
        points: [x, y, x + 0.014, y + 0.02, x + 0.032, y + 0.015, x + 0.035, y + 0.05],
      },
    });
    items.set(s.id, s);
  }
}
seedComments(works[0].id, penFixture || fixture === 'agent' ? 'six' : fixture, first?.id, first?.current_version_id);
if (fixture === 'groups-agent') {
  const id = works[0].id;
  const agent = agents.find((a) => a.work_id === id)!;
  const [a, b, c] = records(id);
  const seedGroup = (item_ids: string[], title: string) => {
    const g = mockGroupMutation('createGroup', { params: { id }, body: { item_ids, title } }, id, items)!.value as Item;
    g.owner = `agent:${agent.id}`;
    return g.id;
  };
  const inner = seedGroup([a.id, b.id], '內層草稿');
  seedGroup([inner, c.id], '構圖研究');
}
if (fixture === 'asking') {
  seedComments(works[1].id, 'asking');
  summaryWork(works[0].id);
  summaryWork(works[1].id);
}
if (first && fixture === 'agent') {
  seedAgentScene(first, agents[0], items, history);
  layers.seed(
    first,
    agents.filter((a) => a.work_id === first.work_id),
  );
}
function records(id: string) {
  return [...items.values()].filter((t) => t.work_id === id);
}
function summaryWork(id: string) {
  const row = works.find((work) => work.id === id);
  if (!row) return;
  const details = row;
  const snapshot = commentSnapshot(id, (itemId) => workItem(id, itemId));
  const sessions = snapshot.sessions;
  const threads = snapshot.threads;
  details.asking = snapshot.permissions.some((permission) => permission.status === 'pending');
  details.busy = sessions.some((session) => session.writer_mode === 'managed');
  details.unread_count = threads.filter((thread) => thread.unread).length;
  workSubscribers.forEach((fn) => fn({ type: 'work.summary', payload: structuredClone(details) }));
}
function emit(id: string, e: CanvasEvent) {
  const n = (seq.get(id) ?? 0) + 1;
  seq.set(id, n);
  const event = eventSchema.parse({ ...e, seq: n });
  if (event.type === 'agent.status') {
    const busy = working.get(id) ?? new Set<string>();
    if (event.payload.state === 'working') busy.add(event.payload.agent_id);
    else busy.delete(event.payload.agent_id);
    working.set(id, busy);
    works.find((w) => w.id === id)!.busy = busy.size > 0;
  }
  subscribers.get(id)?.forEach((fn) => fn(event));
  if (
    event.type === 'permission.created' ||
    event.type === 'permission.updated' ||
    event.type === 'agent.status' ||
    event.type === 'thread.updated'
  )
    summaryWork(id);
}
export function listenWorks(fn: (event: { type: 'work.summary'; payload: (typeof works)[number] }) => void) {
  workSubscribers.add(fn);
  return () => workSubscribers.delete(fn);
}
export function listen(id: string, fn: (e: CanvasEvent) => void) {
  const s = subscribers.get(id) ?? new Set();
  subscribers.set(id, s);
  s.add(fn);
  return () => {
    s.delete(fn);
  };
}
export function asset(key: string, p: Record<string, string | number>) {
  if (key === 'psdAsset') return rest.psdAsset.path.replace(/:(\w+)/g, (_, k: string) => encodeURIComponent(p[k]));
  if (key === 'avatarFile') return avatarImages.get(String(p.file)) ?? '';
  return (key === 'getCover' ? covers.get(String(p.id)) : media.get(String(p.sha))) ?? '';
}
export async function dispatch(key: Endpoint, input: unknown): Promise<unknown> {
  if (key === 'installedAgents')
    return fixture === 'models'
      ? ['pi']
      : fixture === 'groups' || fixture === 'groups-agent'
        ? ['claude-code']
        : [...BUILTIN_AGENT_KINDS];
  if (key === 'getSettings') return settings;
  if (key === 'uploadAvatar' || key === 'deleteAvatar') {
    const req = rest[key].request.parse(input);
    const target = req.params.target;
    let file: string | undefined;
    if ('body' in req && req.body instanceof Uint8Array) {
      const blob = new Blob([new Uint8Array(req.body)]);
      const bitmap = await createImageBitmap(blob);
      bitmap.close();
      file = `${target}-${uid()}.png`;
      avatarImages.set(file, URL.createObjectURL(blob));
    }
    const avatars = { ...settings.avatars };
    const previous = avatars[target];
    if (previous) {
      URL.revokeObjectURL(avatarImages.get(previous)!);
      avatarImages.delete(previous);
    }
    if (file) avatars[target] = file;
    else delete avatars[target];
    return (settings = { ...settings, avatars });
  }
  if (key === 'patchSettings')
    return (settings = mergeSettings(settings, rest.patchSettings.request.parse(input).body));
  if (key === 'listWorks')
    return works.filter((w) => Boolean(w.archived_at) === Boolean(rest.listWorks.request.parse(input).query?.archived));
  if (key === 'createWork') {
    const { body } = rest.createWork.request.parse(input);
    const w = work(body.title ?? '未命名');
    const previous = works.find((row) => row.id === body.copy_settings_from);
    if (previous) w.background_json = structuredClone(previous.background_json);
    works.unshift(w);
    agents
      .filter((a) => a.work_id === body.copy_settings_from && a.kind !== 'external')
      .forEach((a) => agents.push({ ...a, id: uid(), work_id: w.id }));
    return workSchema.parse(strip(w));
  }
  const { id, item_id } = (input as { params: { id: string; item_id?: string } }).params;
  const w = works.find((row) => row.id === id)!;
  const t = item_id ? items.get(item_id) : undefined;
  const op = history.dispatch(key, input, id, () => seq.get(id) ?? 0);
  if (op !== undefined) return op;
  if (key === 'putPresence') {
    rest.putPresence.request.parse(input);
    return { ok: true };
  }
  if (key === 'markSeen') {
    for (const item_id of rest.markSeen.request.parse(input).body.item_ids) {
      const item = items.get(item_id);
      if (item?.work_id === id && item.new_by) {
        item.new_by = null;
        item.new_at = null;
        emit(id, { type: 'item.updated', seq: 0, payload: item });
      }
    }
    return { ok: true };
  }
  const layer = await layers.dispatch(key, input, id);
  if (layer !== undefined) return layer;
  const comment = await discussion(key, input, id);
  if (comment !== undefined) return comment;
  const workResult = await workDispatch(key, input, w);
  if (workResult !== undefined) return workResult;
  if (key === 'listVersions') return versions.get(item_id!) ?? [];
  return recordMutation(key, input, id, t);
}
function workItem(id: string, itemId: string) {
  const item = items.get(itemId);
  return item?.work_id === id ? item : undefined;
}
function discussion(key: Endpoint, input: unknown, id: string) {
  return commentDispatch(
    key,
    input,
    id,
    (e) => emit(id, e),
    async (url) => {
      const bytes = Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0));
      return (await storeImage(bytes, 'image/png')).sha;
    },
    (sel) => {
      const tiles = sel.images.flatMap((i) => {
        const t = items.get(i.item_id);
        return t ? [summary(t)] : [];
      });
      const t = sel.item_id ? workItem(id, sel.item_id) : owner(sel, tiles);
      const image = sel.images.find((i) => i.item_id === t?.id);
      const v = t && versions.get(t.id)?.find((v) => v.id === image?.version_id);
      return {
        item_id: t?.id ?? null,
        item_title: t ? titleOf(t) : null,
        version_id: v?.id ?? null,
        version_num: v?.num ?? null,
        norm_rect_json: t && sel.kind === 'area' ? (intersection(t, sel.world_rect_json)?.clipped ?? null) : null,
      };
    },
    (itemId) => workItem(id, itemId),
  );
}
async function workDispatch(key: Endpoint, input: unknown, w: (typeof works)[number]) {
  const id = w.id;
  switch (key) {
    case 'globalEvents':
      throw Error('Mock global events use the in-memory subscription');
    case 'getWork':
      w.opened_at = stamp();
      return {
        work: strip(w),
        ...commentSnapshot(id, (itemId) => workItem(id, itemId)),
        seq: seq.get(id) ?? 0,
        layers: layers.snapshot(id),
        items: records(id)
          .filter((t) => !t.archived_at)
          .map(summary),
      };
    case 'patchWork': {
      const { body } = rest.patchWork.request.parse(input);
      Object.assign(w, body);
      if (body.title || body.background_json) updatedWork(w);
      return strip(w);
    }
    case 'archiveWork':
    case 'restoreWork':
      w.archived_at = key === 'archiveWork' ? stamp() : null;
      return strip(w);
    case 'revealWork':
    case 'revealItem':
      return { ok: true };
    case 'putBackground': {
      const { body } = rest.putBackground.request.parse(input);
      const { sha } = await storeImage(body);
      w.background_json = imageBackground(sha, w.background_json);
      updatedWork(w);
      return strip(w);
    }
    case 'putCover': {
      const old = covers.get(id);
      if (old?.startsWith('blob:')) URL.revokeObjectURL(old);
      covers.set(
        id,
        URL.createObjectURL(new Blob([new Uint8Array(rest.putCover.request.parse(input).body)], { type: 'image/png' })),
      );
      w.has_cover = true;
      return { ok: true };
    }
  }
}
async function recordMutation(key: Endpoint, input: unknown, id: string, t: Item | undefined) {
  const before = structuredClone(records(id));
  const grouped = mockGroupMutation(key, input, id, items);
  const result = grouped ? grouped.value : await mutate(key, input, id, t);
  const after = records(id);
  refreshMockFrames(before, after);
  const target = t ?? after.at(-1);
  const action =
    key === 'archiveItem'
      ? '刪除了'
      : key === 'restoreItem'
        ? '還原了'
        : key === 'createItem' || key === 'upload'
          ? '放了'
          : '調整了';
  history.record(id, 'user', grouped?.text ?? `${action}「${target ? titleOf(target) : '物件'}」`, before, after);
  works.find((w) => w.id === id)!.updated_at = stamp();
  const old = new Map(before.map((t) => [t.id, t]));
  for (const row of after) {
    const prev = old.get(row.id);
    if (prev?.rev === row.rev) continue;
    const type = !prev
      ? 'item.created'
      : row.archived_at && !prev.archived_at
        ? 'item.archived'
        : !row.archived_at && prev.archived_at
          ? 'item.restored'
          : 'item.updated';
    emit(id, { type, seq: 0, payload: row });
  }
  if (key === 'createVersion') emit(id, { type: 'version.created', seq: 0, payload: result as Version });
  return result;
}
async function mutate(key: Endpoint, input: unknown, id: string, t: Item | undefined) {
  let result: unknown;
  switch (key) {
    case 'patchItem': {
      const { body } = rest.patchItem.request.parse(input);
      result = patchMockGroupFields(t!, body, records(id));
      break;
    }
    case 'archiveItem':
    case 'restoreItem': {
      const rows = records(id),
        previous = t!.archived_at;
      const next =
        key === 'archiveItem'
          ? new Date(
              Math.max(Date.now(), ...rows.map((r) => (r.archived_at ? Date.parse(r.archived_at) + 1 : 0))),
            ).toISOString()
          : null;
      const indexed = itemTree(rows.filter((r) => r.archived_at === previous));
      const tree = [t!, ...indexed.descendants(t!)];
      if (tree.some((r) => r.locked)) throw Error('物件已鎖定，請先解鎖');
      if (key === 'restoreItem') {
        for (const p of itemTree(rows).ancestors(t!)) {
          if (!p.archived_at || p.kind !== 'group') break;
          p.archived_at = null;
          p.rev++;
        }
      }
      for (const row of tree) {
        row.archived_at = next;
        row.rev++;
      }
      result = t;
      break;
    }
    case 'createItem': {
      const n = Object.assign(
        item(id, 'a' + items.size.toString(36).padStart(8, '0')),
        rest.createItem.request.parse(input).body,
      );
      items.set(n.id, n);
      result = n;
      break;
    }
    case 'createVersion': {
      const { copy_from_version_id, ...b } = rest.createVersion.request.parse(input).body;
      const vs = versions.get(t!.id) ?? [];
      const source =
        copy_from_version_id &&
        [...versions.values()]
          .flat()
          .find(
            (v) => v.id === copy_from_version_id && v.blob_sha === b.blob_sha && items.get(v.item_id)?.work_id === id,
          );
      if (copy_from_version_id && !source) throw Error('複製來源版本與原檔不符');
      const v = { ...version(t!, b.blob_sha), ...b, num: vs.length + 1, poster_sha: source ? source.poster_sha : null };
      versions.set(t!.id, [...vs, v]);
      t!.current_version_id = v.id;
      t!.rev++;
      result = v;
      break;
    }
    case 'upload': {
      const { body } = rest.upload.request.parse(input);
      if (body.kind === 'url') throw Error('測試資料只接受圖片檔');
      const markdown = isMarkdownFile(body.kind === 'file' ? body.name : '', body.mime);
      const { sha, width, height } = markdown
        ? { sha: await mediaDigest(body.bytes), width: 800, height: 1000 }
        : await storeImage(body.bytes, body.mime);
      const n = item(id, 'a' + items.size.toString(36).padStart(8, '0'));
      n.x = body.x ?? n.x;
      n.y = body.y ?? n.y;
      const v = version(n, sha, markdown ? 'text/html' : body.mime);
      if (markdown) {
        n.kind = 'html';
        v.media_json = { format: 'markdown', csp_domains: [], auto_height: true };
      }
      v.width = width;
      v.height = height;
      n.w = (body.kind === 'file' ? body.w : undefined) ?? (markdown ? width : Math.min(320, width));
      n.h = (n.w * height) / width;
      n.current_version_id = v.id;
      n.data_json.name = body.kind === 'file' ? body.name : markdown ? '貼上 Markdown' : '貼上圖片';
      items.set(n.id, n);
      versions.set(n.id, [v]);
      result = { item: n, version: v };
      break;
    }
    default:
      throw Error(`Mock endpoint unavailable: ${key}`);
  }
  return result;
}
async function storeImage(body: Uint8Array, type = '') {
  const bytes = new Uint8Array(body);
  const blob = new Blob([bytes], { type });
  const bitmap = await createImageBitmap(blob);
  const { width, height } = bitmap;
  bitmap.close();
  const sha = await mediaDigest(bytes);
  if (!media.has(sha)) media.set(sha, URL.createObjectURL(blob));
  return { sha, width, height };
}
async function mediaDigest(body: Uint8Array) {
  const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(body));
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('');
}
function updatedWork(w: (typeof works)[number]) {
  w.updated_at = stamp();
  w.rev++;
  const n = (seq.get(w.id) ?? 0) + 1;
  seq.set(w.id, n);
  subscribers.get(w.id)?.forEach((fn) => fn({ type: 'work.updated', seq: n, payload: strip(w) }));
}
function strip({ unread_count: _, busy: __, has_cover: ___, asking: ____, ...w }: (typeof works)[number]) {
  return w;
}
function summary({ created_at: _, updated_at: __, archived_at: ___, work_id: ____, ...t }: Item) {
  const v = versions.get(t.id)?.find((v) => v.id === t.current_version_id);
  return {
    ...t,
    current_version: v
      ? {
          blob_sha: v.blob_sha,
          num: v.num,
          mime: v.mime,
          width: v.width,
          height: v.height,
          poster_sha: v.poster_sha,
          media_json: v.media_json,
          ...(isMarkdown(v.media_json) && { downloadable: true }),
          created_by: v.created_by,
        }
      : null,
  };
}
