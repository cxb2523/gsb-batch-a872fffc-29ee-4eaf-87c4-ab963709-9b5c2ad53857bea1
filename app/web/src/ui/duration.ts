export function durationLabel(seconds: number, showHours = false) {
  const time = Math.floor(seconds);
  const hours = showHours ? Math.floor(time / 3600) : 0;
  const minutes = String(Math.floor(time / 60) - hours * 60);
  const remainder = String(time % 60).padStart(2, '0');
  return hours ? `${hours}:${minutes.padStart(2, '0')}:${remainder}` : `${minutes}:${remainder}`;
}
