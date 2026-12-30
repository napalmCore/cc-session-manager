# 0040: Show a folder's totals in History, for 0.8.0

- **Status:** Accepted
- **Date:** 2026-12-30
- **Follows:** [0038](0038-history-by-folder.md)
- **Adds:** FR-53 and NFR-22 in [requirements.md](../requirements.md)
- **Issue:** [#135](https://github.com/napalmCore/cc-session-manager/issues/135)

## Context

The owner wants to review a project: how much it used, what that would cost, and when it ran. History reads usage only for the 50 sessions on the page, so a folder's total needs every session in it to be read. The reader reads at most 8 MiB, for at most 0.5 seconds, each time it's asked (NFR-11).

On the owner's computer, 12 folders hold about 190 MB of transcripts, counting subagents. The largest folder has 54 MB, which takes about 30 seconds at one read every 5 seconds. Most take under 15 seconds, and all of them together about 2 minutes. The dates need no more reading, since History already knows them for every session.

A fork's transcript starts with a copy of the original's lines, usage included. Adding up a folder's sessions counts that part once for each. On the owner's computer that's about 0.3% of all tokens.

## Options considered

- **When counting starts:** when a folder is chosen; or only when a button is pressed.
- **All folders:** no totals; a button that starts them; or automatic totals.
- **Usage copied by a fork:** counted in each session, as the page shows it for each; or counted once for the folder, which needs the IDs of all responses to be compared between sessions.

## Decision

The owner chose to start counting when a folder is chosen, and to show no totals for All folders.

Usage copied by a fork is counted in each session, so a folder's total is the sum of what its sessions show, as in FR-25. The page says so.

## Consequences

- Choosing a folder reads all its transcripts. History remembers them for 10 minutes after they were last asked for, so coming back later reads them again. Nothing is stored, so a restart counts again.
- A folder with many forks shows a total that's too high. Counting each response once can be added later if that matters.
- Deleted transcripts can't be counted, so a total covers only the sessions still on disk.
