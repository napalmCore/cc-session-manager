import { lstat, open, readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { SessionUsage, SessionView } from "../shared/protocol.js";
import { listedAs, type ListedAs } from "../shared/session-actions.js";
import { isAtRest } from "../shared/send.js";
import { usageTotals, type FolderTotals } from "../shared/usage-summary.js";
import { createFolderChecks, type CheckFolder } from "./folder-checks.js";
import { folderKey } from "./folder-key.js";
import type { SearchDetails } from "./search.js";
import { createUsageCounts } from "./usage-counts.js";
import {
  claudeProjectsDirectory,
  isValidSessionId,
  readTitle,
  TAIL_BYTES,
  type CountedResult,
  type EnrichExtras,
} from "./transcripts.js";

/** Sessions per History page (FR-35). */
export const HISTORY_PAGE_SIZE = 50;
/** How much of each transcript's start is read for its folder and first timestamp (U-23). */
export const HEAD_BYTES = 64 * 1024;
/** A first timestamp this far before the file was created is a fork's copied history (U-23). */
export const FORK_COPY_MS = 60_000;
/** The first tail read for the last timestamp; 256 KB only if it isn't there (review of #61). */
export const SHORT_TAIL_BYTES = 16 * 1024;
/** How long the list of transcript files is reused before it's read again. */
const LIST_CACHE_MS = 5_000;

/** One past session in History, with no message text, and no name stored (FR-35, C-7, C-12). */
export interface HistoryEntry {
  sessionId: string;
  /** The session's folder, from its transcript; kept in memory only, never stored. */
  folder: string | null;
  /** The session's title, from its transcript's end; kept in memory only (0033). */
  title?: string;
  startedAt: number | null;
  lastActivityAt: number | null;
  gitBranch?: string;
  model?: string;
  usage?: SessionUsage;
  /** True when the session is also in the main list. */
  inList: boolean;
  /**
   * What the session is, when the main list has it or Claude Code still lists it, which decides
   * whether Open or Resume is offered (0035).
   */
  listedAs?: ListedAs;
  /** The short ID Open takes, when it opens this conversation (0036). */
  openId?: string;
  /** True when a listed background session left this conversation with `/clear` (0036). */
  cleared?: true;
  /**
   * False when the folder is gone or isn't on a local drive, so Resume and Fork aren't offered
   * (FR-33). Open doesn't need the folder (0035). Absent when it couldn't be checked.
   */
  folderUsable?: boolean;
}

/** A folder that sessions in History started in (FR-51). */
export interface HistoryFolder {
  /** As its most recently active session spells it, or null for sessions with no known folder. */
  path: string | null;
  count: number;
  /** The last activity of its most recently active session. */
  lastActivityAt: number;
  /** Whether it can be used. Absent when it couldn't be checked, or for no known folder. */
  usable?: boolean;
}

/** The folder a page of History is for: undefined for all, null for no known folder. */
export type FolderChoice = string | null | undefined;

export interface HistoryPage {
  page: number;
  /** The chosen folder as the list spells it. Absent for all folders, or if it isn't listed. */
  folder?: string | null;
  /** Pages and sessions of the chosen folder. */
  pages: number;
  total: number;
  /** Sessions in all folders. */
  allTotal: number;
  /** Most recently active first, with no known folder last. */
  folders: HistoryFolder[];
  /** The chosen folder's totals, over all its pages (FR-53). Absent for all folders. */
  totals?: FolderTotals;
  sessions: HistoryEntry[];
}

/** Where a conversation stands beside the sessions listed. */
export type Listed = Pick<
  HistoryEntry,
  "inList" | "listedAs" | "openId" | "cleared"
>;

/** For each conversation a background session began with `/clear`, the one it left (0036). */
type ClearedFrom = ReadonlyMap<string, string>;

/**
 * The conversation Open shows for a background session, and the ones it left with `/clear`.
 * While the session runs, Claude Code lists the current one's ID. Without a process it lists the
 * first one's, though Open still goes to the newest (0036).
 */
function conversationsOf(
  session: SessionView,
  sessionId: string,
  from: ClearedFrom,
): { current: string; left: string[] } {
  const chain = new Set([sessionId]);
  const earlier: string[] = [];
  for (
    let id = from.get(sessionId);
    id !== undefined && !chain.has(id);
    id = from.get(id)
  ) {
    chain.add(id);
    earlier.push(id);
  }
  let current = sessionId;
  while (session.pid === undefined) {
    const next = [...from].filter(([, left]) => left === current);
    const id = next[0]?.[0];
    // With two to choose from, nothing says which is the session's, so it goes no further.
    if (id === undefined || next.length > 1 || chain.has(id)) break;
    earlier.push(current);
    chain.add(id);
    current = id;
  }
  return { current, left: earlier };
}

/** Looks up where a session is listed: the main list first, then what it no longer shows. */
function listedLookup(
  listing: SessionView[],
  hidden: SessionView[],
  from: ClearedFrom,
): (sessionId: string) => Listed {
  const found = new Map<string, Listed>();
  const cleared = new Set<string>();
  const unsettled = new Set<string>();
  const add = (session: SessionView, inList: boolean) => {
    if (session.sessionId === undefined) return;
    const is = listedAs(session);
    // Claude Code still lists a session that's only hidden, so Resume would be refused (0037).
    const as = !inList && is === "finished" ? "other" : is;
    let { sessionId } = session;
    if (as === "background") {
      const { current, left } = conversationsOf(session, sessionId, from);
      for (const id of left) cleared.add(id);
      // Listed under a conversation it left, with no process but not at rest: it may be running.
      if (current !== sessionId && !isAtRest(session)) unsettled.add(sessionId);
      sessionId = current;
    }
    // A session listed twice counts as running if either is, so it's never resumed twice (C-9),
    // and isn't offered Resume if either rules it out.
    const before = found.get(sessionId);
    if (
      before !== undefined &&
      as !== "running" &&
      !(as === "other" && before.listedAs === "finished")
    )
      return;
    found.set(sessionId, {
      inList: inList || before?.inList === true,
      listedAs: as,
      ...(as === "background" && session.id !== undefined
        ? { openId: session.id }
        : {}),
    });
  };
  for (const session of listing) add(session, true);
  for (const session of hidden) add(session, false);
  return (sessionId) => ({
    ...(found.get(sessionId) ?? { inList: false }),
    ...(cleared.has(sessionId) ? { cleared: true } : {}),
    ...(unsettled.has(sessionId) ? { listedAs: "running" } : {}),
  });
}

const anyBackground = (sessions: SessionView[]) =>
  sessions.some((session) => listedAs(session) === "background");

interface TranscriptFile {
  sessionId: string;
  file: string;
  size: number;
  mtimeMs: number;
  birthtimeMs: number;
}

/** What History knows about one file, read once per size and modified time. */
interface Known {
  size: number;
  mtimeMs: number;
  folder: string | null;
  firstTimestamp: number | null;
  lastTimestamp: number | null;
  title: string | undefined;
  clearedFrom?: string;
}

/** A transcript with messages, ready to sort and page. */
interface Indexed extends TranscriptFile {
  known: Known & { firstTimestamp: number };
}

/** Reads the transcripts given as sessions, as the usage reader does (FR-23, NFR-11). */
export type UsageReader = (
  sessions: SessionView[],
  extras: EnrichExtras,
) => Promise<CountedResult>;

export interface HistoryOptions {
  root?: string;
  /** A transcript reader of History's own, so live sessions keep their own budget. */
  read: UsageReader;
  now?: () => number;
  /**
   * Makes one request's check of whether a folder can be used, which looks at the drive or mount
   * before touching the folder (0026, FR-44).
   */
  checker?: () => CheckFolder;
  platform?: NodeJS.Platform;
  /** How long a request waits for its folder checks. */
  folderChecksMs?: number;
}

/** The whole lines of a buffer, leaving out a cut-off first or last line. */
function wholeLines(
  text: string,
  cutStart: boolean,
  cutEnd: boolean,
): string[] {
  const lines = text.split("\n");
  if (cutStart) lines.shift();
  if (cutEnd) lines.pop();
  return lines;
}

interface Fields {
  type?: unknown;
  cwd?: unknown;
  timestamp?: unknown;
  sessionId?: unknown;
  sessionKind?: unknown;
  sessions?: unknown;
}

function fieldsOf(line: string): Fields | null {
  try {
    const parsed: unknown = JSON.parse(line);
    return parsed !== null && typeof parsed === "object"
      ? (parsed as Fields)
      : null;
  } catch {
    return null;
  }
}

/**
 * The conversation a `derived-from` line says this one was cleared from. A fork's line repeats its
 * original's link beside its own, so a line with a fork in it isn't one (0036).
 */
function clearedFromOf(fields: Fields, sessionId: string): string | undefined {
  if (fields.type !== "derived-from" || fields.sessionId !== sessionId) return;
  if (!Array.isArray(fields.sessions)) return;
  const sources = (fields.sessions as unknown[]).filter(
    (source): source is { id?: unknown; via?: unknown } =>
      typeof source === "object" && source !== null,
  );
  if (sources.some(({ via }) => via === "fork")) return;
  const id = sources.find(({ via }) => via === "clear")?.id;
  return typeof id === "string" && isValidSessionId(id) && id !== sessionId
    ? id
    : undefined;
}

function timeOf(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/**
 * Reads only the allowed metadata from a transcript's first 64 KB: the first `cwd`, the first
 * timestamp, and for a background session's conversation, the one it was cleared from (0036). No
 * message text is kept (C-12).
 */
export async function readHead(file: string): Promise<{
  folder: string | null;
  firstTimestamp: number | null;
  clearedFrom?: string;
}> {
  const sessionId = basename(file, ".jsonl");
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    let folder: string | null = null;
    let firstTimestamp: number | null = null;
    let clearedFrom: string | undefined;
    let background = false;
    for (const line of wholeLines(text, false, bytesRead === HEAD_BYTES)) {
      if (folder !== null && firstTimestamp !== null) break;
      if (
        !line.includes('"cwd"') &&
        !line.includes('"timestamp"') &&
        !line.includes('"derived-from"')
      )
        continue;
      const fields = fieldsOf(line);
      if (fields === null) continue;
      clearedFrom ??= clearedFromOf(fields, sessionId);
      if (fields.sessionKind === "bg") background = true;
      if (
        folder === null &&
        typeof fields.cwd === "string" &&
        fields.cwd !== "" &&
        fields.cwd.length <= 4096
      ) {
        folder = fields.cwd;
      }
      firstTimestamp ??= timeOf(fields.timestamp);
    }
    return {
      folder,
      firstTimestamp,
      ...(background && clearedFrom !== undefined ? { clearedFrom } : {}),
    };
  } finally {
    await handle.close();
  }
}

/** The last timestamp in a transcript's last bytes, and nothing else (C-12). */
export async function readLastTimestamp(
  file: string,
  size: number,
  tail: number = TAIL_BYTES,
): Promise<number | null> {
  const length = Math.min(size, tail);
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, size - length);
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    const lines = wholeLines(text, size > length, false);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i];
      if (line === undefined || !line.includes('"timestamp"')) continue;
      const time = timeOf(fieldsOf(line)?.timestamp);
      if (time !== null) return time;
    }
    return null;
  } finally {
    await handle.close();
  }
}

