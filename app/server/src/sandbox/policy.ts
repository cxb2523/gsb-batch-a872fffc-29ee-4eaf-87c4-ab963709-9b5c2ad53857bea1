export function contentPolicy(ancestors: string[], domains: string[] = []) {
  const allowed = domains.length ? ` ${domains.join(' ')}` : '';
  return [
    "default-src 'self' data: blob:",
    `script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:${allowed}`,
    `style-src 'self' 'unsafe-inline' data:${allowed}`,
    `img-src 'self' data: blob:${allowed}`,
    `media-src 'self' data: blob:${allowed}`,
    `font-src 'self' data:${allowed}`,
    `connect-src 'self' data: blob:${allowed}`,
    "worker-src 'self' blob:",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
    `frame-ancestors ${ancestors.join(' ')}`,
  ].join('; ');
}

export function markdownContentPolicy(ancestors: string[], imageDomains: string[] = []) {
  const allowed = imageDomains.length ? ` ${imageDomains.join(' ')}` : '';
  return [
    "default-src 'self' data: blob:",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${allowed}`,
    "media-src 'none'",
    "font-src 'self' data:",
    "connect-src 'none'",
    "worker-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
    `frame-ancestors ${ancestors.join(' ')}`,
  ].join('; ');
}
