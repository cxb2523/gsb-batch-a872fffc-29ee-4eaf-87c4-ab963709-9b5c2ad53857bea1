import { type ButtonHTMLAttributes, type HTMLAttributes } from 'react';
import type { LucideIcon } from 'lucide-react';
import { useSpace } from '../api/workspace';
import { bindingHint } from '../input/match';
import { useInputs } from '../input/store';
export function Panel({ className = '', ...p }: HTMLAttributes<HTMLDivElement>) {
  return <div {...p} className={'glass panel ' + className} />;
}
export function Pill({ className = '', ...p }: HTMLAttributes<HTMLDivElement>) {
  return <div {...p} className={'glass pill ' + className} />;
}
export function IconButton({
  icon: Icon,
  label,
  size = 15,
  ...p
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string; size?: number }) {
  const btn = (
    <button
      {...p}
      type="button"
      aria-label={label}
      title={p.disabled ? undefined : (p.title ?? label)}
      className={'icon ' + (p.className ?? '')}
    >
      <Icon size={size} />
    </button>
  );
  return p.disabled ? (
    <span className="disabled-tool" title={p.title ?? '下一階段'}>
      {btn}
    </span>
  ) : (
    btn
  );
}
export function Toast() {
  const n = useSpace((s) => s.notice);
  const hint = useInputs((s) => n?.hint && bindingHint(n.hint.id, s.bindings));
  return n ? (
    <div className="toast-wrap">
      <Pill className={n.command ? 'toast command-toast' : 'toast'} role="status">
        {n.command ? <code>{n.text}</code> : n.text}
        {hint && `　${hint} ${n.hint?.text}`}
        {n.action && (
          <button className="link" onClick={n.action}>
            {n.label}
          </button>
        )}
      </Pill>
    </div>
  ) : null;
}
export const token = (name: string) =>
  getComputedStyle(document.documentElement)
    .getPropertyValue('--' + name)
    .trim();