/** The start time: the first timestamp, unless a fork copied it from older history (U-23). */
export function startTime(
  firstTimestamp: number | null,
  birthtimeMs: number,
  lastActivityAt: number | null = null,
): number | null {
  if (firstTimestamp === null) return null;
  let start = firstTimestamp;
  if (birthtimeMs > 0 && birthtimeMs - firstTimestamp > FORK_COPY_MS) {
    start = Math.round(birthtimeMs);
  }
  // A fork that ended before any new message has only copied activity, before its creation.
  return lastActivityAt !== null && start > lastActivityAt
    ? lastActivityAt
    : start;
}

/**
 * The History index (FR-35): every main transcript on disk, newest last activity first, a page
 * at a time. It reads only when asked, so History reads nothing while it's closed (NFR-15).
 * Requests take turns, because the transcript reader serves one caller at a time.
 */
export function createHistory(options: HistoryOptions) {
  const root = options.root ?? claudeProjectsDirectory();
  const now = options.now ?? Date.now;
  const keyOf = (folder: string) => folderKey(folder, options.platform);
  const runChecks = createFolderChecks({
    key: keyOf,
    ...(options.folderChecksMs === undefined
      ? {}
      : { limitMs: options.folderChecksMs }),
  });
  const known = new Map<string, Known>();
  const counts = createUsageCounts(now);
  const links = new Map<
    string,
    Pick<Known, "size" | "mtimeMs" | "clearedFrom">
  >();
  let listed: { at: number; files: TranscriptFile[] } | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };

  const listFiles = async (): Promise<TranscriptFile[]> => {
    if (listed !== null && now() - listed.at < LIST_CACHE_MS)
      return listed.files;
    const bySession = new Map<string, TranscriptFile>();
    let projects: string[];
    try {
      projects = (await readdir(root, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch {
      projects = [];
    }
    for (const project of projects) {
      let names: string[];
      try {
        names = (await readdir(join(root, project), { withFileTypes: true }))
          .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
          .map((entry) => entry.name);
      } catch {
        continue;
      }
      for (const name of names) {
        const sessionId = basename(name, ".jsonl");
        if (!isValidSessionId(sessionId)) continue;
        const file = join(root, project, name);
        try {
          // lstat, so a link is never followed out of the projects folder.
          const stats = await lstat(file);
          if (!stats.isFile() || stats.size === 0) continue;
          const entry = {
            sessionId,
            file,
            size: stats.size,
            mtimeMs: stats.mtimeMs,
            birthtimeMs: stats.birthtimeMs,
          };
          // The same session in two project folders shows once, from its newer file.
          const other = bySession.get(sessionId);
          if (other === undefined || other.mtimeMs < entry.mtimeMs) {
            bySession.set(sessionId, entry);
          }
        } catch {
          // A file that's gone between listing and reading is left out.
        }
      }
    }
    const files = [...bySession.values()];
    // What's known about deleted transcripts is dropped.
    const present = new Set(files.map((file) => file.file));
    for (const file of known.keys()) if (!present.has(file)) known.delete(file);
    for (const file of links.keys()) if (!present.has(file)) links.delete(file);
    counts.keepOnly(present);
    listed = { at: now(), files };
    return files;
  };

  const knownOf = async (entry: TranscriptFile): Promise<Known | null> => {
    const hit = known.get(entry.file);
    if (
      hit !== undefined &&
      hit.size === entry.size &&
      hit.mtimeMs === entry.mtimeMs
    ) {
      return hit;
    }
    try {
      const head = await readHead(entry.file);
      const lastTimestamp =
        head.firstTimestamp === null
          ? null
          : ((await readLastTimestamp(
              entry.file,
              entry.size,
              SHORT_TAIL_BYTES,
            )) ??
            (entry.size > SHORT_TAIL_BYTES
              ? await readLastTimestamp(entry.file, entry.size)
              : null));
      const title =
        head.firstTimestamp === null
          ? undefined
          : await readTitle(entry.file, entry.size);
      const fresh = {
        size: entry.size,
        mtimeMs: entry.mtimeMs,
        ...head,
        lastTimestamp,
        title,
      };
      known.set(entry.file, fresh);
      return fresh;
    } catch {
      return null;
    }
  };

  /** Every transcript with messages, newest last activity first. */
  const index = async (): Promise<Indexed[]> => {
    const files = await listFiles();
    const indexed: Indexed[] = [];
    for (const file of files) {
      const info = await knownOf(file);
      if (info === null || info.firstTimestamp === null) continue;
      indexed.push({
        ...file,
        known: { ...info, firstTimestamp: info.firstTimestamp },
      });
    }
    const activity = (entry: Indexed) =>
      entry.known.lastTimestamp ?? entry.mtimeMs;
    // Ties go to the file changed most recently.
    indexed.sort((a, b) => activity(b) - activity(a) || b.mtimeMs - a.mtimeMs);
    return indexed;
  };

  /** The conversation a transcript was cleared from, reading only its start, once (0036). */
  const linkOf = async (entry: TranscriptFile): Promise<string | undefined> => {
    for (const hit of [known.get(entry.file), links.get(entry.file)]) {
      if (hit?.size === entry.size && hit.mtimeMs === entry.mtimeMs) {
        return hit.clearedFrom;
      }
    }
    try {
      const { clearedFrom } = await readHead(entry.file);
      links.set(entry.file, {
        size: entry.size,
        mtimeMs: entry.mtimeMs,
        ...(clearedFrom === undefined ? {} : { clearedFrom }),
      });
      return clearedFrom;
    } catch {
      return undefined;
    }
  };

  /** Where sessions are listed. Transcripts are read for links only if a background one is. */
  const lookup = async (listing: SessionView[], hidden: SessionView[]) => {
    const from = new Map<string, string>();
    if (anyBackground(listing) || anyBackground(hidden)) {
      for (const file of await listFiles()) {
        const left = await linkOf(file);
        if (left !== undefined) from.set(file.sessionId, left);
      }
    }
    return listedLookup(listing, hidden, from);
  };

  const entryOf = (file: Indexed, listed: Listed): HistoryEntry => {
    const lastActivityAt = file.known.lastTimestamp ?? Math.round(file.mtimeMs);
    return {
      sessionId: file.sessionId,
      folder: file.known.folder,
      ...(file.known.title === undefined ? {} : { title: file.known.title }),
      startedAt: startTime(
        file.known.firstTimestamp,
        file.birthtimeMs,
        lastActivityAt,
      ),
      lastActivityAt,
      ...listed,
    };
  };

  /**
   * Whether each folder can be used, checking the first ones first. No known folder is never
   * usable, and one that couldn't be checked in time is undefined (NFR-21).
   */
  const usableFolders = async (
    folders: (string | null)[],
  ): Promise<(folder: string | null) => boolean | undefined> => {
    const found =
      options.checker === undefined
        ? new Map<string, boolean>()
        : await runChecks(
            folders.filter((folder) => folder !== null),
            options.checker(),
            // A page starts this before it waits for it, so it must never reject.
          ).catch(() => new Map<string, boolean>());
    return (folder) => (folder === null ? false : found.get(keyOf(folder)));
  };

  /** The folders sessions started in, from an index already sorted by last activity (FR-51). */
  const foldersOf = (all: Indexed[]): HistoryFolder[] => {
    const byKey = new Map<string | null, HistoryFolder>();
    for (const { known: info, mtimeMs } of all) {
      const key = info.folder === null ? null : keyOf(info.folder);
      const folder = byKey.get(key);
      if (folder !== undefined) folder.count += 1;
      else {
        byKey.set(key, {
          path: info.folder,
          count: 1,
          lastActivityAt: info.lastTimestamp ?? Math.round(mtimeMs),
        });
      }
    }
    const unknown = byKey.get(null);
    byKey.delete(null);
    return [...byKey.values(), ...(unknown === undefined ? [] : [unknown])];
  };

  /** The chosen folder's sessions. The choice is only compared, never opened (C-27). */
  const inFolder = (all: Indexed[], choice: FolderChoice): Indexed[] => {
    if (choice === undefined) return all;
    const wanted = choice === null ? null : keyOf(choice);
    return all.filter(({ known: { folder } }) =>
      folder === null || wanted === null
        ? folder === wanted
        : keyOf(folder) === wanted,
    );
  };

  /** A folder's totals, from what's been counted of its sessions so far (FR-53). */
  const totalsOf = (
    newest: Indexed,
    files: Indexed[],
    failed: boolean,
  ): FolderTotals => {
    let firstStartedAt: number | null = null;
    let counted = 0;
    let settled = 0;
    const read: Pick<SessionView, "usage">[] = [];
    for (const file of files) {
      const { startedAt } = entryOf(file, { inList: false });
      if (
        startedAt !== null &&
        (firstStartedAt === null || startedAt < firstStartedAt)
      )
        firstStartedAt = startedAt;
      if (counts.isWhole(file)) counted += 1;
      const isSettled = counts.isSettled(file);
      if (isSettled) settled += 1;
      const usage = counts.usageOf(file);
      // A session that hasn't been read yet isn't one without usage.
      if (usage !== undefined) read.push({ usage });
      else if (isSettled) read.push({});
    }
    return {
      firstStartedAt,
      lastActivityAt: newest.known.lastTimestamp ?? Math.round(newest.mtimeMs),
      sessions: files.length,
      counted,
      state: failed ? "failed" : settled === files.length ? "done" : "counting",
      usage: usageTotals(read),
    };
  };

  return {
    /**
     * One page of History, for all folders or a chosen one, with the list of folders.
     * Transcripts with no timestamp, which have no messages, are left out and not counted. The
     * page's usage is read within the reader's budget, so it may still be counting.
     */
    async page(
      page: number,
      listing: SessionView[],
      hidden: SessionView[] = [],
      folder?: FolderChoice,
    ): Promise<HistoryPage> {
      const { answer, checks } = await inTurn(async () => {
        const all = await index();
        const folders = foldersOf(all);
        const chosen = inFolder(all, folder);
        const total = chosen.length;
        const pages = Math.max(1, Math.ceil(total / HISTORY_PAGE_SIZE));
        const at = Math.min(Math.max(0, Math.floor(page)), pages - 1);
        const slice = chosen.slice(
          at * HISTORY_PAGE_SIZE,
          (at + 1) * HISTORY_PAGE_SIZE,
        );
        const listed = await lookup(listing, hidden);
        const entries = slice.map((file) =>
          entryOf(file, listed(file.sessionId)),
        );
        // The page's own folders are checked first, in case time runs out.
        const checks = usableFolders([
          ...entries.map((entry) => entry.folder),
          ...folders.map(({ path }) => path),
        ]);

        // Branch, model, and usage, through the reader's allow-list and budget.
        const views = entries.map(
          (entry) =>
            ({
              sessionId: entry.sessionId,
              needsAttention: false,
              attentionReason: null,
              finished: true,
              statusLabel: "finished",
            }) satisfies SessionView,
        );
        // What's left of the budget goes to the chosen folder's other sessions (FR-53).
        const rest =
          folder === undefined
            ? []
            : chosen
                .filter((file) => !slice.includes(file) && counts.wants(file))
                .sort((a, b) => counts.tries(a) - counts.tries(b));
        let failed = false;
        try {
          // The page's unfinished sessions go before its whole ones, which the reader may have
          // forgotten and read again from the start.
          const order = slice
            .map((file, i) => ({ i, whole: counts.isWhole(file) }))
            .sort((a, b) => Number(a.whole) - Number(b.whole))
            .map(({ i }) => i);
          const asked = order.flatMap((i) => views[i] ?? []);
          const { sessions, readings } = await options.read(asked, {
            files: new Map(
              [...slice, ...rest].map((file) => [file.sessionId, file.file]),
            ),
            count: rest.map((file) => file.sessionId),
          });
          for (const file of [...slice, ...rest]) {
            const reading = readings.get(file.sessionId);
            if (reading !== undefined) counts.record(file, reading);
          }
          sessions.forEach((session, at) => {
            const entry = entries[order[at] ?? -1];
            if (entry === undefined || session.sessionId !== entry.sessionId)
              return;
            if (session.gitBranch !== undefined)
              entry.gitBranch = session.gitBranch;
            if (session.model !== undefined) entry.model = session.model;
            if (session.title !== undefined) entry.title = session.title;
          });
        } catch {
          // Usage stays as it was last known; the rest still shows.
          failed = true;
        }
        slice.forEach((file, i) => {
          const usage = counts.usageOf(file);
          const entry = entries[i];
          if (usage !== undefined && entry !== undefined) entry.usage = usage;
        });
        const first = folder === undefined ? undefined : chosen[0];
        const answer: HistoryPage = {
          // The index is newest first, so the first session has the list's spelling.
          ...(first === undefined ? {} : { folder: first.known.folder }),
          page: at,
          pages,
          total,
          allTotal: all.length,
          folders,
          ...(first === undefined
            ? {}
            : { totals: totalsOf(first, chosen, failed) }),
          sessions: entries,
        };
        return { answer, checks };
      });
      // Waited for outside the turn, so a stuck disk doesn't hold up the next request too.
      const usableOf = await checks;
      for (const entry of answer.sessions) {
        const usable = usableOf(entry.folder);
        if (usable !== undefined) entry.folderUsable = usable;
      }
      for (const listedFolder of answer.folders) {
        if (listedFolder.path === null) continue;
        const usable = usableOf(listedFolder.path);
        if (usable !== undefined) listedFolder.usable = usable;
      }
      return answer;
    },

    /** Every main transcript, newest changed first, for search (FR-36). */
    async files(): Promise<{ sessionId: string; file: string }[]> {
      const files = await listFiles();
      return [...files]
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .map(({ sessionId, file }) => ({ sessionId, file }));
    },

    /** Where some sessions stand beside the ones listed, for every search result (0037). */
    places(
      sessionIds: string[],
      listing: SessionView[],
      hidden: SessionView[] = [],
    ): Promise<Map<string, Listed>> {
      return inTurn(async () => {
        const listed = await lookup(listing, hidden);
        return new Map(sessionIds.map((id) => [id, listed(id)]));
      });
    },

    /** History's details for some sessions, for search results (FR-36). */
    async describe(sessionIds: string[]): Promise<Map<string, SearchDetails>> {
      const found = await inTurn(async () => {
        const wanted = new Set(sessionIds.filter(isValidSessionId));
        const found = new Map<string, SearchDetails>();
        for (const file of await listFiles()) {
          if (!wanted.has(file.sessionId)) continue;
          const info = await knownOf(file);
          if (info === null) continue;
          found.set(file.sessionId, {
            folder: info.folder,
            ...(info.title === undefined ? {} : { title: info.title }),
            lastActivityAt: info.lastTimestamp ?? Math.round(file.mtimeMs),
          });
        }
        return found;
      });
      // Outside the turn, as for a page.
      const usableOf = await usableFolders(
        [...found.values()].map(({ folder }) => folder),
      );
      for (const details of found.values()) {
        const usable = usableOf(details.folder);
        if (usable !== undefined) details.folderUsable = usable;
      }
      return found;
    },

    /** Where one conversation stands beside the sessions listed, for Resume's check (0036). */
    placeOf(sessionId: string, listing: SessionView[]): Promise<Listed> {
      return inTurn(async () => (await lookup(listing, []))(sessionId));
    },

    /** Finds a past session's folder by its ID, for Resume and Fork from History. */
    find(sessionId: string): Promise<HistoryEntry | null> {
      return inTurn(async () => {
        if (!isValidSessionId(sessionId)) return null;
        const file = (await listFiles()).find(
          (entry) => entry.sessionId === sessionId,
        );
        if (file === undefined) return null;
        const info = await knownOf(file);
        if (info === null || info.firstTimestamp === null) return null;
        return entryOf(
          { ...file, known: { ...info, firstTimestamp: info.firstTimestamp } },
          { inList: false },
        );
      });
    },
  };
}

export type History = ReturnType<typeof createHistory>;
