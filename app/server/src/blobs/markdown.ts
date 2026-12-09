import { lstatSync, realpathSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import MarkdownIt from 'markdown-it';
import sharp from 'sharp';
import { cspDomainsSchema, markdownSource, maxCspDomains, type Version } from '@sakkan/shared';
import { directPath, fail, inside } from '../works/paths.js';
import { stagePageBundle } from './pages.js';
import { markdownPage } from './markdown-page.js';

export const maxMarkdownBytes = 5 * 1024 ** 2;
export const markdownTooLarge = () => fail(400, 'Markdown 檔案不能超過 5MB');
export const invalidMarkdown = (): never => fail(400, 'Markdown 需要 UTF-8 文字');

const md = new MarkdownIt({ html: false, linkify: true });
md.renderer.rules.table_open = () => '<div class="table-scroll"><table>\n';
md.renderer.rules.table_close = () => '</table></div>\n';

function relativeImage(root: string, href: string) {
  if (/^(?:\/|[a-z][a-z\d+.-]*:)/i.test(href)) return;
  const segments: string[] = [];
  for (const raw of href.split(/[?#]/, 1)[0].split('/')) {
    let part: string;
    try {
      part = decodeURIComponent(raw);
    } catch {
      return;
    }
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!segments.length) return;
      segments.pop();
    } else {
      if (
        /[\\/:<>"|?*\x00-\x1f]|[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part)
      )
        return;
      segments.push(part);
    }
  }
  const name = segments.join('/');
  if (!name || /\.(?:html?|md|markdown)$/i.test(name)) return;
  let path = root;
  for (const [index, part] of segments.entries()) {
    path = directPath(path, part);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info || (index < segments.length - 1 ? !info.isDirectory() : !info.isFile())) return;
  }
  if (!inside(root, realpathSync(path))) return;
  return [name, path] as const;
}

async function isImage(name: string, path: string) {
  if (/\.(?:png|apng|jpe?g|jfif|gif|webp|avif|svg|bmp|ico|tiff?)$/i.test(name)) return true;
  // Recognize images without a standard extension without copying unrelated text files.
  return !!(
    await sharp(path)
      .metadata()
      .catch(() => null)
  )?.format;
}

export async function stageMarkdown(
  work: string,
  staged: { path: string; bytes: number },
  sourcePath?: string,
  approvedDomains: string[] = [],
) {
  if (staged.bytes > maxMarkdownBytes) markdownTooLarge();
  const source = readFileSync(staged.path);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(source);
  } catch {
    return invalidMarkdown();
  }
  if (text.includes('\0')) invalidMarkdown();
  const tokens = md.parse(text, {});
  const domains = new Set(approvedDomains.filter((d) => cspDomainsSchema.safeParse([d]).success));
  const images = new Map<string, string>();
  const root = sourcePath && realpathSync(dirname(sourcePath));
  for (const token of tokens) {
    for (const child of token.children ?? []) {
      if (child.type !== 'image') continue;
      const href = child.attrGet('src');
      if (typeof href !== 'string' || !href) continue;
      if (/^https:\/\//i.test(href)) {
        const origin = URL.parse(href)?.origin;
        if (origin && domains.size < maxCspDomains && cspDomainsSchema.safeParse([origin]).success) domains.add(origin);
      } else if (root) {
        const entry = relativeImage(root, href);
        if (entry && !images.has(entry[0]) && (await isImage(...entry))) images.set(...entry);
      }
    }
  }
  const html = markdownPage(md.renderer.render(tokens, md.options, {}));
  const bundle = await stagePageBundle(work, async (writer) => {
    await writer.add('index.html', Buffer.from(html));
    await writer.add(markdownSource, source);
    for (const [name, path] of images) await writer.add(name, path, { mergeAliases: true });
  });
  return { bundle, domains: [...domains] };
}

export function markdownMeta(width: number, height: number | undefined, csp_domains: string[]) {
  const media_json: Version['media_json'] = {
    format: 'markdown',
    csp_domains,
    ...(height === undefined && { auto_height: true }),
  };
  return { mime: 'text/html', width, height: height ?? 1000, media_json };
}
