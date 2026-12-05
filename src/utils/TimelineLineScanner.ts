import type { FileHandle } from "fs/promises";

// Match the maximum event-line size accepted by the run bundle reader.
const MAX_TIMELINE_LINE_BYTES = 64 * 1024 * 1024;

export interface TimelineLineTail {
  parts: Buffer[];
  length: number;
  skipLf: boolean;
  discarding: boolean;
}

export function emptyTimelineLineTail(): TimelineLineTail {
  return { parts: [], length: 0, skipLf: false, discarding: false };
}

/** Scan a byte range, retaining incomplete lines without decoding them. */
export async function scanTimelineLines(
  handle: FileHandle,
  start: number,
  end: number,
  tail: TimelineLineTail | undefined,
  needles: readonly Buffer[],
  onLine: (line: string) => void,
  flushTail = false
): Promise<TimelineLineTail> {
  const pending: TimelineLineTail = tail
    ? { ...tail, parts: [...tail.parts] }
    : emptyTimelineLineTail();
  const append = (part: Buffer) => {
    if (pending.discarding || !part.length) return;
    if (pending.length + part.length > MAX_TIMELINE_LINE_BYTES) {
      pending.parts = [];
      pending.length = 0;
      pending.discarding = true;
      return;
    }
    pending.parts.push(part);
    pending.length += part.length;
  };
  const emit = () => {
    if (!pending.discarding) {
      const line =
        pending.parts.length === 1
          ? pending.parts[0]
          : Buffer.concat(pending.parts, pending.length);
      if (needles.some((needle) => line.includes(needle)))
        onLine(line.toString("utf8"));
    }
    pending.parts = [];
    pending.length = 0;
    pending.discarding = false;
  };
  if (end > start) {
    let bytesRead = 0;
    const stream = handle.createReadStream({
      start,
      end: end - 1,
      autoClose: false,
    });
    for await (const chunk of stream) {
      const buffer = chunk as Buffer;
      bytesRead += buffer.length;
      let from = 0;
      if (pending.skipLf) {
        if (buffer[0] === 10) from = 1;
        pending.skipLf = false;
      }
      let lf = buffer.indexOf(10, from);
      let cr = buffer.indexOf(13, from);
      while (lf >= 0 || cr >= 0) {
        const next = lf < 0 ? cr : cr < 0 ? lf : Math.min(lf, cr);
        append(buffer.subarray(from, next));
        emit();
        from = next + 1;
        if (buffer[next] === 13) {
          if (from === buffer.length) pending.skipLf = true;
          else if (buffer[from] === 10) from++;
        }
        if (lf >= 0 && lf < from) lf = buffer.indexOf(10, from);
        if (cr >= 0 && cr < from) cr = buffer.indexOf(13, from);
      }
      append(buffer.subarray(from));
    }
    if (bytesRead !== end - start)
      throw new Error("Timeline changed while reading");
  }
  if (flushTail && (pending.length || pending.discarding)) emit();
  return pending;
}
