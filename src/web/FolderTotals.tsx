import { formatDuration } from "../shared/format.js";
import {
  ESTIMATE_NOTE,
  folderTotalsLines,
  type FolderTotals as Totals,
} from "../shared/usage-summary.js";
import cssClasses from "./App.module.css";

const styles = cssClasses as Record<
  "folderTotals" | "usage" | "usageNote" | "usageTitle",
  string
>;

/** The totals of the chosen folder's sessions, above them (FR-53). */
export function FolderTotals({
  totals,
  failed,
  now,
}: {
  totals: Totals;
  /** The last refresh failed, so these are the last totals known. */
  failed: boolean;
  now: number;
}) {
  return (
    <section
      aria-labelledby="folder-totals-title"
      className={`${styles.usage} ${styles.folderTotals}`}
    >
      <h3 id="folder-totals-title" className={styles.usageTitle}>
        Folder totals
      </h3>
      {folderTotalsLines(totals, failed || totals.state === "failed").map(
        (line) => (
          <p key={line}>{line}</p>
        ),
      )}
      <p>
        {totals.sessions} {totals.sessions === 1 ? "session" : "sessions"}
        {totals.firstStartedAt !== null &&
          `, first started ${new Date(totals.firstStartedAt).toLocaleString()}`}
        , last active {formatDuration(now - totals.lastActivityAt)} ago
      </p>
      <p className={styles.usageNote}>{ESTIMATE_NOTE}</p>
      <p className={styles.usageNote}>
        A forked session&apos;s figures include the conversation it was forked
        from.
      </p>
    </section>
  );
}
