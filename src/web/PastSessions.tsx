import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
} from "react";
import { Button, Input, Label, SearchField } from "react-aria-components";
import { formatDuration } from "../shared/format.js";
import {
  ACTION_LABELS,
  pastAction,
  PENDING_LABELS,
  type ActionReply,
  type ListedAs,
  type SessionAction,
} from "../shared/session-actions.js";
import { folderName } from "../shared/notifications.js";
import { sessionUsageLines } from "../shared/usage-summary.js";
import cssClasses from "./App.module.css";
import {
  postAction,
  postJson,
  readHistoryPage,
  readSearchStatus,
  type HistoryPageView,
  type SearchHitView,
  type SearchStatusView,
} from "./api.js";
import {
  choiceTitle,
  HistoryFolders,
  type FolderChoice,
} from "./HistoryFolders.js";
import type { ForkTargetView } from "./StartDialog.js";

const styles = cssClasses as Record<
  | "actions"
  | "button"
  | "details"
  | "field"
  | "folderTitle"
  | "fieldHelp"
  | "group"
  | "groupTitle"
  | "historyLayout"
  | "historySessions"
  | "input"
  | "list"
  | "name"
  | "note"
  | "pager"
  | "result"
  | "row"
  | "searchForm"
  | "snippets"
  | "status"
  | "summary"
  | "visuallyHidden",
  string
>;

/** History re-reads its page this often while usage is still being counted. */
const COUNTING_REFRESH_MS = 5_000;
const SEARCH_POLL_MS = 500;

function formatTime(time: number): string {
  return new Date(time).toLocaleString();
}

/** A past session has no name in History, so it's named by its folder and start (0024). */
export function pastLabel(
  folder: string | null,
  startedAt: number | null,
  sessionId: string,
  title?: string,
): string {
  // A title names the session, and the folder's own name says where (0033).
  const place =
    title !== undefined
      ? `"${title}" in ${folder === null ? "an unknown folder" : folderName(folder)}`
      : (folder ?? `session ${sessionId.slice(0, 8)}`);
  return startedAt === null
    ? place
    : `${place}, started ${formatTime(startedAt)}`;
}

interface PastActionProps {
  announce: (message: string) => void;
  onFork: (target: ForkTargetView, from: HTMLElement | null) => void;
}

/**
 * When a refresh takes away the element that has focus, `next` gets it, so the place on the page
 * isn't lost (NFR-8, 0037). It never takes focus from somewhere the user has moved to, and never
 * scrolls, since the user may have.
 */
function useKeepFocus(next: (row: HTMLElement | null) => HTMLElement | null) {
  const last = useRef<{ element: Element; row: HTMLElement | null } | null>(
    null,
  );
  useLayoutEffect(() => {
    const was = last.current;
    if (was === null || was.element.isConnected) return;
    last.current = null;
    const active = document.activeElement;
    if (active === null || active === document.body) {
      next(was.row)?.focus({ preventScroll: true });
    }
  });
  return {
    onFocus: (event: FocusEvent) => {
      last.current = {
        element: event.target,
        row: event.target.closest<HTMLElement>("[data-session-key]"),
      };
    },
    onBlur: (event: FocusEvent) => {
      // When the window loses focus, as when Resume opens a terminal, the button keeps its own.
      if (document.activeElement !== event.target) last.current = null;
    },
  };
}

