# 0033: Session titles, for 0.6.0

- **Status:** Accepted
- **Date:** 2026-12-01
- **Follows:** [0032](0032-iteration-6-design.md)
- **Amends:** FR-3, FR-13, FR-35, FR-36, C-4, and C-12 in [requirements.md](../requirements.md), and adds FR-47 and C-25
- **Issue:** [#95](https://github.com/napalmCore/cc-session-manager/issues/95)

## Context

Issue #95 reports that sessions are named too vaguely everywhere: a live row shows the name `claude agents` lists, which is the first prompt, such as `pnpm build`, until Claude Code generates a title. A finished session shows as unnamed after a restart, because names aren't stored (C-7). History and Search name a session only by its folder and start time (FR-35).

Claude Code writes a better name into each transcript, on its own line types: `{"type":"ai-title","aiTitle":…}`, the title it generates, and `{"type":"custom-title","customTitle":…}`, a title the user set. It writes them again as the session goes on, so the newest are near the end of the file, where History already reads the last timestamp. A generated title summarizes the user's prompts, so under C-4 it counts as message text, and the tool didn't read it.

## Options considered

- **How far to relax the privacy rules:** show titles everywhere, held in memory only, and never store them, so C-7 stays as it is; also save them in the store, dropping C-7, which only helps once a transcript has been deleted; or read only titles the user set, which changes the least but leaves most sessions generic.
- **Version:** 0.6.0, since it adds behavior and changes requirements; or 0.5.1, as a fix to 0.5.0.
- **Process:** one record covering scope, requirements, and design, with the living documents updated, then build, review, testing, and release; or a full iteration 7 with a record per phase.
- **Which title wins:** a title the user set, then the newest generated title, then the listed name, then the folder; or the listed name first for live sessions, with transcript titles only for finished sessions, History, and Search.
- **Where else titles show**, besides the rows in the main list, History, and Search: desktop notifications, screen-reader announcements, and the dialogs that name a session (Stop, Delete, End, Fork, Send). Notifications have shown only the folder until now (FR-13), and the system keeps them in its notification center.

## Decision

The owner chose titles everywhere, in memory only; 0.6.0; one record; the title the user set first, then the generated one, then the listed name, then the folder; and titles in notifications, announcements, and dialogs too.

## Consequences

- FR-47 and C-25 are added. FR-3, FR-13, FR-35, FR-36, C-4, and C-12 are amended to allow titles. C-7 stands: the store never contains a title, and a test checks it.
- The transcript reader keeps only the two title fields, and only from their own line types. A title is cleaned before it's shown: control and direction characters become spaces, white space is joined, and it's cut to 120 characters.
- A finished session loaded after a restart gets its title back from the end of its transcript, read once per change of the file. If the transcript has gone, the session shows as before.
- Desktop notifications now name the session by its title, so a summary of a prompt can appear in the system's notification center and on a locked screen. The release notes must say so.
- A title can only be as good as Claude Code's. A session with no title line still shows its listed name, or else its folder.
- Iteration 7 stays unplanned. This record covers 0.6.0 alone.
