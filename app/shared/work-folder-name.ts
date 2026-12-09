// Use the local creation time, matching the date shown to the person creating the work.
export function workFolderName(created: Date, id: string) {
  const two = (value: number) => String(value).padStart(2, '0');
  const day = `${created.getFullYear()}-${two(created.getMonth() + 1)}-${two(created.getDate())}`;
  return `${day}_${two(created.getHours())}${two(created.getMinutes())}_${id.slice(-6).toLowerCase()}`;
}
