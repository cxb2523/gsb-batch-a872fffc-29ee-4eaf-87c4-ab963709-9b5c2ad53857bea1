import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useUiScale, layoutSize, layoutRect } from '../ui/scale';
import { answerPermission } from './permissionAnswer';
import type { Agent, PermissionInput, PermissionRequest } from '@sakkan/shared';
import type { Point } from '../canvas/geometry';
import { Avatar } from './AgentMenu';
import { panelPosition, type Rect, type Size } from './model';

type Props = {
  requests: PermissionRequest[];
  workId: string;
  agent: Agent['kind'];
  agentName: string;
  sessionTitle: string;
  bubble: Rect;
  threadOpen: boolean;
  size: Size;
};

export function keepPermissionOpen(
  event: Pick<KeyboardEvent, 'key' | 'preventDefault' | 'stopPropagation'> | Pick<PointerEvent, 'stopPropagation'>,
) {
  if ('key' in event && event.key === 'Escape') event.preventDefault();
  event.stopPropagation();
}

export function permissionPosition(
  bubble: Rect,
  size: Size,
  height: number,
  threadOpen: boolean,
): Point & { width: number } {
  const margin = 12;
  const width = Math.min(340, Math.max(0, size.width - margin * 2));
  const thread = panelPosition(bubble, size, 0);
  const leftCandidate = bubble.x - width - 10;
  const rightCandidate = bubble.x + bubble.w + 10;
  const preferred = threadOpen ? (thread.left > bubble.x ? leftCandidate : rightCandidate) : rightCandidate;
  const alternative = preferred === rightCandidate ? leftCandidate : rightCandidate;
  const fits = (left: number) => left >= margin && left + width <= size.width - margin;
  const left = fits(preferred) ? preferred : fits(alternative) ? alternative : preferred;
  return {
    x: Math.max(margin, Math.min(size.width - width - margin, left)),
    y: Math.max(margin, Math.min(size.height - height - margin, bubble.y + (bubble.h - height) / 2)),
    width,
  };
}

export function PermissionPrompt({ requests, ...props }: Props) {
  const request = requests[0];
  return request ? (
    <PermissionCard
      key={`${props.workId}:${request.id}`}
      request={request}
      remaining={requests.length - 1}
      {...props}
    />
  ) : null;
}

function inputError(input: PermissionInput, field: HTMLInputElement): string {
  const numeric = field.type === 'number';
  const value = field.value;
  if (numeric && field.validity.badInput) return '請輸入有效的數字';
  if (input.required && (numeric ? !value.trim() : !value)) return '請輸入內容';
  if (!numeric) {
    const length = Array.from(value).length;
    if (input.min_length !== undefined && length < input.min_length) return `請至少輸入 ${input.min_length} 個字`;
    if (input.max_length !== undefined && length > input.max_length) return `最多可輸入 ${input.max_length} 個字`;
  } else if (value.trim()) {
    const number = field.valueAsNumber;
    if (!Number.isFinite(number)) return '請輸入有效的數字';
    if (input.type === 'integer' && !Number.isInteger(number)) return '請輸入整數';
    if (input.minimum !== undefined && number < input.minimum) return `數值不可小於 ${input.minimum}`;
    if (input.maximum !== undefined && number > input.maximum) return `數值不可大於 ${input.maximum}`;
  }
  return '';
}

type Option = PermissionRequest['options_json'][number];

function useAnswer(request: PermissionRequest, workId: string) {
  const field = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState('');
  const input = request.kind === 'input' ? request.input_json : undefined;
  async function answer(option: Option) {
    if (sending !== null) return;
    let value: string | undefined;
    if (input && option.role === 'allow') {
      if (!field.current) return;
      const issue = inputError(input, field.current);
      if (issue) {
        setError(issue);
        field.current.focus();
        return;
      }
      value = field.current.value;
    }
    setSending(option.id);
    setError('');
    try {
      await answerPermission(workId, request.id, option.id, value);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '送出失敗，請再試一次');
      setSending(null);
    }
  }
  return { input, field, sending, error, answer, clearError: () => setError('') };
}

