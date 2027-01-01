# 0042: Delete past sessions from History, for 0.9.0

- **Status:** Accepted
- **Date:** 2027-01-01
- **Follows:** [0038](0038-history-by-folder.md)
- **Adds:** FR-54, FR-55, C-29 to C-31, and NFR-23 in [requirements.md](../requirements.md)
- **Amends:** C-1, FR-2, and FR-26
- **Issue:** [#136](https://github.com/napalmCore/cc-session-manager/issues/136)

## Context

This is slice 3 of browsing by folder (0038). The owner wants to remove clutter from History, make sure a conversation is gone from the computer, free disk space, and close out a finished project.

Claude Code deletes sessions by itself once they're 30 days old, by default. Until then, it has no command that deletes one past session. Checked on 2.1.358 and in its documentation on 2027-01-01:

- **`claude rm`** removes a background session from the list, and keeps its conversation.
- **`claude purge <path>`** deletes everything for a folder: its sessions, memory, prompt history, and its entry in `~/.claude.json`, which holds trust and MCP servers. It includes the folders below it (0038).
- **The Agent SDK's `deleteSession`** deletes one session. In a test with made-up sessions, on 0.3.358, it deleted the transcript and the session's own folder, and kept the project's memory. It left the saved copies of edited files. It deleted a session whose transcript was open, with no warning. It added 106 packages and 45 MB.
- **Archiving:** Claude Code's session picker can hide a session. Its files stay, and are still deleted at 30 days.
- **By hand:** [Claude Code's documentation](https://code.claude.com/docs/en/claude-directory) says what its data folder holds, and that you can delete those paths yourself, except `.credentials.json`, `agent-memory/`, `jobs/`, and `daemon/`. It says not to delete `~/.claude.json`, `settings.json`, or `plugins/`.

## Options considered

- **What to offer:** deleting single sessions; archiving them, which hides them and keeps the files; only showing the purge command; or nothing, relying on the 30 days.
- **What deletes them:** the tool itself, from the documented paths; or the SDK, which leaves more behind and adds many packages.
- **Picking:** ticking sessions; everything older than a date; or one at a time.
- **Prompts in the shared history:** keeping them; removing the deleted session's; or asking each time.
- **Other leftovers:** deleting or keeping the data of usage reports, and the session's folder in the temp folder.
- **Closing out a project:** showing the purge command; or leaving it out.

## Decision

The owner chose to tick sessions in a folder and delete them after a confirmation, with the tool deleting the files itself. The usage reports' data and the temp folder's files go too. The prompts stay, and the confirmation says so. For closing out a project, the page shows the `claude purge` command to copy, and never runs it.

This relaxes C-1, which said that the tool doesn't change files under `~/.claude` itself. It may now delete a past session's own files, as C-29 and C-31 list them, and nothing else.

## Consequences

- Deleting can't be undone. The confirmation says so.
- The privacy goal is only partly met. Prompts stay in Claude Code's shared `history.jsonl`. On 2.1.358 nearly every line has its session's ID, which isn't documented, so they could be matched. But Claude Code can write to the file at any time, and rewriting it could lose a prompt from another session. Large pastes, plans, mods, reports already written, and forks, which copy the conversation, also stay. The confirmation says what stays.
- A Claude Code update can move or add files. Then some of a session's files may stay until Claude Code's own clean-up, if it covers them.
- The temp folder's layout isn't documented in full. On 2.1.358, most sessions have a folder there named by their ID. Some scratch folders have a shorter name that can't be matched to a session, so they stay.
- Scratch files can be work the user still wants. The confirmation shows them on their own line, and a folder that holds a git repository or worktree stays, without stopping the rest of the session from being deleted.
- `CLAUDE_CODE_TMPDIR` can be set where the tool can't see it, such as in Claude Code's own settings, and a start at login doesn't get it (C-28). Then the scratch files aren't found, and the confirmation says they stay.
- Usage report data of sessions that Claude Code has already deleted stays, because only sessions in History can be ticked. On the owner's computer that's most of it.
- The listing may not show every running session, such as one started by another program or on another computer that shares the data folder. So a session that changed in the last 2 minutes is refused too, and the confirmation asks the user to close the others.
- Claude Code can list a background session under its first conversation's ID (0036). So every conversation of a listed one is refused. In one real case the link between them wasn't recorded. So while a background session with no process is listed, a background conversation whose links don't lead back to a listed one is refused too, unless its first conversation is known to have started before that session. That can refuse one that could have gone, until the listed session is removed.
- A subagent still running when a session is branched carries on in the branch. Design has to check where its files are, so that deleting the original doesn't take them.
- Fork doesn't hold the per-session lock today, so design has to cover deleting a session while it's being forked.
- It needs a design, which the owner approves before any code, and a security review before release.
