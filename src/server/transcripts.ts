import { lstat, open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { estimateCost } from "../shared/prices.js";
import type {
  SessionUsage,
  SessionView,
  UsageCounts,
  UsageGroup,
} from "../shared/protocol.js";
import { cleanTitle } from "./text-checks.js";
import type { Reading } from "./usage-counts.js";

/** The most bytes read across all transcripts in one poll (NFR-11). */
export const READ_BUDGET_BYTES = 8 * 1024 * 1024;
/**
 * Reading stops for the poll once this much time has gone, so a large first read never pushes
 * a poll past FR-9's 5 seconds (NFR-11, BUG-33). It goes on from there next poll.
 */
export const READ_BUDGET_MS = 500;
/** Each read takes at most this much, so the time limit is checked often. */
export const READ_CHUNK_BYTES = 256 * 1024;

/** What one poll may still read. */
interface Budget {
  left: number;
  deadline: number;
}

/** Complete lines in a row with no usable entry before a format warning (BUG-24, BUG-26). */
export const FORMAT_RUN = 20;

/** A line longer than this is dropped, up to its end, rather than held in memory. */
const MAX_PENDING_BYTES = 8 * 1024 * 1024;

/** While a transcript is still being counted, its metadata comes from this much of its end. */
export const TAIL_BYTES = 256 * 1024;

/** The first bytes of a file, compared on each read to notice a replaced file. */
const HEAD_BYTES = 64;

/** Claude Haiku 5.5 prompts strictly over this many tokens cost more (FR-24). */
export const LONG_CONTEXT_TOKENS = 100_000;

/** The most transcripts `titles` reads in one call, so a restart's reads are spread out. */
export const TITLE_READS_PER_CALL = 8;
/** How long a session with no transcript waits before `titles` looks for it again. */
const MISSING_RECHECK_MS = 60_000;

/** Reader state for sessions not asked about for this long is dropped. */
const FORGET_AFTER_MS = 10 * 60 * 1000;

const FORMAT_CHANGED =
  "Claude Code's transcript format may have changed, so some session details are unavailable.";

const SESSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SUBAGENT_FILE = /^agent-[A-Za-z0-9_-]+\.jsonl$/;

const count = z.number().int().nonnegative().catch(0);
const text = z.string().optional().catch(undefined);

/**
 * The allow-list for transcripts: every other field in a line is discarded (C-4, C-12). The two
 * titles are the only text kept, and only from their own line types (0033).
 */
const lineSchema = z.object({
  type: text,
  customTitle: text,
  aiTitle: text,
  gitBranch: text,
  timestamp: text,
  isSidechain: z.boolean().optional().catch(undefined),
  message: z
    .object({
      id: text,
      model: text,
      usage: z
        .object({
          input_tokens: count.optional(),
          output_tokens: count.optional(),
          cache_creation_input_tokens: count.optional(),
          cache_read_input_tokens: count.optional(),
          cache_creation: z
            .object({
              ephemeral_5m_input_tokens: count.optional(),
              ephemeral_1h_input_tokens: count.optional(),
            })
            .optional()
            .catch(undefined),
          server_tool_use: z
            .object({ web_search_requests: count.optional() })
            .optional()
            .catch(undefined),
          speed: text,
          inference_geo: text,
        })
        .optional()
        .catch(undefined),
    })
    .optional()
    .catch(undefined),
});

type Line = z.infer<typeof lineSchema>;

export interface TranscriptMetadata {
  gitBranch?: string;
  model?: string;
  lastActivityAt?: number;
  /** A title the user set, or else Claude Code's generated one (0033). */
  title?: string;
}

export interface EnrichResult {
  sessions: SessionView[];
  warnings: string[];
}

/** The same, with how far each session was read, by session ID (FR-53). */
export interface CountedResult extends EnrichResult {
  readings: Map<string, Reading>;
}

/** What History asks of the reader beyond the sessions themselves (FR-53). */
export interface EnrichExtras {
  /** Where each session's transcript is, so it isn't looked for. */
  files?: ReadonlyMap<string, string>;
  /** Sessions to count with what's left of the budget, in this order, for their usage only. */
  count?: string[];
}

type Source = UsageGroup["source"];

interface Response {
  key: string;
  group: UsageGroup;
}

/** What has been learned from a transcript's text so far. */
export interface TextState {
  source: Source;
  branch?: string;
  model?: string;
  lastActivityAt?: number;
  /** The newest title the user set, from a `custom-title` line (0033). */
  customTitle?: string;
  /** The newest title Claude Code generated, from an `ai-title` line (0033). */
  aiTitle?: string;
  /** Usage per response ID, from the latest line for that ID, so repeats count once. */
  responses: Map<string, Response>;
  unnamed: number;
  badRun: number;
  formatChanged: boolean;
}

export function createTextState(source: Source = "main"): TextState {
  return {
    source,
    responses: new Map(),
    unnamed: 0,
    badRun: 0,
    formatChanged: false,
  };
}

export function isValidSessionId(value: string): boolean {
  return SESSION_ID.test(value);
}

export function claudeProjectsDirectory(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  return join(env.CLAUDE_CONFIG_DIR ?? join(home, ".claude"), "projects");
}

function parse(line: string): Line | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const result = lineSchema.safeParse(value);
  return result.success ? result.data : null;
}

