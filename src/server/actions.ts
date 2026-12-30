import { isAtRest } from "../shared/send.js";
import type { SessionView } from "../shared/protocol.js";
import type { LeftoverRecord } from "./leftovers-helper.js";
import type { FolderListing } from "./folder-picker.js";
import type { FolderChoice, HistoryPage, Listed } from "./history.js";
import type {
  ForkRequest,
  ForkTarget,
  SendRequest,
  SendTarget,
  StartRequest,
} from "./start.js";
import { canSendTo } from "../shared/send.js";
import { PROTECTED_MESSAGE as PROTECTED } from "./protect.js";
import { isValidSessionId } from "./transcripts.js";

/** The latest successful listing must be at most this old for a destructive action (C-9). */
export const FRESHNESS_MS = 10_000;
/** Force end is accepted only within this time of a normal close of the same process (NFR-10). */
export const FORCE_END_WINDOW_MS = 2 * 60_000;
/** Resume from History waits this long after a session's last activity (C-9). */
export const RECENT_ACTIVITY_MS = 60_000;
/** How long the user's own action suppresses notifications for that session. */
export const OWN_ACTION_MS = 30_000;

export const ACTION_NAMES = [
  "open",
  "resume",
  "stop",
  "delete",
  "end",
  "forceEnd",
  "endLeftovers",
] as const;
export type ActionName = (typeof ACTION_NAMES)[number];

/** An action on a session the tool already knows. */
export interface SessionActionRequest {
  action: ActionName;
  key: string;
}

/** Lists a local folder's subfolders for the New session form (FR-32). */
export interface ListFoldersRequest {
  action: "listFolders";
  folder?: string | undefined;
}

/** One page of History (FR-35). */
export interface HistoryRequest {
  action: "history";
  page?: number | undefined;
  /** Only this folder's sessions: null for no known folder, left out for all (FR-51). */
  folder?: FolderChoice;
}

/** Every request the action route takes, one shape per action (NFR-14). */
export type ActionRequest =
  | SessionActionRequest
  | StartRequest
  | ForkRequest
  | SendRequest
  | ListFoldersRequest
  | HistoryRequest;

export type ActionOutcome =
  | "started"
  | "succeeded"
  | "failed"
  | "kept"
  | "not-closed"
  | "refused"
  | "unavailable"
  | "unknown";

export interface CloseRecord {
  pid: number;
  processStartMs: number;
}

export interface ActionResult {
  outcome: ActionOutcome;
  /** In the tool's own words, never raw command output (FR-18). */
  message: string;
  /** Set by End when a normal close was sent, so Force end can follow it. */
  closeRecord?: CloseRecord;
  /**
   * The session's programs, recorded by End or Force end before the signal: null when
   * recording was tried and failed, absent when it wasn't tried. Never sent to the page.
   */
  leftovers?: LeftoverRecord | null;
  /** A folder listing, for listFolders only. */
  folder?: string;
  folders?: string[];
  truncated?: boolean;
  drives?: string[];
  /** A page of History, for history only. */
  history?: HistoryPage;
  /** For Send: the short ID of a new session Claude Code started instead (FR-37). */
  newSessionId?: string;
}

/** Recording and ending the programs a session leaves running (FR-27). */
export interface LeftoverHooks {
  /**
   * Records a session's programs before Stop or Delete: null when it failed, undefined when the
   * session has no process to record.
   */
  record: (session: SessionView) => Promise<LeftoverRecord | null | undefined>;
  hold: (
    session: SessionView,
    action: "stop" | "delete" | "end" | "forceEnd",
    record: LeftoverRecord | null | undefined,
    result: ActionResult,
  ) => void;
  find: (
    key: string,
  ) => { view: SessionView; sessionGone: boolean } | undefined;
  end: (key: string) => Promise<ActionResult>;
}

export interface ListingState {
  sessions: SessionView[];
  /**
   * Sessions Claude Code still lists that the main list no longer shows, because they finished
   * over 24 hours ago. Only History, search, and Open use them (0035).
   */
  hidden?: SessionView[];
  /** When the latest successful poll started, so its listing is at least this recent. */
  lastSuccessAt: number | null;
  lastPollFailed: boolean;
}

