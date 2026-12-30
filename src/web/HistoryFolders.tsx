import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { folderTitle } from "../shared/folder-title.js";
import { formatDuration } from "../shared/format.js";
import cssClasses from "./App.module.css";
import type { HistoryFolderView } from "./api.js";
import { useKeepFocus } from "./keep-focus.js";

const styles = cssClasses as Record<
  | "button"
  | "folderButton"
  | "folderLine"
  | "folderName"
  | "folderRow"
  | "folderToggle"
  | "folderWarning"
  | "folders"
  | "groupTitle"
  | "list"
  | "visuallyHidden",
  string
>;

/** The folder History shows: undefined for all, null for sessions with no known folder. */
export type FolderChoice = string | null | undefined;

/** The width App.module.css also stacks the folders above the sessions at. */
const NARROW = "(width < 48rem)";

function useNarrow(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const query = window.matchMedia(NARROW);
      query.addEventListener("change", changed);
      return () => {
        query.removeEventListener("change", changed);
      };
    },
    () => window.matchMedia(NARROW).matches,
  );
}

/** What a choice is called, in the list and as the sessions' heading. */
export function choiceTitle(choice: FolderChoice): string {
  if (choice === undefined) return "All folders";
  return choice === null ? "Folder unknown" : folderTitle(choice);
}

interface Item {
  choice: FolderChoice;
  count: number;
  lastActivityAt: number | null;
  usable: boolean;
}

/**
 * The folders sessions started in, as buttons (FR-51). It's beside the sessions, or on a narrow
 * window behind one button. Only pressing one chooses it.
 */
export function HistoryFolders({
  folders,
  allTotal,
  choice,
  now,
  onChoose,
  heading,
}: {
  folders: HistoryFolderView[];
  allTotal: number;
  choice: FolderChoice;
  now: number;
  onChoose: (choice: FolderChoice) => void;
  /** The sessions' heading, which gets the focus when the focused folder goes. */
  heading: RefObject<HTMLElement | null>;
}) {
  const narrow = useNarrow();
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const nav = useRef<HTMLElement>(null);
  // Crossing the width, by resizing or zooming, swaps the button and the list, so focus goes to
  // what took the place of the element that had it.
  const wasNarrow = useRef(narrow);
  const keepFocus = useKeepFocus(() => {
    if (narrow === wasNarrow.current) return heading.current;
    return narrow
      ? toggle.current
      : (nav.current?.querySelector<HTMLElement>("[aria-current]") ?? null);
  });
  // After the hook's own effect, which compares with the width before this render.
  useLayoutEffect(() => {
    wasNarrow.current = narrow;
  }, [narrow]);
  // Returned here, not left out by the caller, so focus is still moved when the last folder goes.
  if (allTotal === 0) return null;
  const items: Item[] = [
    {
      choice: undefined,
      count: allTotal,
      lastActivityAt: folders.reduce<number | null>(
        (latest, { lastActivityAt: at }) =>
          at !== null && (latest === null || at > latest) ? at : latest,
        null,
      ),
      usable: true,
    },
    ...folders.map(({ path, ...rest }) => ({ choice: path, ...rest })),
  ];
  const chosen = items.find((item) => item.choice === choice);
  const close = () => {
    // Before the list goes, so focus is never lost with the button that had it.
    toggle.current?.focus();
    setOpen(false);
  };
  return (
    <nav
      ref={nav}
      aria-label="Folders"
      className={styles.folders}
      {...keepFocus}
      onKeyDown={(event) => {
        if (event.key === "Escape" && narrow && open) close();
      }}
    >
      {narrow ? (
        <button
          ref={toggle}
          type="button"
          className={`${styles.button} ${styles.folderToggle}`}
          aria-expanded={open}
          aria-controls={open ? "history-folders" : undefined}
          onClick={() => {
            setOpen(!open);
          }}
        >
          Folder: {choiceTitle(choice)}
          {chosen !== undefined && ` (${String(chosen.count)})`}
        </button>
      ) : (
        <h2 className={styles.groupTitle}>Folders ({folders.length})</h2>
      )}
      {(!narrow || open) && (
        <ul id="history-folders" className={styles.list}>
          {items.map((item) => (
            <li
              key={
                typeof item.choice === "string"
                  ? `folder ${item.choice}`
                  : String(item.choice)
              }
              className={styles.folderRow}
            >
              <button
                type="button"
                className={styles.folderButton}
                aria-current={item.choice === choice ? "true" : undefined}
                onClick={() => {
                  if (narrow) close();
                  onChoose(item.choice);
                }}
              >
                <span className={styles.folderName}>
                  <span>{choiceTitle(item.choice)}</span>{" "}
                  <span>
                    {item.count}
                    <span className={styles.visuallyHidden}>
                      {item.count === 1 ? " session" : " sessions"}
                    </span>
                  </span>
                </span>{" "}
                {/* A drive root's name is its path already. */}
                {typeof item.choice === "string" &&
                  item.choice !== choiceTitle(item.choice) && (
                    <span className={styles.folderLine}>{item.choice}</span>
                  )}{" "}
                {item.lastActivityAt !== null && (
                  <span className={styles.folderLine}>
                    Last active {formatDuration(now - item.lastActivityAt)} ago
                  </span>
                )}{" "}
                {!item.usable && (
                  <span className={styles.folderWarning}>
                    Gone, or not on a local drive
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}