function validTime(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : time;
}

function isPlaceholderModel(model: string): boolean {
  return model.startsWith("<");
}

function groupKey(group: UsageGroup): string {
  return [
    group.model,
    group.speed,
    group.geo,
    group.source,
    group.longContext ? "long" : "short",
  ].join("\u0000");
}

function recordUsage(state: TextState, line: Line): void {
  const message = line.message;
  const usage = message?.usage;
  const model = message?.model;
  if (!usage || !model || isPlaceholderModel(model)) return;

  const totalWrite = usage.cache_creation_input_tokens ?? 0;
  const write1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const write5m =
    usage.cache_creation?.ephemeral_5m_input_tokens ??
    Math.max(0, totalWrite - write1h);
  const input = usage.input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const prompt = input + cacheRead + write5m + write1h;

  const group: UsageGroup = {
    model,
    speed: usage.speed ?? "standard",
    geo: usage.inference_geo ?? "global",
    source:
      state.source === "subagent" || line.isSidechain ? "subagent" : "main",
    longContext:
      model.startsWith("claude-haiku-5-5") && prompt > LONG_CONTEXT_TOKENS,
    input,
    output: usage.output_tokens ?? 0,
    cacheWrite5m: write5m,
    cacheWrite1h: write1h,
    cacheRead,
    webSearches: usage.server_tool_use?.web_search_requests ?? 0,
  };
  const id = message.id ?? `unnamed-${(state.unnamed += 1)}`;
  state.responses.set(id, { key: groupKey(group), group });
}

/** The newest line containing `marker` that yields a value, searching backwards. */
function newest<T>(
  lines: string[],
  marker: string,
  pick: (line: Line) => T | undefined,
): T | undefined {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (!line?.includes(marker)) continue;
    const parsed = parse(line);
    if (!parsed) continue;
    const value = pick(parsed);
    if (value !== undefined) return value;
  }
  return undefined;
}

function noteBad(state: TextState): void {
  state.badRun += 1;
  if (state.badRun >= FORMAT_RUN) state.formatChanged = true;
}

/**
 * Takes complete transcript lines. Only lines with usage are parsed in full; the
 * metadata comes from the newest line holding each field (NFR-11).
 */
