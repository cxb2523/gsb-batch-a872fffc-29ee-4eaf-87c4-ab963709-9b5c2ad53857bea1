import { ShieldCheck, ShieldX } from 'lucide-react';
import type { PermissionRequest } from '@sakkan/shared';

export function permissionResult(request: PermissionRequest) {
  const detail = request.detail || request.title;
  const titleAction = request.title.match(/想要(.+)$/)?.[1]?.trim();
  const subject = titleAction && !detail.startsWith(titleAction) ? `${titleAction} ${detail}`.trim() : detail;
  if (request.status === 'cancelled') return `已取消：${subject}`;
  if (request.status === 'expired') return `逾時：${subject}`;
  const option = request.options_json.find((item) => item.id === request.choice);
  if (request.kind === 'input' && request.status === 'answered') {
    if (option?.role === 'deny') return `你取消了：${subject}`;
    if (option?.role === 'allow')
      return `你輸入了${request.input_json?.type === 'password' ? '密碼' : '內容'}：${subject}`;
  }
  if (option?.role === 'allow') return `你允許了：${subject}`;
  if (option?.role === 'always') return `你選了以後都允許：${subject}`;
  if (option?.role === 'deny') return `你拒絕了：${subject}`;
  return `你選了：${option?.label ?? '選項'} · ${subject}`;
}

export function PermissionResult({ request }: { request: PermissionRequest }) {
  const denied =
    request.status !== 'answered' ||
    request.options_json.find((option) => option.id === request.choice)?.role === 'deny';
  const Icon = denied ? ShieldX : ShieldCheck;
  return (
    <div className="permission-result" title={permissionResult(request)}>
      <Icon size={12} aria-hidden="true" />
      <span>{permissionResult(request)}</span>
    </div>
  );
}
