import type { AskRequest } from '@sakkan/shared';
import { cancelPermission, createPermission, takePermissionInputValue } from '../db/permissions-ask.js';
import { debugError, debugLog } from '../debug-log.js';
import { permissionDisplayText } from './permission-display.js';
import type { WorkHandle } from '../works/catalog.js';

// One scope per managed turn: no pending callbacks can survive into the next turn.
export class PermissionWait {
  private readonly lifecycle = new AbortController();
  constructor(
    private h: WorkHandle,
    private session: string,
    private subject: string,
  ) {}

  ask(request: AskRequest): Promise<string | null> {
    const signal = request.signal ? AbortSignal.any([request.signal, this.lifecycle.signal]) : this.lifecycle.signal;
    if (signal.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
      const visible = {
        ...request,
        title: permissionDisplayText(request.title),
        detail: permissionDisplayText(request.detail),
        options: request.options.map((option) => ({ ...option, label: permissionDisplayText(option.label) })),
      };
      createPermission(this.h, this.session, visible, (id) => {
        debugLog('agent', `權限詢問跳出 ${this.subject} request=${id} 類型=${request.kind}`);
        this.watch(id, signal, request, resolve);
      });
    });
  }

  private watch(id: string, signal: AbortSignal, request: AskRequest, resolve: (choice: string | null) => void) {
    const finish = (
      result: string | null,
      status?: 'cancelled' | 'expired',
      loggedChoice?: string | null,
      label?: string,
    ) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      unsubscribe();
      try {
        if (status) cancelPermission(this.h, id, status);
      } catch (error) {
        debugError(error, `未能更新權限詢問 ${this.subject} request=${id}`);
        console.error('未能更新權限詢問，請檢查作品資料庫');
      } finally {
        debugLog(
          'agent',
          `權限詢問結果 ${this.subject} request=${id} 選擇=${loggedChoice ?? status ?? '未選擇'}${label ? `（${label}）` : ''}`,
        );
        resolve(result);
      }
    };
    const abort = () => finish(null, 'cancelled');
    const { timeout_ms: timeout } = request;
    const timer = timeout === undefined ? undefined : setTimeout(() => finish(null, 'expired'), timeout).unref();
    const unsubscribe = this.h.observe((event) => {
      if (event.type === 'permission.updated' && event.payload.id === id) {
        const { status, choice, options_json } = event.payload;
        const selected = options_json.find((option) => option.id === choice);
        if (request.kind === 'input') {
          const submitted = takePermissionInputValue(id);
          const accepted = status === 'answered' && selected?.role === 'allow' && submitted !== undefined;
          const note = accepted ? (request.input?.type === 'password' ? '已輸入密碼' : '已輸入') : selected?.label;
          finish(accepted ? submitted : null, undefined, choice, note);
          return;
        }
        finish(choice, undefined, choice, selected?.label);
      }
    });
    signal.addEventListener('abort', abort, { once: true });
  }

  close() {
    this.lifecycle.abort();
  }
}
