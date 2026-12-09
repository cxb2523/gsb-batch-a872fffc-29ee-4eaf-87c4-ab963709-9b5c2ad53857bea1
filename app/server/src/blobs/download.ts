import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { lookup } from 'node:dns/promises';
import { BlockList } from 'node:net';
import { posix } from 'node:path';
import { fail } from '../works/paths.js';

export const maxBytes = 64 * 1024 * 1024;
const downloadTimeout = 15_000;
const local = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  local.addSubnet(network, prefix);
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
local.addSubnet('2002::', 16, 'ipv6');
local.addSubnet('2001::', 32, 'ipv6');

export function downloadName(url: URL) {
  const base = posix.basename(url.pathname) || '圖片';
  try {
    return decodeURIComponent(base);
  } catch {
    return base;
  }
}

// Pin the actual socket to a checked DNS result and recheck every redirect.
export async function download(
  raw: string,
  redirects = 0,
): Promise<{ stream: import('node:stream').Readable; name: string; mime: string }> {
  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || redirects > 4)
    fail(400, '圖片網址無效');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const [ip] = await lookup(host, { all: true }).catch(() => fail(400, '無法解析圖片網址'));
  if (
    !ip ||
    (ip.family === 4 ? local.check(ip.address) : !global6.check(ip.address, 'ipv6') || local.check(ip.address, 'ipv6'))
  )
    fail(400, '只接受公開網路的圖片網址');
  const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http)(url, {
      agent: false,
      family: ip.family,
      lookup: (_name, _opts, cb) => cb(null, ip.address, ip.family),
    });
    const deadline = setTimeout(() => req.destroy(new Error('圖片下載逾時')), downloadTimeout).unref();
    req.once('response', (res) => {
      clearTimeout(deadline);
      // The socket resets its idle timer on traffic; do not consume or buffer the body here.
      res.setTimeout(downloadTimeout, () => res.destroy(new Error('圖片下載逾時')));
      resolve(res);
    });
    req.once('close', () => clearTimeout(deadline));
    req.on('error', reject).end();
  }).catch(() => fail(400, '圖片下載失敗'));
  if ([301, 302, 303, 307, 308].includes(response.statusCode!) && response.headers.location) {
    response.destroy();
    return download(new URL(response.headers.location, url).href, redirects + 1);
  }
  if (response.statusCode !== 200) {
    response.destroy();
    fail(400, '圖片下載失敗');
  }
  return {
    stream: response,
    name: downloadName(url),
    mime: String(response.headers['content-type'] || 'image/png'),
  };
}
