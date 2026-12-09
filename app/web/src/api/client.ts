import {
  eventNames,
  workSummaryEventSchema,
  eventSchema,
  rest,
  type CanvasEvent,
  type Endpoint,
  type InputOverrides,
  type RequestOf,
  type ResponseOf,
} from '@sakkan/shared';

import { ApiError, DisconnectedError } from './apiError';
import { checkConnection, disconnected } from './connection';
import { actions, actionIds } from '../input/actions';
import { sameBinding } from '../input/match';
import { loadInputs, useInputs } from '../input/store';
import { loadSnapSettings } from './snapState';
const mock = import.meta.env.VITE_CANVAS_MOCK === '1' ? await import('./mock') : null;
type Upload = Exclude<RequestOf<'upload'>['body'], { kind: 'url' }>;
type UploadFields = Pick<Upload, 'source_version_id' | 'at_sec' | 'x' | 'y' | 'w'>;
function uploadForm(file: Blob, name: string, kind: Upload['kind'], fields: UploadFields) {
  const form = new FormData();
  form.set('kind', kind);
  if (fields.source_version_id !== undefined) form.set('source_version_id', fields.source_version_id);
  if (fields.at_sec !== undefined) form.set('at_sec', String(fields.at_sec));
  if (fields.x !== undefined) form.set('x', String(fields.x));
  if (fields.y !== undefined) form.set('y', String(fields.y));
  if (fields.w !== undefined) form.set('w', String(fields.w));
  form.set('bytes', file, name);
  return form;
}
export async function uploadFile(id: string, file: File, clipboard: boolean, fields: UploadFields = {}) {
  const kind = clipboard ? 'clipboard' : 'file';
  if (mock) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const body = { ...fields, bytes, mime: file.type };
    return api('upload', {
      params: { id },
      body: clipboard ? { ...body, kind: 'clipboard' } : { ...body, kind: 'file', name: file.name },
    });
  }
  return send('upload', route('upload', { id }), {
    method: 'POST',
    body: uploadForm(file, file.name, kind, fields),
  });
}
export function route(key: Endpoint, params: Record<string, string | number> = {}) {
  return rest[key].path.replace(/:(\w+)/g, (_, name: string) => encodeURIComponent(params[name]));
}
export function asset(
  key: 'getThumb' | 'getBlob' | 'getCover' | 'avatarFile' | 'psdAsset',
  params: Record<string, string | number>,
) {
  return mock ? mock.asset(key, params) : route(key, params);
}
type SettingsPatch = RequestOf<'patchSettings'>['body'];
let settingsRevision = 0;
let settingsLoaded = false;
let reading: Promise<ResponseOf<'getSettings'>> | undefined;
let writes: Promise<void> = Promise.resolve();
function applySettings(settings: ResponseOf<'patchSettings'>) {
  loadInputs(settings.inputs);
  loadSnapSettings(settings.snap);
  settingsLoaded = true;
}
function readSettings(keepalive = false) {
  if (reading) return reading;
  const revision = settingsRevision;
  const request = call('getSettings', {}, keepalive)
    .then((result) => {
      if (revision === settingsRevision) applySettings(result);
      return result;
    })
    .finally(() => {
      if (reading === request) reading = undefined;
    });
  reading = request;
  return request;
}
// A derived patch (e.g. toggling a switch) reads the applied value at the head of the write queue.
export function queueSettingsPatch(patch: SettingsPatch | (() => SettingsPatch), keepalive = false) {
  const saved = writes.then(async () => {
    if (typeof patch === 'function' && !settingsLoaded) {
      try {
        await readSettings();
      } catch (error) {
        if (error instanceof DisconnectedError) throw error;
        throw Error('無法讀取設定，請重試');
      }
    }
    const body = typeof patch === 'function' ? patch() : patch;
    const result = await call('patchSettings', { body }, keepalive);
    settingsRevision++;
    reading = undefined;
    applySettings(result);
    return result;
  });
  writes = saved.then(
    () => {},
    () => {},
  );
  return saved;
}
export async function saveInputOverrides(next: InputOverrides) {
  // The panel built `next` from this snapshot. Capture the delta now, not after another PATCH.
  const base = useInputs.getState().inputs;
  const changes: NonNullable<SettingsPatch['inputs']> = {};
  for (const id of actionIds) {
    if (actions[id].fixed) continue;
    const before = base?.[id],
      after = next[id];
    // Compare the stored button, without macOS's runtime Control-click normalization.
    if (
      before === after ||
      (before && after && before.length === after.length && before.every((b, i) => sameBinding(b, after[i], 'other')))
    )
      continue;
    changes[id] = after ?? null;
  }
  if (Object.keys(changes).length) await queueSettingsPatch({ inputs: changes });
}
export async function api<K extends Endpoint>(key: K, input: RequestOf<K>, keepalive = false): Promise<ResponseOf<K>> {
  if (key === 'patchSettings')
    return queueSettingsPatch((input as RequestOf<'patchSettings'>).body, keepalive) as Promise<ResponseOf<K>>;
  if (key === 'getSettings') {
    rest.getSettings.request.parse(input);
    return readSettings(keepalive) as Promise<ResponseOf<K>>;
  }
  return call(key, input, keepalive);
}
async function call<K extends Endpoint>(key: K, input: RequestOf<K>, keepalive: boolean): Promise<ResponseOf<K>> {
  const endpoint = rest[key];
  const request = endpoint.request.parse(input);
  if (mock) return endpoint.response.parse(await mock.dispatch(key, request)) as ResponseOf<K>;
  const params = 'params' in request ? request.params : {};
  const query = new URLSearchParams();
  if ('query' in request && request.query) {
    for (const [key, value] of Object.entries(request.query)) {
      if (value !== undefined) query.set(key, String(value));
    }
  }
  let body: BodyInit | undefined;
  const headers: Record<string, string> = {};
  if ('body' in request) {
    const b = request.body;
    if (b instanceof Uint8Array) {
      const type = key === 'putCover' ? 'image/png' : 'application/octet-stream';
      body = new Blob([new Uint8Array(b)], { type });
      headers['Content-Type'] = type;
    } else if (key === 'upload' && 'kind' in b && b.kind !== 'url') {
      const { body: b } = rest.upload.request.parse(request);
      if (b.kind === 'url') throw Error('無效的檔案');
      body = uploadForm(
        new Blob([new Uint8Array(b.bytes)], { type: b.mime }),
        'name' in b ? b.name : 'clipboard.png',
        b.kind,
        b,
      );
    } else {
      body = JSON.stringify(b);
      headers['Content-Type'] = 'application/json';
    }
  }
  return send(key, route(key, params) + (query.size ? `?${query}` : ''), {
    method: endpoint.method,
    headers,
    body,
    keepalive,
  });
}
export async function send<K extends Endpoint>(key: K, url: string, init: RequestInit) {
  try {
    return await parseResponse(key, await fetch(url, init));
  } catch (error) {
    // fetch (including reading the response body) rejects with TypeError for transport failures.
    if (error instanceof TypeError && (await checkConnection())) throw new DisconnectedError();
    throw error;
  }
}
const binaryEndpoints: ReadonlySet<Endpoint> = new Set<Endpoint>([
  'downloadItem',
  'getCover',
  'getBlob',
  'getThumb',
  'avatarFile',
  'exportPsdPng',
  'exportCanvasStack',
  'psdAsset',
]);
async function parseResponse<K extends Endpoint>(key: K, response: Response): Promise<ResponseOf<K>> {
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    if (response.status === 409 && (key === 'patchItem' || key === 'moveItems' || key === 'archiveItems')) {
      const contract = key === 'patchItem' ? rest.patchItem : rest.moveItems;
      const conflict = contract.errors[409].safeParse(detail);
      if (conflict.success) {
        if ('reason' in conflict.data) throw new ApiError(conflict.data.reason, 409);
        throw new ApiError(
          '資料已變更，請重新操作',
          409,
          undefined,
          Array.isArray(conflict.data.latest) ? conflict.data.latest : undefined,
        );
      }
    }
    throw new ApiError(
      detail.reason ??
        (response.status === 409 ? '資料已變更，請重新操作' : (detail.message ?? `請求失敗（${response.status}）`)),
      response.status,
      detail.conflict_id,
    );
  }
  const value = binaryEndpoints.has(key) ? new Uint8Array(await response.arrayBuffer()) : await response.json();
  return rest[key].response.parse(value) as ResponseOf<K>;
}
// While offline, the shared health check owns retries for all streams. Otherwise preserve the SSE retry delay.
function liveStream(url: () => string, listen: (source: EventSource) => void, recovered?: () => void) {
  let source: EventSource | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  function stop() {
    clearTimeout(retry);
    source?.close();
    source = undefined;
  }
  function connect() {
    const current = (source = new EventSource(url()));
    listen(current);
    current.onerror = () => {
      if (source !== current) return;
      stop();
      retry = setTimeout(connect, 1000);
      void checkConnection();
    };
  }
  const unsubscribe = disconnected.subscribe((offline) => {
    stop();
    if (!offline) {
      connect();
      recovered?.();
    }
  });
  if (!disconnected.getState()) connect();
  return () => {
    unsubscribe();
    stop();
  };
}
export function workEvents(receive: (event: ResponseOf<'globalEvents'>) => void, refresh: () => void) {
  if (mock) return mock.listenWorks(receive);
  return liveStream(
    () => route('globalEvents'),
    (source) => {
      source.addEventListener('work.summary', (message: MessageEvent<string>) => {
        try {
          receive(workSummaryEventSchema.parse(JSON.parse(message.data)));
        } catch {
          refresh();
        }
      });
      // The stream has no replay, including changes made before the first connection opened.
      source.onopen = refresh;
    },
  );
}
export function events(id: string, initial: number, receive: (event: CanvasEvent) => void) {
  if (mock) return mock.listen(id, receive);
  let seq = initial;
  const reset = () => receive({ type: 'snapshot.reset', payload: {}, seq });
  return liveStream(
    () => `${route('events', { id })}?after=${seq}`,
    (source) => {
      const handle = (message: MessageEvent<string>) => {
        try {
          const event = eventSchema.parse(JSON.parse(message.data));
          if (event.type === 'agent.status' || event.type === 'thread.progress') return receive(event);
          if (event.seq <= seq && event.type !== 'snapshot.reset') return;
          seq = event.seq;
          receive(event);
        } catch {
          reset();
        }
      };
      eventNames.forEach((name) => source.addEventListener(name, handle));
    },
    reset,
  );
}