type Executor = (session: SessionView) => Promise<ActionResult>;
export interface ActionExecutors {
  open?: Executor;
  resume?: Executor;
  stop?: Executor;
  delete?: Executor;
  end?: Executor;
  forceEnd?: (
    session: SessionView,
    record: CloseRecord,
  ) => Promise<ActionResult>;
}

export interface ActionTrackerOptions {
  listing: () => ListingState;
  /** A fresh `claude agents` listing, taken just before a destructive action or Resume. */
  freshListing: () => Promise<SessionView[]>;
  executors: ActionExecutors;
  /**
   * True, or a refusal message, for a session that started or handed over to the tool (FR-22).
   */
  isProtected: (session: SessionView) => boolean | string;
  leftovers?: LeftoverHooks;
  /** Starts a new session (FR-32). */
  start?: (request: StartRequest) => Promise<ActionResult>;
  /** Lists a folder for Browse (FR-32). */
  listFolders?: (folder: string | undefined) => Promise<FolderListing>;
  /** Reads a page of History (FR-35). */
  history?: (
    page: number,
    listing: SessionView[],
    hidden: SessionView[],
    folder: FolderChoice,
  ) => Promise<HistoryPage>;
  /** Sends a message to a session that isn't running (FR-37). */
  send?: (request: SendRequest, target: SendTarget) => Promise<ActionResult>;
  /** Send's own checks, run before its fresh listing (L-1). */
  checkSend?: (message: string, folder: string) => Promise<ActionResult | null>;
  /** Forks a session into a new one (FR-33). */
  fork?: (request: ForkRequest, target: ForkTarget) => Promise<ActionResult>;
  /**
   * A past session's folder from History, for Fork and Resume of a session Claude Code no longer
   * lists. Null if it's not on disk or its folder can't be used.
   */
  historyFolder?: (sessionId: string) => Promise<string | null>;
  /** Whether a session's saved conversation is on disk, checked before a fork (FR-33). */
  transcriptExists?: (sessionId: string) => Promise<boolean>;
  /**
   * Where a conversation stands beside the sessions in this listing: whether a background session
   * left it with `/clear`, or continues it under another ID (0036).
   */
  placeOf: (sessionId: string, listing: SessionView[]) => Promise<Listed>;
  /** When a past session's transcript last had a timestamped line, for Resume from History. */
  lastActivity?: (sessionId: string) => Promise<number | null>;
  now?: () => number;
}

const SHORT_ID = /^[0-9a-f]{8}$/;
const DESTRUCTIVE = new Set<ActionName>(["stop", "delete", "end", "forceEnd"]);
const NEEDS_FRESH = new Set<ActionName>([
  "stop",
  "delete",
  "end",
  "forceEnd",
  "resume",
]);

/** Added to an action's result when its programs couldn't be recorded (0020). */
export const NOT_RECORDED =
  "Leftover programs can't be checked for this session.";

const refused = (message: string): ActionResult => ({
  outcome: "refused",
  message,
});

function findSession(
  sessions: SessionView[],
  key: string,
): SessionView | undefined {
  return SHORT_ID.test(key)
    ? sessions.find((session) => session.id === key)
    : sessions.find((session) => session.sessionId === key);
}

/** Whether a session's current kind and state still allow the action. */
function permits(action: ActionName, session: SessionView): boolean {
  switch (action) {
    case "open":
      return session.id !== undefined;
    case "resume":
      return (
        session.kind === "interactive" &&
        session.finished &&
        session.sessionId !== undefined
      );
    case "stop":
    case "delete":
      return session.kind === "background" && session.id !== undefined;
    case "end":
    case "forceEnd":
      return (
        session.kind === "interactive" &&
        session.pid !== undefined &&
        !session.finished
      );
    case "endLeftovers":
      // Checked against the leftover record instead, since the session may not be listed.
      return false;
  }
}

/** The same session, process, and kind as when the user asked. Status may have changed. */
function sameSession(original: SessionView, fresh: SessionView): boolean {
  return (
    fresh.kind === original.kind &&
    fresh.sessionId === original.sessionId &&
    fresh.id === original.id &&
    fresh.pid === original.pid
  );
}

function protectedMessage(value: boolean | string): string | null {
  if (typeof value === "string") return value === "" ? PROTECTED : value;
  return value ? PROTECTED : null;
}