/** Open or Resume, and Fork, for a session found in History or search (FR-35, FR-36, 0035). */
function PastActions({
  sessionId,
  label,
  folder,
  inList,
  listedAs,
  openId,
  cleared,
  folderUsable,
  props,
}: {
  sessionId: string;
  label: string;
  folder: string | null;
  inList: boolean | null;
  listedAs: ListedAs | undefined;
  openId: string | undefined;
  cleared: boolean;
  folderUsable: boolean;
  props: PastActionProps;
}) {
  // The action that was pressed, so its label stays if a refresh changes what's offered (0037).
  const [pending, setPending] = useState<Extract<
    SessionAction,
    "open" | "resume"
  > | null>(null);
  const [result, setResult] = useState<{
    did: string;
    reply: ActionReply;
  } | null>(null);
  const forkButton = useRef<HTMLButtonElement>(null);
  const keepFocus = useKeepFocus((row) => row);
  const offered = pastAction({
    inList,
    folderUsable,
    ...(listedAs === undefined ? {} : { listedAs }),
  });
  const action = pending ?? offered;
  return (
    <>
      {(action !== undefined || folderUsable) && (
        <div
          role="group"
          aria-label={`Actions for ${label}`}
          className={styles.actions}
          {...keepFocus}
        >
          {action !== undefined && (
            <Button
              data-action={action}
              className={styles.button}
              isPending={pending !== null}
              onPress={() => {
                const did = ACTION_LABELS[action];
                setPending(action);
                // Claude Code may list this conversation's session under another ID (0036).
                const key =
                  action === "open" ? (openId ?? sessionId) : sessionId;
                void postAction({ action, key }).then(({ reply }) => {
                  setPending(null);
                  setResult({ did, reply });
                  props.announce(`${did}, ${label}: ${reply.message}`);
                });
              }}
            >
              {pending !== null
                ? PENDING_LABELS[action]
                : ACTION_LABELS[action]}
            </Button>
          )}
          {folderUsable && (
            <Button
              ref={forkButton}
              data-action="fork"
              className={styles.button}
              isDisabled={pending !== null}
              onPress={() => {
                props.onFork(
                  { key: sessionId, label, folder },
                  forkButton.current,
                );
              }}
            >
              Fork…
            </Button>
          )}
        </div>
      )}
      {!folderUsable && (
        <p className={styles.note}>
          {folder === null
            ? "Its folder isn't known"
            : "Its folder is gone or isn't on a local drive"}
          , so it can&apos;t be{" "}
          {offered === "open" ? "forked" : "resumed or forked"} from here.
        </p>
      )}
      {inList === null && folderUsable && (
        <p className={styles.note}>
          Couldn&apos;t check whether it&apos;s still running, so it can&apos;t
          be opened or resumed from here. Search again to check.
        </p>
      )}
      {inList === true && (
        <p className={styles.note}>
          Also in the session list.
          {listedAs === "running" &&
            " It's still running, so it can't be resumed."}
        </p>
      )}
      {cleared && (
        <p className={styles.note}>
          Its background session moved to a newer conversation after /clear.
        </p>
      )}
      {result !== null && (
        <p className={styles.result} data-outcome={result.reply.outcome}>
          {result.did}: {result.reply.message}
        </p>
      )}
    </>
  );
}

/** What to read: a folder's sessions, or all of them, and which page. */
interface HistoryTarget {
  folder: FolderChoice;
  page: number;
}

