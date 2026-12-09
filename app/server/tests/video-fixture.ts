function box(type: string, body: Buffer) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8);
  head.write(type, 4);
  return Buffer.concat([head, body]);
}
export function mp4({
  duration = 2500,
  fragmentDuration,
  wide = false,
}: { duration?: number; fragmentDuration?: number; wide?: boolean } = {}) {
  const mvhd = Buffer.alloc(20);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(duration, 16);
  const fragment = Buffer.alloc(wide ? 12 : 8);
  if (fragmentDuration !== undefined) {
    if (wide) {
      fragment[0] = 1;
      fragment.writeBigUInt64BE(BigInt(fragmentDuration), 4);
    } else fragment.writeUInt32BE(fragmentDuration, 4);
  }
  const track = Buffer.alloc(84);
  track.writeUInt32BE(640 * 65536, 76);
  track.writeUInt32BE(360 * 65536, 80);
  return Buffer.concat([
    box('ftyp', Buffer.from('isom0000')),
    box('mdat', Buffer.alloc(4)),
    box(
      'moov',
      Buffer.concat([
        box('mvhd', mvhd),
        box('trak', box('tkhd', track)),
        ...(fragmentDuration === undefined ? [] : [box('mvex', box('mehd', fragment))]),
      ]),
    ),
  ]);
}
function ebml(id: string, body: Buffer) {
  return Buffer.concat([Buffer.from(id, 'hex'), Buffer.from([128 + body.length]), body]);
}
export function webm({ hasDuration = true } = {}) {
  const info = ebml(
    '1549a966',
    Buffer.concat([
      ebml('2ad7b1', Buffer.from('0f4240', 'hex')),
      ...(hasDuration ? [ebml('4489', Buffer.from('40a3880000000000', 'hex'))] : []),
    ]),
  );
  const video = ebml(
    'e0',
    Buffer.concat([ebml('b0', Buffer.from('0280', 'hex')), ebml('ba', Buffer.from('0168', 'hex'))]),
  );
  return Buffer.concat([
    ebml('1a45dfa3', ebml('4282', Buffer.from('webm'))),
    ebml('18538067', Buffer.concat([info, ebml('1654ae6b', ebml('ae', video))])),
  ]);
}
