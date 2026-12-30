import type { SessionUsage } from "../shared/protocol.js";

/** One reading of a session's transcripts, as the reader reports it. */
export interface Reading {
  /** Absent when the transcript couldn't be opened. */
  usage?: SessionUsage;
  /** Bytes read so far, over all the session's files. */
  bytes: number;
  /** It stopped before the end although there was room to read on. */
  stuck: boolean;
  /** One of its files couldn't be read, so this isn't the whole of it. */
  failed: boolean;
}

/** A transcript as History's index knows it. */
export interface CountedFile {
  file: string;
  size: number;
  mtimeMs: number;
}

/** A session that can't be read to its end is given up on after this many tries… */
const GIVE_UP_TRIES = 3;
/** …over at least this long, so a file that's locked for a moment isn't (FR-53). */
const GIVE_UP_MS = 30_000;
/** One that was given up on is tried again after this long, if History is read then. */
const TRY_AGAIN_MS = 60_000;

interface Version {
  size: number;
  mtimeMs: number;
}

interface Count {
  /** The last usage counted to the end, and the transcript as it was then. */
  whole?: { usage: SessionUsage } & Version;
  /** What an unfinished reading has so far. */
  partial?: SessionUsage;
  bytes: number;
  tries: number;
  firstTryAt: number;
  lastTryAt: number;
  /** The transcript as it was when it was given up on. */
  gaveUp?: Version;
}

const same = (version: Version | undefined, file: Version) =>
  version?.size === file.size && version.mtimeMs === file.mtimeMs;

/**
 * What History has counted of each session's usage (FR-53). A whole count stands until a newer
 * one is whole, so a total doesn't drop when the reader forgets a session and starts over.
 */
export function createUsageCounts(now: () => number) {
  const counts = new Map<string, Count>();

  /** Counted to the end, and not changed since. */
  const isWhole = (file: CountedFile) =>
    same(counts.get(file.file)?.whole, file);
  const gaveUp = (file: CountedFile) =>
    !isWhole(file) && same(counts.get(file.file)?.gaveUp, file);

  return {
    isWhole,
    /** Nothing more to wait for: counted, or given up on. */
    isSettled: (file: CountedFile) => isWhole(file) || gaveUp(file),

    /** Whether to read it, off the page. */
    wants(file: CountedFile): boolean {
      if (isWhole(file)) return false;
      const count = counts.get(file.file);
      return !gaveUp(file) || now() - (count?.lastTryAt ?? 0) > TRY_AGAIN_MS;
    },

    /** Failed tries, so the ones that fail go last and don't hold up the others. */
    tries: (file: CountedFile) => counts.get(file.file)?.tries ?? 0,

    record(file: CountedFile, reading: Reading): void {
      const { usage, bytes, stuck, failed } = reading;
      const { size, mtimeMs } = file;
      const before = counts.get(file.file);
      if (usage !== undefined && !usage.counting && !stuck && !failed) {
        counts.set(file.file, {
          whole: { usage, size, mtimeMs },
          bytes,
          tries: 0,
          firstTryAt: 0,
          lastTryAt: 0,
        });
        return;
      }
      // A short lock doesn't undo a count that still holds.
      if (isWhole(file)) return;
      const count: Count = before ?? {
        bytes: 0,
        tries: 0,
        firstTryAt: 0,
        lastTryAt: 0,
      };
      if (usage !== undefined) count.partial = usage;
      // One locked file isn't a failed try while the others are still being read.
      if (stuck || (failed && bytes === count.bytes)) {
        const time = now();
        if (count.tries === 0) count.firstTryAt = time;
        count.tries += 1;
        count.lastTryAt = time;
        if (
          count.tries >= GIVE_UP_TRIES &&
          time - count.firstTryAt >= GIVE_UP_MS
        ) {
          count.gaveUp = { size, mtimeMs };
        }
      } else if (bytes !== count.bytes) {
        // It's being read again, so it counts as unfinished rather than given up on.
        count.tries = 0;
        delete count.gaveUp;
      }
      count.bytes = bytes;
      counts.set(file.file, count);
    },

    /** What a session shows: its last whole count, or what there is so far. */
    usageOf(file: CountedFile): SessionUsage | undefined {
      const count = counts.get(file.file);
      const usage = count?.whole?.usage ?? count?.partial;
      if (usage === undefined || isWhole(file)) return usage;
      return gaveUp(file)
        ? { ...usage, counting: false, partial: true }
        : { ...usage, counting: true };
    },

    /** Drops what's held for transcripts that have gone. */
    keepOnly(present: ReadonlySet<string>): void {
      for (const file of counts.keys())
        if (!present.has(file)) counts.delete(file);
    },
  };
}
