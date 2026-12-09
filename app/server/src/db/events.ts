import { eventSchema, type CanvasEvent } from '@sakkan/shared';
import type { WorkHandle } from '../works/catalog.js';
import { transaction } from './schema.js';
import { now } from './records.js';

type WithoutSeq<T> = T extends unknown ? Omit<T, 'seq'> : never;
export type Notify = (event: WithoutSeq<CanvasEvent>) => void;
export function mutation<T>(h: WorkHandle, run: (notify: Notify) => T, afterCommit?: () => void) {
  const events: CanvasEvent[] = [],
    db = h.db;
  const result = transaction(db, () =>
    run((input) => {
      const record = db
        .prepare('INSERT INTO events(type,payload_json,created_at) VALUES (?,?,?)')
        .run(input.type, JSON.stringify(input.payload), now());
      events.push(eventSchema.parse({ ...input, seq: Number(record.lastInsertRowid) }));
    }),
  );
  afterCommit?.();
  for (const event of events) h.emit(event);
  return result;
}
export const latest = (h: WorkHandle) => Number(h.db.prepare('SELECT MAX(seq) n FROM events').get()?.n ?? 0);
export function replay(h: WorkHandle, after: number) {
  const seq = latest(h);
  if (seq - after > 1000 || after > seq) return [eventSchema.parse({ type: 'snapshot.reset', seq, payload: {} })];
  return h.db
    .prepare("SELECT * FROM events WHERE seq>? AND type<>'agent.status' ORDER BY seq")
    .all(after)
    .map((row) => {
      const payload = JSON.parse(String(row.payload_json));
      // Older thread events lack a preview; reconnecting clients need a fresh snapshot.
      if (row.type === 'thread.updated' && !('last_message' in payload))
        return eventSchema.parse({ seq: row.seq, type: 'snapshot.reset', payload: {} });
      // A copied folder has a fresh work id but retains the original event log.
      if ('work_id' in payload) payload.work_id = h.id;
      if (row.type === 'work.updated') {
        payload.id = h.id;
        payload.folder = h.folder;
      }
      return eventSchema.parse({ seq: row.seq, type: row.type, payload });
    });
}
