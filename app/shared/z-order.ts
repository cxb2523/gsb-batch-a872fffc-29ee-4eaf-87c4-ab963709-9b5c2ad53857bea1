// Choose a printable lexical key strictly inside an interval. Existing server keys use ASCII base36.
export function between(low = '', high = ''): string {
  if (!high) return low + 'U';
  if (low >= high) throw Error('圖層順序衝突');
  let i = 0;
  while (i < low.length && low[i] === high[i]) i++;
  const lo = low.charCodeAt(i) || 32,
    hi = high.charCodeAt(i);
  if (hi - lo > 1) return low.slice(0, i) + String.fromCharCode(Math.floor((lo + hi) / 2));
  if (i < low.length) return low + 'U';
  return high.slice(0, i + 1) + between('', high.slice(i + 1));
}