export function consumeLines(state: TextState, chunk: string): void {
  const lines = chunk.split("\n").map((line) => line.replace(/\r$/, ""));

  for (const line of lines) {
    if (!line) continue;
    if (!(line.startsWith("{") && line.endsWith("}"))) {
      noteBad(state);
      continue;
    }
    if (line.includes('"usage"')) {
      const parsed = parse(line);
      // Only assistant lines are judged: other line types, such as attachments, can
      // mention usage without being a model response.
      if (line.includes('"type":"assistant"')) {
        if (
          parsed?.message !== undefined &&
          validTime(parsed.timestamp) !== undefined
        ) {
          state.badRun = 0;
        } else {
          noteBad(state);
        }
      }
      if (parsed) recordUsage(state, parsed);
      continue;
    }
    if (line.includes('"type":"assistant"') && !line.includes('"message"')) {
      noteBad(state);
    }
  }

  const time = newest(lines, '"timestamp"', (line) =>
    validTime(line.timestamp),
  );
  if (time !== undefined) state.lastActivityAt = time;

  // An empty branch is skipped; HEAD counts as the newest value and is hidden later.
  const branch = newest(lines, '"gitBranch"', (line) =>
    line.gitBranch ? line.gitBranch : undefined,
  );
  if (branch !== undefined) state.branch = branch;

  const model = newest(lines, '"model"', (line) => {
    const value = line.message?.model;
    return value && !isPlaceholderModel(value) ? value : undefined;
  });
  if (model !== undefined) state.model = model;

  noteTitles(state, lines);
}

/** The markers of the two title line types, as Claude Code writes them. */
const CUSTOM_TITLE = '"type":"custom-title"';
const AI_TITLE = '"type":"ai-title"';

/** Keeps the newest of each title in `lines`, cleaned for showing (0033). */
function noteTitles(
  state: { customTitle?: string; aiTitle?: string },
  lines: string[],
): void {
  const custom = newest(lines, CUSTOM_TITLE, (line) =>
    line.type === "custom-title" ? cleanTitle(line.customTitle) : undefined,
  );
  if (custom !== undefined) state.customTitle = custom;
  const ai = newest(lines, AI_TITLE, (line) =>
    line.type === "ai-title" ? cleanTitle(line.aiTitle) : undefined,
  );
  if (ai !== undefined) state.aiTitle = ai;
}

/** A title the user set wins over a generated one (0033). */
function titleOf(state: {
  customTitle?: string | undefined;
  aiTitle?: string | undefined;
}): string | undefined {
  return state.customTitle ?? state.aiTitle;
}

/** The first tail read for a title; the longer one is tried only if it isn't there. */
export const SHORT_TITLE_TAIL_BYTES = 16 * 1024;

/**
 * The title from a transcript's end, reading its last 16 KB and then, unless a title the user set
 * is there, its last 256 KB. Claude Code writes the title lines again as a session goes on, so
 * the newest are near the end; a title the user set only further back than 256 KB is missed.
 * Nothing else is kept (C-4, 0033).
 */
export async function readTitle(
  file: string,
  size: number,
  read: (
    file: string,
    position: number,
    length: number,
  ) => Promise<Buffer> = readBytes,
): Promise<string | undefined> {
  for (const tail of [SHORT_TITLE_TAIL_BYTES, TAIL_BYTES]) {
    const length = Math.min(size, tail);
    const bytes = await read(file, size - length, length);
    const lines = bytes
      .toString("utf8")
      .split("\n")
      .map((line) => line.replace(/\r$/, ""));
    // The first line is usually cut off, so it's left out.
    if (length < size) lines.shift();
    const found: { customTitle?: string; aiTitle?: string } = {};
    noteTitles(found, lines);
    // Only a title the user set settles it early: a generated one at the end mustn't hide
    // an older one the user set further back (review of #116).
    if (
      found.customTitle !== undefined ||
      length === size ||
      tail === TAIL_BYTES
    ) {
      return titleOf(found);
    }
  }
  return undefined;
}

export function metadataOf(state: TextState): TranscriptMetadata {
  const metadata: TranscriptMetadata = {};
  // The CLI writes HEAD when a session has no branch to report, such as one started
  // outside a repository, so the value doesn't identify a branch.
  if (state.branch !== undefined && state.branch !== "HEAD") {
    metadata.gitBranch = state.branch;
  }
  if (state.model !== undefined) metadata.model = state.model;
  if (state.lastActivityAt !== undefined) {
    metadata.lastActivityAt = state.lastActivityAt;
  }
  const title = titleOf(state);
  if (title !== undefined) metadata.title = title;
  return metadata;
}

