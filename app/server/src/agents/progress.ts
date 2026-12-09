import { type ProgressStep, type ThreadProgress } from '@sakkan/shared';
import { redactPermissionText } from '../db/permissions-ask.js';
import { now } from '../db/records.js';
import { setProgress } from '../db/runtime.js';
import type { WorkHandle } from '../works/catalog.js';
import type { ProgressUpdate } from './adapter.js';

const thinking = '思考中…';
const replying = '正在回覆…';
export class ProgressTracker {
  private state: ThreadProgress;
  private timer?: NodeJS.Timeout;
  // Keep display order stable even if an older running step gets a more recent update.
  private running = new Map<string, string>();

  constructor(
    private h: WorkHandle,
    ids: Pick<ThreadProgress, 'thread_id' | 'session_id' | 'agent_id'>,
  ) {
    this.state = { ...ids, active: true, summary: thinking, thinking: '', steps: [], text: '', started_at: now() };
    this.send();
  }

  apply(update: ProgressUpdate) {
    const s = this.state;
    if (!s.active) return;
    if (update.type === 'step') {
      if (!update.id || !update.title) return;
      const step: ProgressStep = {
        id: update.id,
        title: redactPermissionText(update.title).slice(0, 120),
        ...(update.detail !== undefined && { detail: redactPermissionText(update.detail).slice(0, 300) }),
        status: update.status,
      };
      const index = s.steps.findIndex((previous) => previous.id === step.id);
      if (index === -1) s.steps.push(step);
      else s.steps[index] = step;
      this.running.delete(step.id);
      if (step.status === 'running') this.running.set(step.id, step.title);
      s.summary = [...this.running.values()].at(-1) ?? (s.text ? replying : thinking);
      this.send();
      return;
    }
    if (!update.delta) return;
    if (update.type === 'text') {
      s.text = (s.text + update.delta).slice(-8000);
      s.summary = replying;
    } else {
      s.thinking = (s.thinking + update.delta).slice(-2000);
      if (!this.running.size && !s.text) s.summary = thinking;
    }
    this.timer ??= setTimeout(() => this.send(), 80).unref();
  }

  finish(ok: boolean) {
    const s = this.state;
    if (!s.active) return;
    for (const step of s.steps) if (step.status === 'running') step.status = ok ? 'done' : 'error';
    this.running.clear();
    s.active = false;
    s.summary = ok ? (s.steps.length ? `已完成 ${s.steps.length} 個步驟` : '已完成') : '處理中斷';
    this.send();
  }

  private send() {
    clearTimeout(this.timer);
    this.timer = undefined;
    setProgress(this.h, this.state);
  }
}