/** Whether the listing is too old, or never loaded, to say what's running (C-9). */
export function isListingStale(
  state: Pick<ListingState, "lastPollFailed" | "lastSuccessAt">,
  now: number = Date.now(),
): boolean {
  return (
    state.lastPollFailed ||
    state.lastSuccessAt === null ||
    now - state.lastSuccessAt > FRESHNESS_MS
  );
}

export function createActionTracker(options: ActionTrackerOptions) {
  const now = options.now ?? Date.now;
  const locks = new Set<string>();
  const closeRecords = new Map<string, CloseRecord & { at: number }>();
  const ownActions = new Map<string, number>();

  const isStale = (state: ListingState) => isListingStale(state, now());
  const STALE = "The session list is out of date. Try again when it refreshes.";
  const STILL_RUNNING =
    "The session is still running, so its programs aren't leftovers yet.";

  /**
   * Ends the programs the server recorded for a session. The page names only the session, and
   * the program list comes from the server's own record (NFR-13).
   */
  const endLeftovers = async (key: string): Promise<ActionResult> => {
    const hooks = options.leftovers;
    if (hooks === undefined)
      return { outcome: "unavailable", message: "Not available yet." };
    const held = hooks.find(key);
    if (held === undefined)
      return refused("No leftover programs are recorded for this session.");
    const state = options.listing();
    const listed = findSession(state.sessions, key);
    const protection = protectedMessage(
      options.isProtected(listed ?? held.view),
    );
    if (protection !== null) return refused(protection);
    if (isStale(state)) return refused(STALE);
    if (!held.sessionGone || listed?.pid !== undefined) {
      return refused(STILL_RUNNING);
    }

    const lockKey = held.view.id ?? held.view.sessionId ?? key;
    if (locks.has(lockKey))
      return refused("Another action on this session is still running.");
    locks.add(lockKey);
    try {
      let fresh: SessionView[];
      try {
        fresh = await options.freshListing();
      } catch {
        return {
          outcome: "unknown",
          message: "Couldn't check the session's current state.",
        };
      }
      // A session still listed must be the same one, with no process (C-9).
      const match = findSession(fresh, key);
      if (match !== undefined) {
        if (match.pid !== undefined) return refused(STILL_RUNNING);
        if (
          held.view.sessionId !== undefined &&
          match.sessionId !== held.view.sessionId
        ) {
          return refused("The session has changed. Check it and try again.");
        }
        const again = protectedMessage(options.isProtected(match));
        if (again !== null) return refused(again);
      }
      return await hooks.end(key);
    } finally {
      locks.delete(lockKey);
    }
  };

  /** Only one Start runs at a time, through its 10-second watch (NFR-14). */
  const START_LOCK = "start";
  const startSession = async (request: StartRequest): Promise<ActionResult> => {
    if (options.start === undefined) {
      return { outcome: "unavailable", message: "Not available yet." };
    }
    if (locks.has(START_LOCK)) {
      return refused("Another session is still starting. Wait for its result.");
    }
    locks.add(START_LOCK);
    try {
      return await options.start(request);
    } finally {
      locks.delete(START_LOCK);
    }
  };

  /**
   * Forks a session (FR-33). The page names only the session; its ID and folder come from the
   * listing or History. One Fork runs per session at a time, locked on its session ID.
   */
  const forkSession = async (request: ForkRequest): Promise<ActionResult> => {
    const { fork } = options;
    if (fork === undefined) {
      return { outcome: "unavailable", message: "Not available yet." };
    }
    const { key } = request;
    if (!SHORT_ID.test(key) && !isValidSessionId(key)) {
      return refused("Unknown session.");
    }
    const listed = findSession(options.listing().sessions, key);
    let target: ForkTarget | null = null;
    if (listed !== undefined) {
      if (listed.sessionId !== undefined && listed.cwd !== undefined) {
        target = { sessionId: listed.sessionId, folder: listed.cwd };
      }
    } else if (isValidSessionId(key) && options.historyFolder !== undefined) {
      const folder = await options.historyFolder(key);
      if (folder !== null) target = { sessionId: key, folder };
    }
    if (target === null) {
      return refused("That session can't be forked from here.");
    }
    if (
      options.transcriptExists !== undefined &&
      !(await options.transcriptExists(target.sessionId))
    ) {
      return refused("That session has no saved conversation to fork.");
    }
    const lockKey = `fork:${target.sessionId}`;
    if (locks.has(lockKey)) {
      return refused("This session is already being forked.");
    }
    locks.add(lockKey);
    try {
      return await fork(request, target);
    } finally {
      locks.delete(lockKey);
    }
  };

  /**
   * Sends a message to a background session that isn't running (FR-37, NFR-17). It shares the
   * per-session lock with Open, Resume, Stop, Delete, and End, refuses the protected session,
   * and sends only after a fresh listing shows the same session still able to take it.
   */
  const sendMessage = async (request: SendRequest): Promise<ActionResult> => {
    const { send } = options;
    if (send === undefined) {
      return { outcome: "unavailable", message: "Not available yet." };
    }
    const { key } = request;
    if (!SHORT_ID.test(key) && !isValidSessionId(key)) {
      return refused("Unknown session.");
    }
    const state = options.listing();
    const session = findSession(state.sessions, key);
    if (session === undefined) return refused("That session isn't listed.");
    if (!canSendTo(session)) {
      return refused(
        "A message can only go to a background session that isn't running.",
      );
    }
    const protection = protectedMessage(options.isProtected(session));
    if (protection !== null) return refused(protection);
    if (isStale(state)) return refused(STALE);
    const lockKey = session.id ?? session.sessionId ?? key;
    if (locks.has(lockKey)) {
      return refused("Another action on this session is still running.");
    }
    locks.add(lockKey);
    try {
      // The message and folder first, so the fresh listing comes right before the send (L-1).
      const problem = await options.checkSend?.(
        request.message,
        session.cwd ?? "",
      );
      if (problem !== undefined && problem !== null) return problem;
      let fresh: SessionView[];
      try {
        fresh = await options.freshListing();
      } catch {
        return {
          outcome: "unknown",
          message: "Couldn't check the session's current state.",
        };
      }
      const match = findSession(fresh, key);
      if (
        match === undefined ||
        !sameSession(session, match) ||
        match.cwd !== session.cwd ||
        !canSendTo(match)
      ) {
        return refused("The session has changed. Check it and try again.");
      }
      const again = protectedMessage(options.isProtected(match));
      if (again !== null) return refused(again);
      const target: SendTarget = {
        shortId: match.id ?? "",
        sessionId: match.sessionId ?? "",
        folder: match.cwd ?? "",
        state: match.state ?? "",
      };
      const sessionKey = match.sessionId ?? match.id ?? key;
      // The user's own action, so the session's changes don't notify for a while (FR-12).
      ownActions.set(sessionKey, now());
      const result = await send(request, target);
      // Refused before Claude Code changed anything, so the session's events notify as usual.
      if (result.outcome === "refused" || result.outcome === "unavailable") {
        ownActions.delete(sessionKey);
      } else {
        ownActions.set(sessionKey, now());
      }
      return result;
    } finally {
      locks.delete(lockKey);
    }
  };

  /**
   * Resume of a session Claude Code no longer lists, found in History (FR-35, FR-14). A fresh
   * listing comes first (C-9): a session listed again isn't resumed from here, unless it's only
   * listed by a background session at rest, which left it with `/clear`. Nor is the conversation
   * such a session moved to, which Open continues (0036).
   */
  const resumeFromHistory = async (key: string): Promise<ActionResult> => {
    const executor = options.executors.resume;
    if (executor === undefined || options.historyFolder === undefined) {
      return refused("That session isn't listed.");
    }
    if (isStale(options.listing())) return refused(STALE);
    const folder = await options.historyFolder(key);
    if (folder === null) return refused("That session isn't listed.");
    const held = new Set<string>();
    // Other actions on a background session lock its short ID, so this holds that too (NFR-10).
    const hold = (sessions: SessionView[]): boolean => {
      const wanted = [
        key,
        ...sessions.flatMap(({ id, sessionId }) =>
          sessionId === key && id !== undefined ? [id] : [],
        ),
      ].filter((name) => !held.has(name));
      if (wanted.some((name) => locks.has(name))) return false;
      for (const name of wanted) {
        held.add(name);
        locks.add(name);
      }
      return true;
    };
    const busy = () =>
      refused("Another action on this session is still running.");
    const { sessions, hidden = [] } = options.listing();
    if (!hold([...sessions, ...hidden])) return busy();
    try {
      let fresh: SessionView[];
      let place: Listed;
      try {
        fresh = await options.freshListing();
        place = await options.placeOf(key, fresh);
      } catch {
        return {
          outcome: "unknown",
          message: "Couldn't check the session's current state.",
        };
      }
      if (!hold(fresh)) return busy();
      const listed = fresh.filter((other) => other.sessionId === key);
      if (listed.length === 0 && place.listedAs === "background") {
        return refused(
          "That conversation belongs to a background session. Open it instead.",
        );
      }
      const left = place.cleared === true && place.listedAs === undefined;
      if (listed.length > 0 && !(left && listed.every(isAtRest))) {
        return refused(
          "That session is listed again. Use it from the session list.",
        );
      }
      // A background row's session ID can appear a poll after the row does, so a session
      // listed in the same folder without one, or a transcript still being written, may be this
      // one, still running (C-9). So may a session that was listed under it and now has no ID.
      const sameFolder = (cwd: string | undefined) =>
        cwd !== undefined && cwd.toLowerCase() === folder.toLowerCase();
      if (
        fresh.some(
          (other) =>
            other.sessionId === undefined &&
            (sameFolder(other.cwd) ||
              (other.id !== undefined && held.has(other.id))),
        )
      ) {
        return refused(
          "A session in that folder is still starting. Try again in a moment.",
        );
      }
      const lastActive = await options.lastActivity?.(key);
      if (
        lastActive !== undefined &&
        lastActive !== null &&
        now() - lastActive < RECENT_ACTIVITY_MS
      ) {
        return refused(
          "That session was active in the last minute, so it may still be running. Try again in a moment.",
        );
      }
      return await executor({
        sessionId: key,
        cwd: folder,
        kind: "interactive",
        finished: true,
        needsAttention: false,
        attentionReason: null,
        statusLabel: "finished",
      });
    } finally {
      for (const name of held) locks.delete(name);
    }
  };

  const run = async (request: ActionRequest): Promise<ActionResult> => {
    if (request.action === "start") return startSession(request);
    if (request.action === "fork") return forkSession(request);
    if (request.action === "send") return sendMessage(request);
    if (request.action === "history") {
      if (options.history === undefined) {
        return { outcome: "unavailable", message: "Not available yet." };
      }
      try {
        const { sessions, hidden = [] } = options.listing();
        const page = await options.history(
          request.page ?? 0,
          sessions,
          hidden,
          request.folder,
        );
        return {
          outcome: "succeeded",
          message: "History read.",
          history: page,
        };
      } catch {
        return { outcome: "failed", message: "History couldn't be read." };
      }
    }
    if (request.action === "listFolders") {
      if (options.listFolders === undefined) {
        return { outcome: "unavailable", message: "Not available yet." };
      }
      return options.listFolders(request.folder);
    }
    const { action, key } = request;
    if (!(ACTION_NAMES as readonly string[]).includes(action))
      return refused("Unknown action.");
    if (!SHORT_ID.test(key) && !isValidSessionId(key))
      return refused("Unknown session.");
    if (action === "endLeftovers") return endLeftovers(key);

    const state = options.listing();
    // Open changes nothing, so it also takes a session only History still shows (0035).
    const session =
      findSession(state.sessions, key) ??
      (action === "open" ? findSession(state.hidden ?? [], key) : undefined);
    if (session === undefined) {
      if (action === "resume" && isValidSessionId(key)) {
        return resumeFromHistory(key);
      }
      return refused("That session isn't listed.");
    }
    // It may have left this conversation with `/clear`, which that check finds out (0036).
    if (action === "resume" && isValidSessionId(key) && isAtRest(session)) {
      return resumeFromHistory(key);
    }
    if (!permits(action, session))
      return refused("That action isn't available for this session.");
    if (DESTRUCTIVE.has(action)) {
      const protection = protectedMessage(options.isProtected(session));
      if (protection !== null) return refused(protection);
    }
    if (NEEDS_FRESH.has(action) && isStale(state)) return refused(STALE);

    // A background row's short id is stable, while its sessionId can appear between polls.
    const lockKey = session.id ?? session.sessionId ?? key;
    if (locks.has(lockKey))
      return refused("Another action on this session is still running.");
    locks.add(lockKey);
    try {
      let current = session;
      if (NEEDS_FRESH.has(action)) {
        let fresh: SessionView[];
        try {
          fresh = await options.freshListing();
        } catch {
          return {
            outcome: "unknown",
            message: "Couldn't check the session's current state.",
          };
        }
        if (action === "resume") {
          if (fresh.some((other) => other.sessionId === session.sessionId)) {
            return refused(
              "That session is running again, so it can't be resumed.",
            );
          }
        } else {
          const match = findSession(fresh, key);
          if (
            match === undefined ||
            !sameSession(session, match) ||
            !permits(action, match)
          ) {
            return refused("The session has changed. Check it and try again.");
          }
          const protection = protectedMessage(options.isProtected(match));
          if (protection !== null) return refused(protection);
          current = match;
        }
      }

      const sessionKey = current.sessionId ?? current.id ?? key;
      if (action === "forceEnd") {
        const record = closeRecords.get(sessionKey);
        if (
          record === undefined ||
          now() - record.at > FORCE_END_WINDOW_MS ||
          record.pid !== current.pid
        ) {
          return refused(
            "Force end is only available just after End has tried a normal close.",
          );
        }
        const executor = options.executors.forceEnd;
        if (executor === undefined)
          return { outcome: "unavailable", message: "Not available yet." };
        closeRecords.delete(sessionKey);
        ownActions.set(sessionKey, now());
        let forced: ActionResult;
        try {
          forced = await executor(current, {
            pid: record.pid,
            processStartMs: record.processStartMs,
          });
        } finally {
          ownActions.set(sessionKey, now());
        }
        return keepLeftovers(current, action, forced.leftovers, forced);
      }

      const executor = options.executors[action];
      if (executor === undefined)
        return { outcome: "unavailable", message: "Not available yet." };
      if (DESTRUCTIVE.has(action)) ownActions.set(sessionKey, now());
      // Stop and Delete record the session's programs here, after the checks above and before
      // the command. End records them in its own helper run, before the signal (FR-27).
      let recorded: LeftoverRecord | null | undefined;
      if (
        (action === "stop" || action === "delete") &&
        options.leftovers !== undefined
      ) {
        try {
          recorded = await options.leftovers.record(current);
        } catch {
          recorded = null;
        }
      }
      let result: ActionResult;
      try {
        result = await executor(current);
      } finally {
        if (DESTRUCTIVE.has(action)) ownActions.set(sessionKey, now());
      }
      if (action === "end" && result.closeRecord !== undefined) {
        closeRecords.set(sessionKey, { ...result.closeRecord, at: now() });
      }
      if (action === "stop" || action === "delete") {
        return keepLeftovers(current, action, recorded, result);
      }
      if (action === "end") {
        return keepLeftovers(current, action, result.leftovers, result);
      }
      return result;
    } finally {
      locks.delete(lockKey);
    }
  };

  /** Hands the record to the leftover tracker, and says so when it couldn't be taken. */
  function keepLeftovers(
    session: SessionView,
    action: "stop" | "delete" | "end" | "forceEnd",
    record: LeftoverRecord | null | undefined,
    result: ActionResult,
  ): ActionResult {
    const hooks = options.leftovers;
    if (hooks === undefined) return result;
    // An earlier record of the same session, such as End's before Force end, still covers it.
    const covered =
      record === null &&
      [session.sessionId, session.id].some(
        (key) => key !== undefined && hooks.find(key) !== undefined,
      );
    try {
      hooks.hold(session, action, record, result);
    } catch {
      // Tracking leftovers never changes the action's own result.
    }
    const actedOn =
      result.outcome !== "refused" && result.outcome !== "unavailable";
    return record === null && actedOn && !covered
      ? { ...result, message: `${result.message} ${NOT_RECORDED}` }
      : result;
  }

  return {
    async handle(request: ActionRequest): Promise<ActionResult> {
      try {
        // The record stays on the server (NFR-13).
        const result = await run(request);
        delete result.leftovers;
        return result;
      } catch {
        return {
          outcome: "unknown",
          message: "Something went wrong, so the result is unknown.",
        };
      }
    },
    /** Sessions acted on from the dashboard recently, so their changes don't notify. */
    ownActionSessions(): string[] {
      const cutoff = now() - OWN_ACTION_MS;
      return [...ownActions.entries()]
        .filter(([, at]) => at >= cutoff)
        .map(([sessionKey]) => sessionKey);
    },
  };
}