/** Past sessions, newest first, 50 to a page, of all folders or one (FR-35, FR-51). */
export function HistoryView(
  props: PastActionProps & {
    now: number;
    folder: FolderChoice;
    onFolder: (folder: FolderChoice) => void;
  },
) {
  const { announce, onFolder } = props;
  // What was last asked for, and what's shown until its answer comes.
  const [target, setTarget] = useState<HistoryTarget>({
    folder: props.folder,
    page: 0,
  });
  const [data, setData] = useState<HistoryPageView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusHeading = useRef(false);
  // When the whole row goes, such as to another page, the heading gets the focus instead.
  const keepFocus = useKeepFocus(() => heading.current);
  const keepFolderFocus = useKeepFocus(() => heading.current);
  // Only the latest request's reply is shown, so a late refresh can't replace a newer page.
  const latest = useRef(0);
  const shown = useRef<HistoryTarget | null>(null);

  const load = useCallback(
    async (wanted: HistoryTarget) => {
      latest.current += 1;
      const ticket = latest.current;
      const ask = async ({ folder, page }: HistoryTarget) => {
        const { reply, data: body } = await postAction({
          action: "history",
          page,
          ...(folder === undefined ? {} : { folder }),
        });
        const read =
          reply.outcome === "succeeded" ? readHistoryPage(body.history) : null;
        return { reply, read };
      };
      let { reply, read } = await ask(wanted);
      if (ticket !== latest.current) return;
      // The chosen folder's last session has gone, so all of them are shown instead (FR-51).
      const gone = wanted.folder !== undefined && read?.total === 0;
      if (gone) {
        ({ reply, read } = await ask({ folder: undefined, page: 0 }));
        if (ticket !== latest.current) return;
        // The user didn't ask for this, so focus moves only if its element goes (0037).
        focusHeading.current = false;
      }
      setLoading(false);
      if (read === null) {
        setError(reply.message);
        focusHeading.current = false;
        // A page that couldn't be read leaves what's shown, and what's chosen, as they were.
        if (shown.current !== null) {
          setTarget(shown.current);
          onFolder(shown.current.folder);
        }
        return;
      }
      const now = { folder: read.folder, page: read.page };
      shown.current = now;
      setError(null);
      setTarget(now);
      onFolder(now.folder);
      setData(read);
      if (gone) {
        const message =
          "No sessions are left in that folder. Showing all folders.";
        setNotice(message);
        announce(message);
      }
    },
    [announce, onFolder],
  );

  // Read once on opening; after that, what's asked for is read by `go` and the refresh below.
  const first = useRef(target);
  useEffect(() => {
    void load(first.current);
    return () => {
      // An answer that comes after leaving History changes nothing.
      latest.current += 1;
    };
  }, [load]);

  // A new page or folder replaces the rows, so focus goes to the heading.
  useEffect(() => {
    if (focusHeading.current && !loading) {
      focusHeading.current = false;
      heading.current?.focus();
    }
  }, [data, loading]);

  // Usage fills in over the reader's polls, so the page is read again while it's counting.
  const counting =
    data?.sessions.some((entry) => entry.usage?.counting === true) ?? false;
  useEffect(() => {
    // Not while something else is being read, since its answer would be dropped.
    if (!counting || loading) return;
    const timer = window.setTimeout(() => {
      if (shown.current !== null) void load(shown.current);
    }, COUNTING_REFRESH_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [counting, data, loading, load]);

  const go = (to: HistoryTarget) => {
    focusHeading.current = true;
    setNotice(null);
    setLoading(true);
    setTarget(to);
    void load(to);
  };
  const turn = (to: number) => {
    // Presses while a page loads are ignored, rather than disabling the button, so it keeps focus.
    if (loading) return;
    go({ folder: target.folder, page: to });
  };
  const choose = (folder: FolderChoice) => {
    // Kept at once, so it's there even if the user leaves before the answer comes.
    onFolder(folder);
    go({ folder, page: 0 });
  };
  const oneFolder = data !== null && data.folder !== undefined;

  return (
    <div className={styles.historyLayout}>
      {data !== null && data.allTotal > 0 && (
        <HistoryFolders
          folders={data.folders}
          allTotal={data.allTotal}
          choice={target.folder}
          now={props.now}
          onChoose={choose}
          keepFocus={keepFolderFocus}
        />
      )}
      <section
        aria-labelledby="history-title"
        className={`${styles.group} ${styles.historySessions}`}
      >
        <h2
          id="history-title"
          ref={heading}
          tabIndex={-1}
          className={`${styles.groupTitle} ${oneFolder ? styles.folderTitle : ""}`}
        >
          {oneFolder ? choiceTitle(data.folder) : "History"}
          {data !== null && ` (${String(data.total)})`}
        </h2>
        <p className={styles.note}>
          {!oneFolder
            ? "Every past session in this computer's Claude Code transcripts, newest first."
            : data.folder === null
              ? "Sessions whose transcript doesn't say which folder they started in, newest first."
              : `Sessions started in ${data.folder ?? ""}, newest first.`}
        </p>
        {notice !== null && (
          <p className={styles.result} data-outcome="succeeded">
            {notice}
          </p>
        )}
        {loading && data === null && <p role="status">Reading History…</p>}
        {error !== null && (
          <p role="alert" className={styles.result} data-outcome="failed">
            {error}
          </p>
        )}
        {data !== null && data.total === 0 && <p>No past sessions.</p>}
        {data !== null && data.sessions.length > 0 && (
          <ul className={styles.list} {...keepFocus}>
            {data.sessions.map((entry) => {
              const label = pastLabel(
                entry.folder,
                entry.startedAt,
                entry.sessionId,
                entry.title,
              );
              const items = [
                // One folder's path is above the list instead (FR-51).
                ...(oneFolder ? [] : [entry.folder ?? "Folder unknown"]),
                entry.gitBranch ?? "Branch unavailable",
                entry.model ?? "Model unavailable",
                entry.startedAt === null
                  ? "Start time unknown"
                  : `Started ${formatTime(entry.startedAt)}`,
                entry.lastActivityAt === null
                  ? "Last activity unavailable"
                  : `Last active ${formatDuration(props.now - entry.lastActivityAt)} ago`,
                ...sessionUsageLines(entry.usage),
              ];
              return (
                <li
                  key={entry.sessionId}
                  className={styles.row}
                  data-session-key={entry.sessionId}
                  tabIndex={-1}
                >
                  <div className={styles.summary}>
                    <span className={styles.name}>
                      {entry.title ??
                        (entry.startedAt === null
                          ? `Session ${entry.sessionId.slice(0, 8)}`
                          : `Session started ${formatTime(entry.startedAt)}`)}
                    </span>
                  </div>
                  <ul className={styles.details}>
                    {items.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                  <PastActions
                    sessionId={entry.sessionId}
                    label={label}
                    folder={entry.folder}
                    inList={entry.inList}
                    listedAs={entry.listedAs}
                    openId={entry.openId}
                    cleared={entry.cleared === true}
                    folderUsable={entry.folderUsable}
                    props={props}
                  />
                </li>
              );
            })}
          </ul>
        )}
        {data !== null && data.pages > 1 && (
          <nav aria-label="History pages" className={styles.pager}>
            <Button
              className={styles.button}
              isDisabled={data.page === 0}
              onPress={() => {
                turn(target.page - 1);
              }}
            >
              Newer
            </Button>
            <span>
              Page {data.page + 1} of {data.pages}
            </span>
            <Button
              className={styles.button}
              isDisabled={data.page >= data.pages - 1}
              onPress={() => {
                turn(target.page + 1);
              }}
            >
              Older
            </Button>
          </nav>
        )}
      </section>
    </div>
  );
}

function progressText(status: SearchStatusView | null): string {
  if (status?.status === "running") {
    return status.filesTotal === 0
      ? "Searching…"
      : `Searching… ${String(status.filesDone)} of ${String(status.filesTotal)} conversations read.`;
  }
  return "";
}

function resultsText(
  status: Extract<SearchStatusView, { status: "done" }>,
): string {
  const found =
    status.sessions.length === 0
      ? "No conversations match."
      : status.sessions.length === 1
        ? "1 conversation matches."
        : `${String(status.sessions.length)} conversations match.`;
  return status.stopped
    ? `${found} The search stopped after 30 seconds, with ${String(status.filesDone)} of ${String(status.filesTotal)} conversations read.`
    : found;
}

/** Search inside conversations: read on demand, nothing kept (FR-36, C-16). */
export function SearchView(props: PastActionProps & { now: number }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<SearchStatusView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const searchId = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const generation = useRef(0);
  const box = useRef<HTMLInputElement>(null);

  const stopPolling = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  };

  const cancel = useCallback(() => {
    stopPolling();
    generation.current += 1;
    const id = searchId.current;
    searchId.current = null;
    if (id !== null) void postJson(`/api/search/${id}/cancel`);
  }, []);

  // Leaving the view stops the search, so nothing is read for no one.
  useEffect(() => cancel, [cancel]);

  const poll = (id: string, ticket: number) => {
    timer.current = window.setTimeout(() => {
      void postJson(`/api/search/${id}`).then((answer) => {
        if (generation.current !== ticket || searchId.current !== id) return;
        const next =
          answer === null
            ? ({ status: "gone" } as const)
            : readSearchStatus(answer.data);
        if (next.status === "running") {
          setStatus(next);
          poll(id, ticket);
          return;
        }
        searchId.current = null;
        if (next.status === "gone") {
          setStatus(null);
          setError(
            "The search's results are no longer available. Search again.",
          );
          props.announce("The search's results are no longer available.");
          return;
        }
        setStatus(next);
        props.announce(resultsText(next));
      });
    }, SEARCH_POLL_MS);
  };

  const start = async () => {
    cancel();
    setError(null);
    setStatus({ status: "running", filesDone: 0, filesTotal: 0 });
    const ticket = generation.current;
    const answer = await postJson("/api/search", { query });
    const data = answer?.data as { id?: unknown; message?: unknown } | null;
    // Cancelled, left, or replaced while it was starting: it's stopped on the server too.
    if (generation.current !== ticket) {
      if (typeof data?.id === "string") {
        void postJson(`/api/search/${data.id}/cancel`);
      }
      return;
    }
    if (
      answer === null ||
      answer.status !== 200 ||
      typeof data?.id !== "string"
    ) {
      setStatus(null);
      setError(
        typeof data?.message === "string"
          ? data.message
          : "Couldn't reach the local server.",
      );
      return;
    }
    searchId.current = data.id;
    poll(data.id, ticket);
  };

  const running = status?.status === "running";
  const done = status?.status === "done" ? status : null;
  return (
    <section aria-labelledby="search-title" className={styles.group}>
      <h2 id="search-title" tabIndex={-1} className={styles.groupTitle}>
        Search
      </h2>
      <form
        role="search"
        className={styles.searchForm}
        onSubmit={(event) => {
          event.preventDefault();
          void start();
        }}
      >
        <SearchField
          className={styles.field}
          value={query}
          onChange={setQuery}
          onClear={() => {
            setQuery("");
          }}
          maxLength={200}
        >
          <Label>Search your prompts and Claude&apos;s replies</Label>
          <Input
            ref={box}
            className={styles.input}
            autoComplete="off"
            spellCheck={false}
          />
        </SearchField>
        <div className={styles.actions}>
          <Button type="submit" className={styles.button} isPending={running}>
            {running ? "Searching…" : "Search"}
          </Button>
          {running && (
            <Button
              className={styles.button}
              onPress={() => {
                cancel();
                setStatus(null);
                props.announce("Search cancelled.");
                // The button goes away, so focus goes back to the search box.
                box.current?.focus();
              }}
            >
              Cancel search
            </Button>
          )}
        </div>
      </form>
      <p className={styles.fieldHelp}>
        2 to 200 characters, matched as plain text, ignoring case. Search reads
        your transcripts only while it runs and keeps nothing afterwards.
        Thinking, tool output, and subagents aren&apos;t searched.
      </p>
      <p role="status" className={styles.note}>
        {progressText(status)}
      </p>
      {error !== null && (
        <p role="alert" className={styles.result} data-outcome="failed">
          {error}
        </p>
      )}
      {done !== null && (
        <>
          <p className={styles.status}>{resultsText(done)}</p>
          {done.sessions.length > 0 && (
            <ul className={styles.list} aria-label="Matching conversations">
              {done.sessions.map((hit) => (
                <SearchHitRow
                  key={hit.sessionId}
                  hit={hit}
                  now={props.now}
                  props={props}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function SearchHitRow({
  hit,
  now,
  props,
}: {
  hit: SearchHitView;
  now: number;
  props: PastActionProps;
}) {
  const label = pastLabel(hit.folder, null, hit.sessionId, hit.title);
  const items = [
    hit.count === 1 ? "1 match" : `${String(hit.count)} matches`,
    hit.folder ?? "Folder unknown",
    hit.lastActivityAt === null
      ? "Last activity unavailable"
      : `Last active ${formatDuration(now - hit.lastActivityAt)} ago`,
  ];
  return (
    <li className={styles.row} data-session-key={hit.sessionId}>
      <div className={styles.summary}>
        <span className={styles.name}>{label}</span>
      </div>
      <ul className={styles.details}>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      {hit.snippets.length > 0 && (
        <ul className={styles.snippets} aria-label={`Matches in ${label}`}>
          {hit.snippets.map((snippet, index) => (
            <li key={index}>{snippet}</li>
          ))}
        </ul>
      )}
      <PastActions
        sessionId={hit.sessionId}
        label={label}
        folder={hit.folder}
        inList={hit.inList}
        listedAs={hit.listedAs}
        openId={hit.openId}
        cleared={hit.cleared === true}
        folderUsable={hit.folderUsable}
        props={props}
      />
    </li>
  );
}