const COUNT_FIELDS: (keyof UsageCounts)[] = [
  "input",
  "output",
  "cacheWrite5m",
  "cacheWrite1h",
  "cacheRead",
  "webSearches",
];

/** Adds up each state's responses into one usage group per model, speed, routing, and source. */
export function summarizeUsage(states: TextState[]): UsageGroup[] {
  const groups = new Map<string, UsageGroup>();
  for (const state of states) {
    for (const { key, group } of state.responses.values()) {
      const total = groups.get(key);
      if (!total) {
        groups.set(key, { ...group });
        continue;
      }
      for (const field of COUNT_FIELDS) total[field] += group[field];
    }
  }
  return [...groups.values()];
}

interface FileState {
  file: string;
  offset: number;
  pending: Buffer;
  /** True after an overlong line was dropped, until the next newline. */
  skipping: boolean;
  size: number;
  mtimeMs: number;
  head: Buffer;
  text: TextState;
}

interface TailMetadata {
  size: number;
  mtimeMs: number;
  metadata: TranscriptMetadata;
}

interface SessionState {
  main: FileState;
  /** Metadata from the end of the main transcript, used until it's fully read. */
  tail?: TailMetadata | undefined;
  subagentDir?: { path: string; mtimeMs: number } | undefined;
  subagents: Map<string, FileState>;
  lastAsked: number;
}

function newFile(file: string, source: Source): FileState {
  return {
    file,
    offset: 0,
    pending: Buffer.alloc(0),
    skipping: false,
    size: 0,
    mtimeMs: 0,
    head: Buffer.alloc(0),
    text: createTextState(source),
  };
}

function restart(state: FileState): void {
  Object.assign(state, newFile(state.file, state.text.source));
}

