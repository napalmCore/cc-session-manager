# 0037: What results offer when a session's status isn't known

- **Status:** Accepted
- **Date:** 2026-12-30
- **Follows:** [0036](0036-cleared-conversations.md)
- **Amends:** [0035](0035-history-actions.md), and FR-35, FR-36, NFR-8, and NFR-15 in [requirements.md](../requirements.md)
- **Issue:** [#126](https://github.com/napalmCore/cc-session-manager/issues/126)

## Context

The review of #125 found two places where Resume was offered and always refused. Search looked up whether a session is listed only for the 100 results with snippets, and not at all if History was slow or failed. And a hidden session that's neither running, background, nor finished looked the same as one that isn't listed. It also found that a refresh of History could take away the focused button, and focus with it.

## Options considered

- **A result whose status couldn't be checked:** Fork only, with a note; Resume, as before, which the server may refuse; or no actions, with a note.
- **Focus when a refresh takes away the focused button:** the session's row; its Fork button; or the History heading.

## Decision

The owner chose the first option each time.

## Consequences

- Search looks up every result's status once it's done, separately from the folder and title details. That lookup gets at least 2 seconds, even when the search used all of its 30, because otherwise every search that ran out of time would offer only Fork. So results can come up to 2 seconds after the limit.
- If the lookup fails or takes longer, or the session list is out of date or never loaded, each result offers only Fork, and says its status couldn't be checked. Searching again checks again.
- A listed session that's none of running, background, or finished offers only Fork. So does a finished interactive one the main list hides but Claude Code still lists. Neither has been seen.
- A History row can take focus from the page's own code, but isn't a Tab stop. Focus moves only if it was on the button that went, and without scrolling. If the whole row has gone, such as to another page, the History heading gets it.
- While Open or Resume runs, its button stays, with its own label, even if a refresh changes what the row offers.
