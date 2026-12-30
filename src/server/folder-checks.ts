/** Whether a folder can be used, or undefined when that couldn't be found out. */
export type CheckFolder = (folder: string) => Promise<boolean | undefined>;

/** How long one request waits for its folder checks, inside FR-35's 5 seconds (NFR-21). */
export const FOLDER_CHECKS_MS = 3_000;
/**
 * How many checks run at once across all requests. A check can't be cancelled, and holds one of
 * Node's 4 file threads until the disk answers, so one that's stuck keeps its place even after
 * its request stopped waiting. That leaves threads for the poller (NFR-15).
 */
export const FOLDER_CHECKS_AT_ONCE = 2;

export interface FolderChecksOptions {
  /** What a folder is compared by, so two spellings of one are checked once. */
  key: (folder: string) => string;
  limitMs?: number;
}

/** Checks lists of folders within a time limit, and few at once (FR-51, NFR-15, NFR-21). */
export function createFolderChecks(options: FolderChecksOptions) {
  const limitMs = options.limitMs ?? FOLDER_CHECKS_MS;
  const running = new Map<string, Promise<boolean | undefined>>();

  const start = (key: string, folder: string, check: CheckFolder) => {
    const result = Promise.resolve()
      .then(() => check(folder))
      .catch(() => undefined)
      .finally(() => {
        running.delete(key);
      });
    running.set(key, result);
  };

  /**
   * The results that came in time, by key, checking the first folders first. A folder with no
   * result is left out. A check still running for a folder is shared, not started again.
   */
  return async (
    folders: Iterable<string>,
    check: CheckFolder,
  ): Promise<Map<string, boolean>> => {
    const left = new Map<string, string>();
    for (const folder of folders) {
      const key = options.key(folder);
      if (!left.has(key)) left.set(key, folder);
    }
    const found = new Map<string, boolean>();
    if (left.size === 0) return found;
    let over = false;
    const work = async () => {
      const mine: Promise<void>[] = [];
      while (left.size > 0) {
        for (const [key, folder] of left) {
          if (!running.has(key)) {
            if (running.size >= FOLDER_CHECKS_AT_ONCE) continue;
            start(key, folder, check);
          }
          left.delete(key);
          mine.push(
            (running.get(key) ?? Promise.resolve(undefined)).then((usable) => {
              if (usable !== undefined) found.set(key, usable);
            }),
          );
        }
        if (left.size > 0) await Promise.race(running.values());
        // Its request has stopped waiting, so nothing more is started for it.
        if (over) return;
      }
      await Promise.all(mine);
    };
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, limitMs);
    });
    await Promise.race([work(), limit]);
    over = true;
    clearTimeout(timer);
    // A copy, so a result that comes late can't change an answer already given.
    return new Map(found);
  };
}
