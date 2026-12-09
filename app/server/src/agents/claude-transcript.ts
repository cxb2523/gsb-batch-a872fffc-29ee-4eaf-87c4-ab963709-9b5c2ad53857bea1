import { closeSync, createReadStream, fstatSync, openSync } from 'node:fs';
import { importSessionToStore, type SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import { transcriptFile } from '../platform/terminal.js';

function chainId(row: SessionStoreEntry, session: string) {
  // Attachments and tool results after the last assistant text can still be part of the turn.
  if (row.isSidechain || row.sessionId !== session || typeof row.uuid !== 'string' || !('parentUuid' in row)) return;
  if (['user', 'assistant', 'attachment', 'system'].includes(row.type)) return row.uuid;
}

// The SDK locates the transcript using Claude's own project-directory rules. Keep only IDs in memory.
export async function claudeTranscriptPosition(cwd: string, session: string) {
  let position: string | null = null;
  try {
    await importSessionToStore(
      session,
      {
        async append(_key, entries) {
          for (const entry of entries) {
            const id = chainId(entry, session);
            if (id) position = id;
          }
        },
        async load() {
          return null;
        },
        async listSessions() {
          return [];
        },
      },
      { dir: cwd, includeSubagents: false },
    );
    return { position };
  } catch {
    return undefined;
  }
}

type Tail = { end?: { cursor: string; text: string }; position?: string };
const tails = new Map<string, Tail & { dev: bigint; ino: bigint; birthtimeNs: bigint; offset: number }>();

function scanLine(line: string, session: string, tail: Tail) {
  if (!line.trim()) return false;
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    tail.end = undefined;
    return false;
  }
  if (!row || row.isSidechain || row.sessionId !== session || typeof row.uuid !== 'string') return true;
  tail.position = chainId(row, session) ?? tail.position;
  const content = row.message?.content;
  if (row.type === 'user' && !(Array.isArray(content) && content.some((b) => b?.type === 'tool_result')))
    tail.end = undefined;
  if (row.type === 'assistant') {
    // A tool-only assistant turn has its own Stop, even without text to paste.
    const text =
      typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content
              .filter((b) => b?.type === 'text' && typeof b.text === 'string')
              .map((b) => b.text)
              .join('\n')
          : '';
    tail.end = { cursor: row.uuid, text };
  }
  return true;
}

export async function transcriptTail(path: string, session: string): Promise<Tail> {
  const file = transcriptFile(path, session);
  const key = JSON.stringify([file, session]);
  // Pin the file and its length before yielding. Another Stop can already be appending the next turn.
  const fd = openSync(file, 'r');
  let stream: ReturnType<typeof createReadStream> | undefined;
  try {
    const stat = fstatSync(fd, { bigint: true });
    const { dev, ino, birthtimeNs } = stat;
    const size = Number(stat.size);
    const cached = tails.get(key);
    const prior =
      cached && cached.dev === dev && cached.ino === ino && cached.birthtimeNs === birthtimeNs && cached.offset <= size
        ? cached
        : undefined;
    const start = prior?.offset ?? 0;
    const tail = { end: prior?.end, position: prior?.position };
    let complete = true;
    if (size > start) {
      stream = createReadStream(file, { fd, encoding: 'utf8', start, end: size - 1 });
      let partial = '';
      for await (const chunk of stream) {
        const lines = (chunk as string).split('\n');
        lines[0] = partial + lines[0];
        partial = lines.pop()!;
        for (const line of lines) complete = scanLine(line, session, tail);
      }
      if (partial || stream.bytesRead !== size - start) {
        tail.end = undefined;
        complete = false;
      }
    }
    // Update insertion order on cache hits. An incomplete suffix forces a full scan next time.
    tails.delete(key);
    if (complete) {
      tails.set(key, { dev, ino, birthtimeNs, offset: size, ...tail });
      if (tails.size > 64) tails.delete(tails.keys().next().value!);
    }
    return tail;
  } finally {
    if (stream) stream.destroy();
    else closeSync(fd);
  }
}
