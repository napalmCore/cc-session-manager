# 0036: What a background session's conversations offer after `/clear`

- **Status:** Accepted
- **Date:** 2026-12-29
- **Follows:** [0035](0035-history-actions.md)
- **Amends:** FR-14, FR-35, FR-36, and C-9 in [requirements.md](../requirements.md)
- **Issue:** [#127](https://github.com/napalmCore/cc-session-manager/issues/127)

## Context

`/clear` typed in a background session starts a new conversation, with a session ID and transcript of its own, under the same short ID. Tested with a throwaway session on Claude Code 2.1.358:

- While the session runs, `claude agents` lists the new conversation's ID. Once it has no process, it lists the first conversation's ID again.
- `claude attach <short ID>` always opens the new conversation.
- `claude --resume` works on the earlier conversation, whether the session runs or not.
- After `claude --resume` on the new conversation, `claude attach` refuses while that terminal is open: "this session is running in another terminal". Two processes on one conversation weren't seen.

History matched conversations to the listing by session ID only. So with no process, the earlier conversation offered Open, which opened the new one, and the new one offered Resume.

The new transcript names the conversation it left, in a `derived-from` line with `via: "clear"`, and its messages have `sessionKind: "bg"`. Claude Code's own record of the session is under `~/.claude/jobs/`, which C-3 rules out.

## Options considered

- **Match what each button does:** the newest conversation offers Open and Fork, and the earlier ones Resume and Fork, with a note.
- **Keep the buttons and add a note:** the earlier conversation still couldn't be resumed while the session has no process.
- **Leave it**, as a known limit.

## Decision

The owner chose to match what each button does.

## Consequences

- History reads one more thing from each transcript's first 64 KB: the ID of the conversation it was cleared from, only if it belongs to a background session. It's an ID, not message text (C-4, C-12), and is kept in memory only.
- Open from History and Search sends the session's short ID, because the newest conversation's own ID may not be listed.
- The server resumes a conversation whose ID is listed only when a fresh listing shows it solely as a background session with no process, in state `stopped`, `done`, or `failed`, and the transcripts say `/clear` left it. If either can't be told, it doesn't (C-9). In any other state the page offers only Fork on it.
- The server refuses Resume on the conversation such a session moved to, and says to open it instead.
- Resume holds the lock of a background session listed under the conversation's ID, so it can't overlap Stop, Delete, Open, or Send on it (NFR-10).
- A fork's `derived-from` line repeats the link of the conversation it copied, beside a `via: "fork"` entry, so a line with a fork in it isn't taken as a link.
- To find the links, History and Search read the first 64 KB of every transcript, once per change, while a background session is listed.
- Where transcripts don't record the link, or two conversations were cleared from the same one, History behaves as in 0035. One real background session was seen with a second conversation and no link.
- The line isn't documented by Claude Code. If it changes, History also goes back to 0035's behaviour.
- The main list is unchanged. Its Fork uses the listed ID, so with no process it copies the first conversation, not the newest. Send goes to the newest.
