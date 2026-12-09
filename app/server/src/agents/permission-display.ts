import { redactPermissionText } from '../db/permissions-ask.js';

// Strip canvas routing fields only from the displayed copy. The tool call and option IDs stay intact.
const idField =
  /^(?:(?:[a-z]+_)*(?:thread|message|session|item|group|agent|work|selection|version|layer|request)_ids?|ids?)$/;
export const canvasIdField = (name: unknown) =>
  typeof name === 'string' &&
  idField.test(
    name
      .trim()
      .replace(/([a-z])([A-Z])/g, '$1_$2')
      .toLowerCase(),
  );

const ulid = /(?<![a-z\d])[0-7][0-9a-hjkmnp-tv-z]{25}(?![a-z\d])/gi;
const uuid = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi;
// Apply the existing credential mask first; identifying text inside a longer opaque value
// must not prevent that entire value from being masked. Call before clipping adapter summaries.
export const permissionDisplayText = (text: string) =>
  redactPermissionText(text).replace(ulid, '（內部編號）').replace(uuid, '（內部編號）');

export function displayToolValue(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value, (key, part) => (canvasIdField(key) ? undefined : part));
}
