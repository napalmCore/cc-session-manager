import type { SessionUsage } from "../shared/protocol.js";
import type { FolderTotals, UsageTotals } from "../shared/usage-summary.js";
import {
  readReply,
  UNREACHABLE,
  type ActionReply,
  type ListedAs,
} from "../shared/session-actions.js";
import { readPageKey } from "./pageKey.js";

/** Posts to the dashboard's own server with the page key, never cached (NFR-6). */
export async function postJson(
  url: string,
  body?: unknown,
): Promise<{ status: number; data: unknown } | null> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        "X-CCSM-Key": readPageKey() ?? "",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      credentials: "same-origin",
      cache: "no-store",
    });
    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      // Read as a reply with no details.
    }
    return { status: response.status, data };
  } catch {
    return null;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const stringOrNull = (value: unknown): string | null =>
  typeof value === "string" ? value : null;
const numberOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** Sends an action and reads its reply, along with the reply's own fields. */
export async function postAction(
  body: Record<string, unknown>,
): Promise<{ reply: ActionReply; data: Record<string, unknown> }> {
  const answer = await postJson("/api/actions", body);
  if (answer === null) return { reply: UNREACHABLE, data: {} };
  return {
    reply: readReply(answer.data),
    data: isObject(answer.data) ? answer.data : {},
  };
}

export type SessionKind = "background" | "interactive";

function readListedAs(value: unknown): { listedAs?: ListedAs } {
  return value === "running" ||
    value === "background" ||
    value === "finished" ||
    value === "other"
    ? { listedAs: value }
    : {};
}

/** The short ID Open takes, and whether `/clear` left the conversation (0036). */
interface ClearedView {
  openId?: string;
  cleared?: true;
}

function readCleared(value: Record<string, unknown>): ClearedView {
  return {
    ...(typeof value.openId === "string" ? { openId: value.openId } : {}),
    ...(value.cleared === true ? { cleared: true } : {}),
  };
}

/** One past session in History (FR-35). */
export interface HistoryEntryView extends ClearedView {
  sessionId: string;
  folder: string | null;
  /** The session's title, when its transcript has one (0033). */
  title?: string;
  startedAt: number | null;
  lastActivityAt: number | null;
  gitBranch?: string;
  model?: string;
  usage?: SessionUsage;
  inList: boolean;
  /** What the session is, when it's still listed (0035). */
  listedAs?: ListedAs;
  /**
   * False when the folder is gone or not local, so Resume and Fork aren't offered. Open doesn't
   * need the folder (0035).
   */
  folderUsable: boolean;
}

/** A folder that sessions in History started in (FR-51). */
export interface HistoryFolderView {
  path: string | null;
  count: number;
  lastActivityAt: number | null;
  /** False only when it's known that it can't be used. */
  usable: boolean;
}

export interface HistoryPageView {
  /** The chosen folder: undefined for all, null for no known folder. */
  folder?: string | null;
  page: number;
  pages: number;
  total: number;
  allTotal: number;
  folders: HistoryFolderView[];
  /** The chosen folder's totals (FR-53). */
  totals?: FolderTotals;
  sessions: HistoryEntryView[];
}

function readTotals(data: unknown): { totals?: FolderTotals } {
  if (
    !isObject(data) ||
    !isObject(data.usage) ||
    typeof data.lastActivityAt !== "number" ||
    typeof data.sessions !== "number" ||
    typeof data.counted !== "number" ||
    (data.state !== "counting" &&
      data.state !== "done" &&
      data.state !== "failed")
  )
    return {};
  return {
    totals: {
      firstStartedAt: numberOrNull(data.firstStartedAt),
      lastActivityAt: data.lastActivityAt,
      sessions: data.sessions,
      counted: data.counted,
      state: data.state,
      usage: data.usage as unknown as UsageTotals,
    },
  };
}

export function readHistoryPage(data: unknown): HistoryPageView | null {
  if (!isObject(data) || !Array.isArray(data.sessions)) return null;
  const page = numberOrNull(data.page);
  const pages = numberOrNull(data.pages);
  const total = numberOrNull(data.total);
  if (page === null || pages === null || total === null) return null;
  const sessions = data.sessions.flatMap((entry): HistoryEntryView[] => {
    if (!isObject(entry) || typeof entry.sessionId !== "string") return [];
    return [
      {
        sessionId: entry.sessionId,
        folder: stringOrNull(entry.folder),
        ...(typeof entry.title === "string" && entry.title !== ""
          ? { title: entry.title }
          : {}),
        startedAt: numberOrNull(entry.startedAt),
        lastActivityAt: numberOrNull(entry.lastActivityAt),
        ...(typeof entry.gitBranch === "string"
          ? { gitBranch: entry.gitBranch }
          : {}),
        ...(typeof entry.model === "string" ? { model: entry.model } : {}),
        ...(isObject(entry.usage)
          ? { usage: entry.usage as unknown as SessionUsage }
          : {}),
        inList: entry.inList === true,
        ...readListedAs(entry.listedAs),
        ...readCleared(entry),
        // Unknown counts as usable: the server still checks the folder and refuses if it's gone.
        folderUsable: entry.folderUsable !== false,
      },
    ];
  });
  const folders = (Array.isArray(data.folders) ? data.folders : []).flatMap(
    (folder: unknown): HistoryFolderView[] => {
      if (!isObject(folder) || typeof folder.count !== "number") return [];
      if (folder.path !== null && typeof folder.path !== "string") return [];
      return [
        {
          path: folder.path,
          count: folder.count,
          lastActivityAt: numberOrNull(folder.lastActivityAt),
          usable: folder.usable !== false,
        },
      ];
    },
  );
  return {
    ...(data.folder === null || typeof data.folder === "string"
      ? { folder: data.folder }
      : {}),
    page,
    pages,
    total,
    allTotal: numberOrNull(data.allTotal) ?? total,
    ...readTotals(data.totals),
    folders,
    sessions,
  };
}

export interface FolderListingView {
  folder: string | null;
  folders: string[];
  truncated: boolean;
  drives: string[];
}

export function readFolderListing(
  data: Record<string, unknown>,
): FolderListingView {
  const names = (value: unknown) =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  return {
    folder: stringOrNull(data.folder),
    folders: names(data.folders),
    truncated: data.truncated === true,
    drives: names(data.drives),
  };
}

/** One session's matches (FR-36). */
export interface SearchHitView extends ClearedView {
  sessionId: string;
  count: number;
  snippets: string[];
  folder: string | null;
  /** The session's title, when its transcript has one (0033). */
  title?: string;
  lastActivityAt: number | null;
  /** Null when it couldn't be checked, so the session may be running (0037). */
  inList: boolean | null;
  listedAs?: ListedAs;
  folderUsable: boolean;
}

export type SearchStatusView =
  | { status: "running"; filesDone: number; filesTotal: number }
  | {
      status: "done";
      filesDone: number;
      filesTotal: number;
      stopped: boolean;
      sessions: SearchHitView[];
    }
  | { status: "gone" };

export function readSearchStatus(data: unknown): SearchStatusView {
  if (!isObject(data)) return { status: "gone" };
  const filesDone = numberOrNull(data.filesDone) ?? 0;
  const filesTotal = numberOrNull(data.filesTotal) ?? 0;
  if (data.status === "running") {
    return { status: "running", filesDone, filesTotal };
  }
  if (data.status !== "done" || !Array.isArray(data.sessions)) {
    return { status: "gone" };
  }
  const sessions = data.sessions.flatMap((hit): SearchHitView[] => {
    if (!isObject(hit) || typeof hit.sessionId !== "string") return [];
    return [
      {
        sessionId: hit.sessionId,
        count: numberOrNull(hit.count) ?? 0,
        snippets: Array.isArray(hit.snippets)
          ? hit.snippets.filter(
              (snippet): snippet is string => typeof snippet === "string",
            )
          : [],
        folder: stringOrNull(hit.folder),
        ...(typeof hit.title === "string" && hit.title !== ""
          ? { title: hit.title }
          : {}),
        lastActivityAt: numberOrNull(hit.lastActivityAt),
        inList: typeof hit.inList === "boolean" ? hit.inList : null,
        ...readListedAs(hit.listedAs),
        ...readCleared(hit),
        folderUsable: hit.folderUsable !== false,
      },
    ];
  });
  return {
    status: "done",
    filesDone,
    filesTotal,
    stopped: data.stopped === true,
    sessions,
  };
}
