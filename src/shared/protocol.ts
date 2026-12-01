export interface Session {
  cwd?: string;
  kind?: string;
  startedAt?: number;
  id?: string;
  state?: string;
  pid?: number;
  status?: string;
  waitingFor?: string;
  sessionId?: string;
  name?: string;
}

/** Token counts for one group of a session's model responses (FR-23). */
export interface UsageCounts {
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
  webSearches: number;
}

/** Responses that share a model, speed, routing, and source, which price the same (FR-24). */
export interface UsageGroup extends UsageCounts {
  model: string;
  speed: string;
  geo: string;
  source: "main" | "subagent";
  /** Claude Haiku 5.5 prompts over 100,000 tokens, which cost more. */
  longContext: boolean;
}

export interface SessionUsage {
  groups: UsageGroup[];
  /** True until every transcript of the session has been read to its end. */
  counting: boolean;
  /** True when reading stopped before the end, because the transcript couldn't be read. */
  partial?: boolean;
  /** The estimated cost in US dollars of every group that could be priced (FR-24). */
  cost: number;
  /** Models whose usage couldn't be priced, so the cost leaves them out. */
  unpriced: string[];
}

export interface SessionView extends Session {
  needsAttention: boolean;
  attentionReason: string | null;
  finished: boolean;
  statusLabel: string;
  finishedAt?: number;
  gitBranch?: string;
  model?: string;
  lastActivityAt?: number;
  /**
   * The session's title from its transcript: one the user set, or else Claude Code's generated
   * one (FR-3, 0033). Held in memory only, never stored (C-7).
   */
  title?: string;
  usage?: SessionUsage;
  /** The first start time seen, which stays put when Claude Code's changes (BUG-23). */
  firstStartedAt?: number;
}

export interface FinishedSession extends SessionView {
  finishedAt: number;
}

/** A program a session started that still runs after the session has gone (FR-27). */
export interface LeftoverProgram {
  pid: number;
  name: string;
}

/** Programs still running after the dashboard stopped, deleted, or ended a session. */
export interface LeftoverOffer {
  /** The key the page sends with endLeftovers. */
  key: string;
  /** Every key the session had, to match its row. */
  keys: string[];
  /** True when the session was deleted, so its row is shown from this offer alone. */
  deleted: boolean;
  /** The session as it was when acted on, for a row that's no longer listed. */
  session: SessionView;
  /** The first programs still running, at most 50. */
  programs: LeftoverProgram[];
  /** How many programs still run in all. */
  count: number;
}

export interface Snapshot {
  sessions: SessionView[];
  error: string | null;
  warnings: string[];
  /** Why Stop, Delete, and End are turned off for every session, if they are (FR-22). */
  actionsBlocked?: string | null;
  /** Polls that have failed in a row since the last success, when any have. */
  failedPolls?: number;
  /** Increases with every snapshot the server sends, so a notification's tag is unique. */
  seq?: number;
  /** Differs on each start of the server, so notification tags stay unique across restarts. */
  runId?: string;
  /** Sessions acted on from the dashboard in the last 30 seconds, so their changes don't notify. */
  ownActions?: string[];
  /** Sessions that started or handed over to the tool, so Stop, Delete, and End aren't offered. */
  protectedSessions?: string[];
  /** Finished sessions whose folder no longer exists, so Resume isn't offered. */
  missingFolders?: string[];
  /** Programs still running after the dashboard's own Stop, Delete, End, or Force end. */
  leftovers?: LeftoverOffer[];
  /** True until a poll has succeeded, so the page doesn't call an empty list "no sessions". */
  notLoadedYet?: boolean;
  /** True on macOS and Linux, where End, Force end, and End leftover programs aren't offered (FR-46). */
  endWindowsOnly?: boolean;
}

export interface SnapshotMessage {
  type: "snapshot";
  snapshot: Snapshot;
}

/**
 * Sent after every poll, and on connecting, so the page can tell when the data is getting old
 * even though nothing changed (BUG-9). It never changes the snapshot or its sequence number.
 */
export interface HeartbeatMessage {
  type: "heartbeat";
  /** How long ago the latest successful poll started, or null if none has succeeded. */
  lastSuccessAgeMs: number | null;
}

export type ServerMessage = SnapshotMessage | HeartbeatMessage;
