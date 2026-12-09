import { fail } from '../works/paths.js';

type Read = (offset: number, size: number) => Buffer;
function invalid(): never {
  return fail(400, '讀不出影片的尺寸');
}
function* boxes(read: Read, from: number, to: number) {
  for (let p = from; p + 8 <= to;) {
    const head = read(p, 8);
    if (head.length !== 8) invalid();
    const type = head.toString('ascii', 4, 8);
    let length = head.readUInt32BE(),
      header = 8;
    if (length === 1) {
      const wide = read(p + 8, 8);
      if (wide.length !== 8) invalid();
      length = Number(wide.readBigUInt64BE());
      header = 16;
    }
    if (!length) length = to - p;
    if (!Number.isSafeInteger(length) || length < header || length > to - p) invalid();
    yield { type, start: p + header, end: p + length };
    p += length;
  }
}
function durationOrUnknown(seconds: number) {
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}
function boxDuration(data: Buffer, offset: number) {
  if (data[0] === 0 && data.length >= offset + 4) {
    const value = data.readUInt32BE(offset);
    return value === 0xffffffff ? 0 : value;
  }
  if (data[0] === 1 && data.length >= offset + 8) {
    const value = data.readBigUInt64BE(offset);
    return value === 0xffffffffffffffffn ? 0 : Number(value);
  }
  return 0;
}
function trackDimensions(read: Read, start: number, end: number) {
  // Both tkhd versions end with a 3x3 transform followed by two 16.16 dimensions.
  const length = Math.min(end - start, 44);
  if (length < 8) return;
  const tail = read(end - length, length);
  if (tail.length !== length) invalid();
  const w = tail.readUInt32BE(length - 8) / 65536,
    h = tail.readUInt32BE(length - 4) / 65536;
  const width = Math.round(w),
    height = Math.round(h);
  if (!width || !height) return;
  if (length === 44) {
    // The linear part of the affine matrix maps the track's axes. Translation moves the
    // picture without changing its extent; quarter turns swap the pixel axes.
    const magnitude = (offset: number) => Math.abs(tail.readInt32BE(offset) / 65536);
    const dw = Math.round(magnitude(0) * w + magnitude(12) * h);
    const dh = Math.round(magnitude(4) * w + magnitude(16) * h);
    if (dw > 0 && dh > 0 && (dw !== width || dh !== height))
      return { width, height, displaySize: { width: dw, height: dh } };
  }
  return { width, height };
}
export function mp4Metadata(read: Read, size: number) {
  let dimensions: ReturnType<typeof trackDimensions>;
  let scale = 0,
    duration = 0;
  let fragments: { start: number; end: number } | undefined;
  for (const box of boxes(read, 0, size))
    if (box.type === 'moov') {
      for (const b of boxes(read, box.start, box.end)) {
        if (b.type === 'mvhd') {
          const data = read(b.start, Math.min(32, b.end - b.start));
          const offset = data[0] === 1 ? 20 : 12;
          if ((data[0] === 0 || data[0] === 1) && data.length >= offset + 4) {
            scale = data.readUInt32BE(offset);
            duration = boxDuration(data, offset + 4);
          }
        }
        if (b.type === 'mvex') fragments = b;
        if (!dimensions && b.type === 'trak')
          for (const track of boxes(read, b.start, b.end))
            if (track.type === 'tkhd') {
              dimensions = trackDimensions(read, track.start, track.end);
              if (dimensions) break;
            }
      }
      break;
    }
  if (!dimensions) invalid();
  if (!duration && scale && fragments)
    for (const entry of boxes(read, fragments.start, fragments.end))
      if (entry.type === 'mehd') {
        duration = boxDuration(read(entry.start, Math.min(12, entry.end - entry.start)), 4);
        break;
      }
  return { mime: 'video/mp4', ...dimensions, media_json: { duration_sec: durationOrUnknown(duration / scale) } };
}
function vint(data: Buffer, p: number, id = false) {
  let marker = 128,
    len = 1;
  while (marker && !(data[p] & marker)) {
    marker >>= 1;
    len++;
  }
  if (!marker || p + len > data.length || (id && len > 4)) return;
  let n = id ? data[p] : data[p] & (marker - 1);
  let unknown = !id && n === marker - 1;
  for (let i = 1; i < len; i++) {
    n = n * 256 + data[p + i];
    unknown &&= data[p + i] === 0xff;
  }
  return { n, len, unknown };
}
function* elements(data: Buffer, from: number, to: number) {
  for (let p = from; p < to;) {
    const id = vint(data, p, true),
      size = id && vint(data, p + id.len);
    if (!id || !size) return;
    if (size.unknown && id.n !== 0x18538067) return;
    const start = p + id.len + size.len,
      end = size.unknown ? to : start + size.n;
    // Only the outer Segment may extend beyond the metadata prefix or have an unknown size.
    if (end > to && id.n !== 0x18538067) return;
    yield { id: id.n, start, end: Math.min(end, to) };
    p = end;
  }
}
export function webmMetadata(data: Buffer) {
  let webm = false,
    width = 0,
    height = 0,
    scale = 1e6,
    duration = 0;
  for (const root of elements(data, 0, data.length)) {
    if (root.id === 0x1a45dfa3) {
      for (const e of elements(data, root.start, root.end))
        if (e.id === 0x4282) webm = data.toString('ascii', e.start, e.end) === 'webm';
    } else if (root.id === 0x18538067 && webm) {
      for (const section of elements(data, root.start, root.end)) {
        if (section.id === 0x1549a966)
          for (const e of elements(data, section.start, section.end)) {
            const len = e.end - e.start;
            if (e.id === 0x2ad7b1 && len > 0 && len <= 6) scale = data.readUIntBE(e.start, len);
            if (e.id === 0x4489)
              duration = len === 4 ? data.readFloatBE(e.start) : len === 8 ? data.readDoubleBE(e.start) : 0;
          }
        if (section.id === 0x1654ae6b)
          for (const track of elements(data, section.start, section.end))
            if (track.id === 0xae && !width) {
              for (const video of elements(data, track.start, track.end))
                if (video.id === 0xe0) {
                  let w = 0,
                    h = 0;
                  for (const e of elements(data, video.start, video.end)) {
                    const len = e.end - e.start;
                    if (len < 1 || len > 4) continue;
                    if (e.id === 0xb0) w = data.readUIntBE(e.start, len);
                    if (e.id === 0xba) h = data.readUIntBE(e.start, len);
                  }
                  if (w && h) {
                    width = w;
                    height = h;
                    break;
                  }
                }
            }
        if (width && height && duration) break;
      }
    }
  }
  if (!webm) fail(400, '影片請用 MP4 或 WebM');
  const seconds = (duration * scale) / 1e9;
  if (!width || !height) invalid();
  return { mime: 'video/webm', width, height, media_json: { duration_sec: durationOrUnknown(seconds) } };
}
