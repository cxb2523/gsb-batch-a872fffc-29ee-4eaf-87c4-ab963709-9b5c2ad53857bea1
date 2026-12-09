import { DEFAULT_BACKGROUND, workFolderName, type Item, type Version, type WorkSummary } from '@sakkan/shared';

let serial = 0;
export const uid = () => (++serial).toString(16).toUpperCase().padStart(26, '0');
const now = () => new Date().toISOString();
export function work(title: string): WorkSummary {
  const id = uid();
  const created = new Date();
  const time = created.toISOString();
  return {
    id,
    title,
    folder: workFolderName(created, id),
    created_at: time,
    updated_at: time,
    opened_at: null,
    archived_at: null,
    viewport_json: null,
    background_json: DEFAULT_BACKGROUND,
    rev: 0,
    unread_count: 0,
    busy: false,
    asking: false,
    has_cover: false,
  };
}
export function item(work_id: string, z: string): Item {
  return {
    id: uid(),
    work_id,
    parent_id: null,
    kind: 'image',
    x: 0,
    y: 0,
    w: 240,
    h: 188,
    rotation: 0,
    z,
    hidden: false,
    locked: false,
    owner: 'user',
    new_by: null,
    new_at: null,
    current_version_id: null,
    data_json: {},
    rev: 0,
    created_at: now(),
    updated_at: now(),
    archived_at: null,
  };
}
export function version(target: Item, sha: string, mime = 'image/png'): Version {
  return {
    id: uid(),
    item_id: target.id,
    num: 1,
    parent_version_id: null,
    blob_sha: sha,
    mime,
    width: 640,
    height: 480,
    poster_sha: null,
    media_json: null,
    source_tool: null,
    gen_meta_json: null,
    created_by: 'user',
    created_at: now(),
  };
}
// Original landscape studies for the opt-in browser fixture, no network or external artwork.
const colors = [
  ['#e8cab0', '#bc756c', '#784653', '#353749'],
  ['#b5d2cb', '#679893', '#46747a', '#29495f'],
  ['#ffd4ab', '#e6a66d', '#ab655c', '#624954'],
  ['#c8c4db', '#9b8cae', '#776d92', '#48546e'],
  ['#f1d9bc', '#d1a780', '#a28065', '#53675c'],
  ['#c0d1dc', '#80a4bf', '#5e8099', '#344b6b'],
];
export const studyNames = [
  '朝霧｜山稜色稿',
  '潮汐｜海岸研究',
  '日落｜逆光構圖',
  '暮紫｜雲層練習',
  '林間｜光影筆記',
  '遠海｜藍調色票',
];
export function illustration(index: number) {
  const [sky, light, mid, dark] = colors[index % 6];
  let state = index + 134;
  const rand = () => (state = (state * 1664525 + 1013904223) >>> 0) / 4294967296;
  const hills = Array.from({ length: 6 }, (_, k) => {
    const base = 135 + k * 35;
    let points = `M-10 450 L-10 ${base}`;
    for (let x = -30; x < 680; x += 12)
      points += ` L${x} ${(base + Math.sin(x / (52 + index * 4) + k * 2) * 25 + Math.cos(x / 99) * 24 + rand() * 11).toFixed(1)}`;
    return `<path d="${points} L680 450 Z" fill="${k < 2 ? light : k < 4 ? mid : dark}" opacity="${k % 2 ? 0.92 : 0.65}"/>`;
  }).join('');
  const strokes = Array.from(
    { length: 135 },
    () => `<path d="M${(rand() * 640) | 0} ${(rand() * 450) | 0} q12 -3 24 -2"/>`,
  ).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="450"><defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="${light}"/><stop offset="1" stop-color="${sky}"/></linearGradient></defs><rect width="640" height="450" fill="${sky}"/><circle cx="${150 + rand() * 300}" cy="${78 + rand() * 32}" r="${34 + rand() * 22}" fill="#ffecd0" opacity=".87"/>${hills}<g stroke="${sky}" fill="none" opacity=".13">${strokes}</g></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
