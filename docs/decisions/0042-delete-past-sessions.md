# 0042: Delete past sessions from History, for 0.9.0

- **Status:** Accepted
- **Date:** 2027-01-01
- **Follows:** [0038](0038-history-by-folder.md)
- **Adds:** FR-54, FR-55, C-29, C-30, and NFR-23 in [requirements.md](../requirements.md)
- **Amends:** C-1
- **Issue:** [#136](https://github.com/napalmCore/cc-session-manager/issues/136)

## Context

This is slice 3 of browsing by folder (0038). The owner wants to remove clutter from History, make sure a conversation is gone from the computer, free disk space, and close out a finished project.

Claude Code deletes sessions by itself once they're 30 days old, by default. Until then, it has no command that deletes one past session. Checked on 2.1.358 and in its documentation on 2027-01-01:

- **`claude rm`** removes a background session from the list, and keeps its conversation.
- **`claude purge <path>`** deletes everything for a folder: its sessions, memory, prompt history, and its entry in `~/.claude.json`, which holds trust and MCP servers. It includes the folders below it (0038).
- **The Agent SDK's `deleteSession`** deletes one session. In a test with made-up sessions, on 0.3.358, it deleted the transcript and the session's own folder, and kept the project's memory. It left the saved copies of edited files. It deleted a session whose transcript was open, with no warning. It added 106 packages and 45 MB.
- **By hand:** [Claude Code's documentation](https://code.claude.com/docs/en/claude-directory) says what its data folder holds, and that you can delete those paths yourself, except `.credentials.json`, `agent-memory/`, `jobs/`, and `daemon/`. It says not to delete `~/.claude.json`, `settings.json`, or `plugins/`.

## Options considered

- **What to offer:** deleting single sessions; archiving them, which hides them and keeps the files; only showing the purge command; or nothing, relying on the 30 days.
- **What deletes them:** the tool itself, from the documented paths; or the SDK, which leaves more behind and adds many packages.
- **Picking:** ticking sessions; everything older than a date; or one at a time.
- **Closing out a project:** showing the purge command; or leaving it out.

## Decision

The owner chose to tick sessions in a folder and delete them after a confirmation, with the tool deleting the files itself. For closing out a project, the page shows the `claude purge` command to copy, and never runs it.

This relaxes C-1, which said that the tool doesn't change files under `~/.claude` itself. It may now delete a past session's own files, as FR-54 lists them, and nothing else there.

## Consequences

- Deleting can't be undone. The confirmation says so.
- The privacy goal is only partly met. Prompts stay in Claude Code's shared `history.jsonl`: Claude Code can write to it at any time, and its documentation gives no way to match a line to a session. Large pastes, files in the temp folder, and forks, which copy the conversation, also stay. The page says what stays.
- A Claude Code update can move or add files. Then some of a session's files may stay until Claude Code's own clean-up, if it covers them.
- The listing may not show every running session, such as one started by another program. So a session that changed in the last 2 minutes is refused too.
- It needs a design, which the owner approves before any code, and a security review before release.
