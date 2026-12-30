# 0035: What History and Search offer for listed sessions

- **Status:** Accepted, amended by [0037](0037-unchecked-results.md)
- **Date:** 2026-12-28
- **Follows:** [0034](0034-installable-app.md)
- **Amends:** [0026](0026-iteration-4-page.md), and FR-35 and FR-36 in [requirements.md](../requirements.md)
- **Issues:** [#123](https://github.com/napalmCore/cc-session-manager/issues/123), [#124](https://github.com/napalmCore/cc-session-manager/issues/124)

## Context

0026 left Resume to the main list for any session also listed there, so History showed only Fork and said it could be resumed from the list. That was wrong for running and background sessions, which offer no Resume there (#123). The main list also hides a session 24 hours after it finishes, while Claude Code still lists a background one. History offered Resume for it, and the server always refused (#124).

## Options considered

- **A background session the main list no longer shows:** Open and Fork, with the server's Open accepting it; or Fork only, with a note.
- **A finished interactive session also in the main list:** offer Resume in History too; or keep 0026, with Resume only in the main list.

## Decision

The owner chose the first option each time.

## Consequences

- What a listed session offers in History and search results depends on what it is. Background sessions offer Open, finished ones Resume, and running interactive ones only Fork, with a note that they're running. Only running ones say what they are.
- The server's Open also takes a session Claude Code lists that the main list no longer shows. Stop, Delete, and Send still don't.
- Open attaches from any folder, so it's offered even when the session's folder can't be used.
- Resume keeps its checks: a fresh listing must show that the session isn't running (C-9).
