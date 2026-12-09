import { resolve } from 'node:path';
import type {
  Agent,
  EventRow,
  FileRecord,
  HistoryEntry,
  ImageLayer,
  Item,
  Lineage,
  Message,
  PermissionRequest,
  Selection,
  Session,
  StrokeData,
  Thread,
  ThreadSummary,
  Version,
  Work,
  WorkSummary,
} from '../index.js';

export const id = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
export const sha = 'ad'.repeat(32);
export const now = '2026-05-20T04:15:00.000Z';
const times = { created_at: now, updated_at: now };
export const work: Work = {
  id,
  title: '草稿',
  folder: '2026-05-20_1215_9g5fav',
  ...times,
  opened_at: null,
  viewport_json: null,
  background_json: { kind: 'garden', grid: 0.5, pattern: 'dots' },
  archived_at: null,
  rev: 1,
};
export const workSummary: WorkSummary = { ...work, unread_count: 0, busy: false, asking: false, has_cover: true };
export const permission: PermissionRequest = {
  id,
  session_id: id,
  kind: 'tool',
  title: '允許執行？',
  detail: 'npm test',
  options_json: [{ id: 'allow', label: '允許', role: 'allow' }],
  default_option: null,
  status: 'pending',
  choice: null,
  created_at: now,
  answered_at: null,
};
export const file: FileRecord = {
  sha,
  rel_path: 'images/image_v1.png',
  mime: 'image/png',
  width: 300,
  height: 200,
  bytes: 4096,
  created_at: now,
};
export const agent: Agent = {
  id,
  work_id: id,
  kind: 'pi',
  name: 'pi',
  model: null,
  permission: 'view',
  avatar_blob: null,
  created_at: now,
};
export const session: Session = {
  id,
  agent_id: id,
  native_session_id: null,
  model: null,
  effort: null,
  title: '草稿 session',
  writer_mode: 'idle',
  lease_id: null,
  ...times,
};
export const item: Item = {
  id,
  work_id: id,
  parent_id: null,
  kind: 'image',
  x: -10,
  y: 30,
  w: 300,
  h: 200,
  rotation: 0,
  z: 'a0',
  hidden: false,
  locked: false,
  owner: `agent:${id}`,
  new_by: null,
  new_at: null,
  current_version_id: id,
  data_json: {},
  rev: 0,
  ...times,
  archived_at: null,
};
export const stroke: StrokeData = { tool: 'pen', color: '#fff', width: 2, points: [0, 1, 0.5, 0.4] };
export const version: Version = {
  id,
  item_id: id,
  num: 1,
  parent_version_id: null,
  blob_sha: sha,
  mime: 'image/png',
  width: 900,
  height: 600,
  poster_sha: null,
  media_json: null,
  source_tool: null,
  gen_meta_json: null,
  created_by: `subagent:${id}:painter`,
  created_at: now,
};
export const lineage: Lineage = {
  child_version_id: id,
  source_version_id: '01ARZ3NDEKTSV4RRFFQ69G5FAW',
  relation: 'style_ref',
};
export const layer: ImageLayer = {
  id,
  item_id: id,
  base_version_id: id,
  name: '標註',
  z: 'a1',
  blob_sha: sha,
  opacity: 0.5,
  visible: true,
  archived_at: null,
  created_by: 'user',
  created_at: now,
};
export const thread: Thread = {
  id,
  work_id: id,
  session_id: id,
  anchor_x: 100,
  anchor_y: -100,
  anchor_item_id: null,
  anchor_u: null,
  anchor_v: null,
  unread: false,
  hidden: false,
  ...times,
};
export const threadSummary: ThreadSummary = {
  ...thread,
  last_user_message_at: now,
  last_message: { role: 'user', text: '請調整明度', created_at: now },
  agent_id: agent.id,
  state: 'waiting',
  working_since: null,
};
export const message: Message = {
  id,
  thread_id: id,
  role: 'user',
  author: null,
  text: '請調整明度',
  status: 'queued',
  claimed_at: null,
  created_at: now,
};
export const selection: Selection = {
  id,
  message_id: id,
  item_title: '原圖',
  version_num: 1,
  kind: 'area',
  item_id: id,
  version_id: id,
  world_rect_json: { x: -3, y: 1, w: 2, h: 4 },
  norm_rect_json: { x: 0.1, y: 0, w: 0.5, h: 1 },
  screenshot_blob: sha,
  image_refs_json: [resolve('images', 'original.png')],
};
export const history: HistoryEntry = {
  id,
  work_id: id,
  actor: 'user',
  summary: '移動了圖片',
  applied: true,
  item_ids_json: [id],
  forward_json: { x: 10 },
  inverse_json: { x: 0 },
  created_at: now,
};
export const row: EventRow = { seq: 1, work_id: id, type: 'snapshot.reset', payload_json: {}, created_at: now };