function PermissionField({
  input,
  field,
  title,
  disabled,
  submit,
  clearError,
}: {
  input: PermissionInput;
  field: RefObject<HTMLInputElement | null>;
  title: string;
  disabled: boolean;
  submit: () => void;
  clearError: () => void;
}) {
  const [revealed, setRevealed] = useState(false);
  const numeric = input.type === 'number' || input.type === 'integer';
  const password = input.type === 'password';
  const VisibilityIcon = revealed ? EyeOff : Eye;
  return (
    <div className="permission-input-wrap" onKeyUp={keepPermissionOpen}>
      <input
        ref={field}
        aria-label={title}
        type={numeric ? 'number' : password && !revealed ? 'password' : 'text'}
        defaultValue={input.default_value ?? ''}
        placeholder={input.placeholder}
        required={input.required}
        step={numeric ? (input.type === 'integer' ? '1' : 'any') : undefined}
        min={numeric ? input.minimum : undefined}
        max={numeric ? input.maximum : undefined}
        autoComplete={password ? 'off' : undefined}
        spellCheck={password ? false : undefined}
        disabled={disabled}
        onChange={clearError}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          event.preventDefault();
          submit();
        }}
      />
      {password && (
        <button
          type="button"
          aria-label={revealed ? '隱藏密碼' : '顯示密碼'}
          disabled={disabled}
          onClick={() => {
            setRevealed(!revealed);
            field.current?.focus();
          }}
        >
          <VisibilityIcon size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function PermissionCard({
  request,
  remaining,
  workId,
  agent,
  agentName,
  sessionTitle,
  bubble,
  threadOpen,
  size,
}: Omit<Props, 'requests'> & { request: PermissionRequest; remaining: number }) {
  const [height, setHeight] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const defaultButton = useRef<HTMLButtonElement>(null);
  const { input, field, sending, error, answer, clearError } = useAnswer(request, workId);
  const options = request.options_json;
  const focused =
    options.find((option) => option.id === request.default_option && option.role === 'deny') ?? options[0];

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => setHeight(el.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    (field.current ?? defaultButton.current)?.focus({ preventScroll: true });
  }, [input?.type, focused?.id]);
  const zoom = useUiScale(),
    viewport = layoutSize(size, zoom);
  const position = permissionPosition(layoutRect(bubble, zoom), viewport, height, threadOpen);
  const detailLines = request.detail.split('\n').length;
  const allow = options.find((option) => option.role === 'allow');
  return (
    <div
      ref={root}
      className="comment-stack permission-stack"
      style={{ zoom, left: position.x, top: position.y, width: position.width }}
      onPointerDown={keepPermissionOpen}
      onPointerUp={keepPermissionOpen}
      onKeyDown={keepPermissionOpen}
    >
      <section
        className="panel glass permission-card"
        style={{ maxHeight: Math.max(0, viewport.height - 24) }}
        aria-label="權限詢問"
        aria-modal="true"
        role="dialog"
      >
        <div className="permission-session">
          <Avatar kind={agent} />
          <span>
            {agentName} · {sessionTitle}
          </span>
        </div>
        <div className="permission-heading">
          <h2>{request.title}</h2>
          {remaining > 0 && <small>還有 {remaining} 個</small>}
        </div>
        {request.detail && (
          <div className="permission-detail" title={request.detail} data-lines={detailLines}>
            {request.detail}
          </div>
        )}
        {input && (
          <PermissionField
            {...{ input, field, clearError }}
            title={request.title}
            disabled={sending !== null}
            submit={() => allow && void answer(allow)}
          />
        )}
        <div className={'permission-options' + (options.length > 4 ? ' vertical' : '')}>
          {options.map((option) => (
            <button
              key={option.id}
              ref={focused?.id === option.id ? defaultButton : undefined}
              className={`permission-option ${option.role}`}
              data-default-option={focused?.id === option.id ? option.id : undefined}
              disabled={sending !== null}
              onClick={() => void answer(option)}
            >
              {sending === option.id ? <span className="spinner" aria-label="送出中" /> : option.label}
            </button>
          ))}
        </div>
        {error && (
          <div role="alert" className="permission-error">
            {error}
          </div>
        )}
      </section>
    </div>
  );
}