async function readBytes(
  file: string,
  position: number,
  length: number,
): Promise<Buffer> {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** The file name is built from a validated ID, and links are never followed. */
async function statFile(file: string) {
  try {
    const stats = await lstat(file);
    return stats.isFile() ? stats : null;
  } catch {
    return null;
  }
}

/** Whether a session has a transcript, which Resume needs. Links aren't followed. */
export async function transcriptExists(
  sessionId: string,
  root: string = claudeProjectsDirectory(),
): Promise<boolean> {
  if (!isValidSessionId(sessionId)) return false;
  try {
    const projects = await readdir(root, { withFileTypes: true });
    for (const project of projects) {
      if (!project.isDirectory()) continue;
      if (await statFile(join(root, project.name, `${sessionId}.jsonl`))) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function createTranscriptReader(
  root: string = claudeProjectsDirectory(),
  options: {
    budgetBytes?: number;
    budgetMs?: number;
    now?: () => number;
    /** A clock that never goes back, for the time limit. */
    clock?: () => number;
  } = {},
) {
  const budgetBytes = options.budgetBytes ?? READ_BUDGET_BYTES;
  const budgetMs = options.budgetMs ?? READ_BUDGET_MS;
  const now = options.now ?? Date.now;
  const clock = options.clock ?? (() => performance.now());
  const timeLeft = (budget: Budget) => clock() < budget.deadline;
  const sessions = new Map<string, SessionState>();
  const internals = { readBytes };

  const locate = async (sessionId: string) => {
    const name = `${sessionId}.jsonl`;
    const projects = await readdir(root, { withFileTypes: true });
    for (const project of projects) {
      if (!project.isDirectory()) continue;
      const file = join(root, project.name, name);
      if (await statFile(file)) return file;
    }
    return null;
  };

  /** Reads the next piece of one file within the budget; false if the file has gone. */
  const readPiece = async (
    state: FileState,
    budget: Budget,
  ): Promise<boolean> => {
    const stats = await statFile(state.file);
    if (!stats) return false;

    const unchanged =
      stats.size === state.size &&
      stats.mtimeMs === state.mtimeMs &&
      state.offset === stats.size;
    if (unchanged) return true;

    if (state.offset > 0) {
      let replaced = stats.size < state.offset;
      if (!replaced && state.head.length > 0) {
        const head = await internals.readBytes(
          state.file,
          0,
          state.head.length,
        );
        replaced = !head.equals(state.head);
      }
      if (replaced) restart(state);
    }

    state.size = stats.size;
    state.mtimeMs = stats.mtimeMs;
    const length = Math.min(
      stats.size - state.offset,
      budget.left,
      READ_CHUNK_BYTES,
    );
    if (length <= 0 || !timeLeft(budget)) return true;

    const bytes = await internals.readBytes(state.file, state.offset, length);
    budget.left -= bytes.length;
    const start = state.offset;
    state.offset += bytes.length;
    if (state.head.length < HEAD_BYTES && start < HEAD_BYTES) {
      state.head = Buffer.concat([state.head, bytes]).subarray(0, HEAD_BYTES);
      state.head = Buffer.from(state.head);
    }

    let data = bytes;
    if (state.skipping) {
      const next = data.indexOf(0x0a);
      if (next === -1) return true;
      state.skipping = false;
      data = data.subarray(next + 1);
    }

    // Lines are split as bytes, so a character cut across two reads is decoded whole.
    const combined = Buffer.concat([state.pending, data]);
    const end = combined.lastIndexOf(0x0a);
    if (end === -1) {
      state.pending = combined;
    } else {
      consumeLines(state.text, combined.subarray(0, end).toString("utf8"));
      state.pending = Buffer.from(combined.subarray(end + 1));
    }
    if (state.pending.length > MAX_PENDING_BYTES) {
      state.pending = Buffer.alloc(0);
      state.skipping = true;
      noteBad(state.text);
    }
    return true;
  };

  /** A real folder, not a link or junction, or null. */
  const statFolder = async (path: string) => {
    try {
      const stats = await lstat(path);
      return stats.isDirectory() && !stats.isSymbolicLink() ? stats : null;
    } catch {
      return null;
    }
  };

  const refreshSubagents = async (session: SessionState, sessionId: string) => {
    const sessionFolder = join(dirname(session.main.file), sessionId);
    const path = join(sessionFolder, "subagents");
    const stats = (await statFolder(sessionFolder))
      ? await statFolder(path)
      : null;
    if (!stats) {
      // Files already tracked are dropped too, so nothing is read through a new link.
      session.subagentDir = undefined;
      session.subagents.clear();
      return;
    }
    if (
      session.subagentDir?.path === path &&
      session.subagentDir.mtimeMs === stats.mtimeMs
    ) {
      return;
    }
    // Remembered only once the listing succeeds, so a failed listing is retried.
    const entries = await readdir(path, { withFileTypes: true });
    session.subagentDir = { path, mtimeMs: stats.mtimeMs };
    for (const entry of entries) {
      if (!entry.isFile() || !SUBAGENT_FILE.test(entry.name)) continue;
      const file = join(path, entry.name);
      if (!session.subagents.has(file)) {
        session.subagents.set(file, newFile(file, "subagent"));
      }
    }
  };

  /**
   * The main transcript's metadata. While it's still being counted, the lines read so far
   * are old, so the metadata comes from its last 256 KB instead.
   */
  const currentMetadata = async (
    session: SessionState,
  ): Promise<TranscriptMetadata> => {
    const main = session.main;
    if (main.offset >= main.size) {
      session.tail = undefined;
      return metadataOf(main.text);
    }
    const cached = session.tail;
    if (cached?.size === main.size && cached.mtimeMs === main.mtimeMs) {
      return { ...cached.metadata };
    }
    const length = Math.min(main.size, TAIL_BYTES);
    const bytes = await internals.readBytes(
      main.file,
      main.size - length,
      length,
    );
    const end = bytes.lastIndexOf(0x0a);
    let text = end === -1 ? "" : bytes.subarray(0, end).toString("utf8");
    // The first line is usually cut off, so it's left out.
    if (length < main.size) text = text.slice(text.indexOf("\n") + 1);
    const state = createTextState();
    consumeLines(state, text);
    // A field missing from the end falls back to what's been read so far.
    const metadata = { ...metadataOf(main.text), ...metadataOf(state) };
    // HEAD at the end means no branch now, so an older branch mustn't show instead.
    if (state.branch === "HEAD") delete metadata.gitBranch;
    // Each title falls back on its own, so an older title the user set still wins (0033).
    const title = titleOf({
      customTitle: state.customTitle ?? main.text.customTitle,
      aiTitle: state.aiTitle ?? main.text.aiTitle,
    });
    if (title === undefined) delete metadata.title;
    else metadata.title = title;
    session.tail = { size: main.size, mtimeMs: main.mtimeMs, metadata };
    return { ...metadata };
  };

  /** Reads new bytes of one file, piece by piece, while the budget lasts. */
  const readFile = async (
    state: FileState,
    budget: Budget,
  ): Promise<boolean> => {
    for (;;) {
      const before = state.offset;
      if (!(await readPiece(state, budget))) return false;
      const more =
        state.offset > before &&
        state.offset < state.size &&
        budget.left > 0 &&
        timeLeft(budget);
      if (!more) return true;
    }
  };

  const read = async (
    sessionId: string,
    budget: Budget,
    where: { file?: string | undefined; usageOnly?: boolean } = {},
  ): Promise<{
    metadata: TranscriptMetadata;
    usage: SessionUsage;
    formatChanged: boolean;
    reading: Reading;
  } | null> => {
    let failed = false;
    try {
      let session = sessions.get(sessionId);
      // The session's transcript is another file now, so what was read of the old one goes.
      if (where.file !== undefined && session?.main.file !== where.file) {
        sessions.delete(sessionId);
        session = undefined;
      }
      if (session && !(await statFile(session.main.file))) {
        sessions.delete(sessionId);
        session = undefined;
      }
      if (!session) {
        const file = where.file ?? (await locate(sessionId));
        if (!file) return null;
        session = {
          main: newFile(file, "main"),
          subagents: new Map(),
          lastAsked: now(),
        };
        sessions.set(sessionId, session);
      }
      session.lastAsked = now();

      if (!(await readFile(session.main, budget))) {
        sessions.delete(sessionId);
        return null;
      }
      await refreshSubagents(session, sessionId).catch(() => undefined);
      for (const [file, state] of session.subagents) {
        let present: boolean;
        try {
          present = await readFile(state, budget);
        } catch {
          // A locked file is read again next poll; only a file that's gone is dropped.
          present = (await statFile(file)) !== null;
          failed ||= present;
        }
        if (!present) session.subagents.delete(file);
      }

      const hadRoom = budget.left > 0 && timeLeft(budget);
      const files = [session.main, ...session.subagents.values()];
      const groups = summarizeUsage(files.map((file) => file.text));
      const counting = files.some((file) => file.offset < file.size);
      const metadata =
        where.usageOnly === true ? {} : await currentMetadata(session);
      // Without this, an idle session whose newest line can't be read would look newly
      // blocked, because Stale depends on knowing its last activity.
      metadata.lastActivityAt ??= Math.floor(session.main.mtimeMs);
      return {
        metadata,
        usage: {
          groups,
          counting,
          ...estimateCost(groups),
        },
        formatChanged: session.main.text.formatChanged,
        reading: {
          bytes: files.reduce((sum, file) => sum + file.offset, 0),
          stuck: (failed || counting) && hadRoom,
          failed,
        },
      };
    } catch {
      return null;
    }
  };

  /**
   * Titles found by `titles`, by session, read again only when the file changes. A session with
   * no transcript is remembered as `file: null`, and looked for again after a minute.
   */
  type TitleEntry =
    | { file: string; size: number; mtimeMs: number; title: string | undefined }
    | { file: null; checkedAt: number };
  let titleCache = new Map<string, TitleEntry>();

  return {
    internals,
    /**
     * The titles of sessions the reader doesn't otherwise read, such as finished sessions after
     * a restart, from the end of each main transcript (0033). Sessions with no title, or no
     * transcript, are left out. At most `TITLE_READS_PER_CALL` transcripts are read each call,
     * so a restart with many finished sessions spreads the reads over a few polls (NFR-11).
     * Only the sessions asked about this time stay cached.
     */
    async titles(sessionIds: string[]): Promise<Map<string, string>> {
      const found = new Map<string, string>();
      const next = new Map<string, TitleEntry>();
      let reads = 0;
      for (const sessionId of new Set(sessionIds)) {
        if (!isValidSessionId(sessionId)) continue;
        const cached = titleCache.get(sessionId);
        try {
          if (
            cached?.file === null &&
            now() - cached.checkedAt < MISSING_RECHECK_MS
          ) {
            next.set(sessionId, cached);
            continue;
          }
          let file = cached?.file ?? null;
          let stats = file === null ? null : await statFile(file);
          if (!stats) {
            file = await locate(sessionId);
            stats = file === null ? null : await statFile(file);
          }
          if (file === null || !stats) {
            next.set(sessionId, { file: null, checkedAt: now() });
            continue;
          }
          let entry: TitleEntry;
          if (
            cached?.file === file &&
            cached.size === stats.size &&
            cached.mtimeMs === stats.mtimeMs
          ) {
            entry = cached;
          } else if (reads < TITLE_READS_PER_CALL) {
            reads += 1;
            entry = {
              file,
              size: stats.size,
              mtimeMs: stats.mtimeMs,
              title: await readTitle(file, stats.size, internals.readBytes),
            };
          } else {
            // Read on a later call; an older title stays shown meanwhile.
            if (cached !== undefined) next.set(sessionId, cached);
            if (
              cached !== undefined &&
              cached.file !== null &&
              cached.title !== undefined
            ) {
              found.set(sessionId, cached.title);
            }
            continue;
          }
          next.set(sessionId, entry);
          if (entry.file !== null && entry.title !== undefined) {
            found.set(sessionId, entry.title);
          }
        } catch {
          // A file that can't be read now is tried again next time.
          if (cached !== undefined) next.set(sessionId, cached);
        }
      }
      titleCache = next;
      return found;
    },
    /** Drops what's held for a session, once it's no longer read (FR-26). */
    forget(sessionId: string): void {
      sessions.delete(sessionId);
    },
    async enrich(
      current: SessionView[],
      extras: EnrichExtras = {},
    ): Promise<CountedResult> {
      const budget: Budget = {
        left: budgetBytes,
        deadline: clock() + budgetMs,
      };
      let formatChanged = false;
      const results = new Map<SessionView, SessionView>();
      const readings = new Map<string, Reading>();

      // Newest sessions first, so they're counted first when the budget runs out.
      const order = [...current].sort(
        (a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0),
      );
      for (const session of order) {
        const { sessionId } = session;
        if (sessionId === undefined || !isValidSessionId(sessionId)) continue;
        const found = await read(sessionId, budget, {
          file: extras.files?.get(sessionId),
        });
        if (!found) {
          readings.set(sessionId, { bytes: 0, stuck: true, failed: true });
          continue;
        }
        readings.set(sessionId, { ...found.reading, usage: found.usage });
        if (found.formatChanged) formatChanged = true;
        results.set(session, {
          ...session,
          ...found.metadata,
          usage: found.usage,
        });
      }

      let first = true;
      for (const sessionId of extras.count ?? []) {
        const spent = budget.left <= 0 || !timeLeft(budget);
        if (spent && !first) break;
        first = false;
        // With nothing left for the first, it still gets one piece, so the count moves on.
        const found = await read(
          sessionId,
          spent ? { left: READ_CHUNK_BYTES, deadline: Infinity } : budget,
          { file: extras.files?.get(sessionId), usageOnly: true },
        );
        readings.set(
          sessionId,
          found
            ? { ...found.reading, usage: found.usage }
            : { bytes: 0, stuck: true, failed: true },
        );
      }

      const cutoff = now() - FORGET_AFTER_MS;
      for (const [id, state] of sessions) {
        if (state.lastAsked < cutoff) sessions.delete(id);
      }

      return {
        sessions: current.map((session) => results.get(session) ?? session),
        warnings: formatChanged ? [FORMAT_CHANGED] : [],
        readings,
      };
    },
  };
}
