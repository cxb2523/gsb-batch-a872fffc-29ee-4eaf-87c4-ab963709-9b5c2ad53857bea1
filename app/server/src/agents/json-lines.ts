import type { Readable } from 'node:stream';

// Split on LF only (not the other characters readline treats as line endings).
export async function readJsonLines<T>(stdout: Readable, record: (message: T) => void) {
  let tail = '';
  for await (const chunk of stdout.setEncoding('utf8')) {
    const lines = (tail + chunk).split('\n');
    tail = lines.pop()!;
    for (const line of lines) if (line.trimEnd()) record(JSON.parse(line));
  }
  if (tail.trimEnd()) record(JSON.parse(tail));
}
