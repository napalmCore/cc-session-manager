# 0038: Browse History by folder, for 0.8.0

- **Status:** Accepted
- **Date:** 2026-12-30
- **Follows:** [0037](0037-unchecked-results.md)
- **Adds:** FR-51, C-27, and NFR-21 in [requirements.md](../requirements.md)
- **Issues:** [#134](https://github.com/napalmCore/cc-session-manager/issues/134), [#135](https://github.com/napalmCore/cc-session-manager/issues/135), [#136](https://github.com/napalmCore/cc-session-manager/issues/136)

## Context

The owner wants to browse sessions by folder, to resume past work, review a project, see which projects have sessions, and clean up old ones. History is one list, newest first, 50 to a page, with no way to narrow it, and Search matches only message text. A small project's sessions are hard to find among a large one's.

The first idea was a new tab with a tree of folders. On the owner's computer, 12 folders hold sessions, and 8 of them share one parent, so a tree would mostly add levels to click through. A new tab would show the same sessions as History.

`claude purge <path>` is Claude Code's supported way to delete a project's data. Its dry run on 2.1.358 showed two risks for a clean-up action. It includes every project below the folder: a folder with one session of its own listed eight more projects. It also deletes the project's memory, its prompt history, and its entry in `~/.claude.json`, which holds trust and MCP servers.

## Options considered

- **Layout:** a flat list of folders; a compact tree that merges empty levels; or a full tree.
- **Place:** inside History; or a new Folders tab.
- **On a wide window:** a side panel; or a dropdown.
- **On a narrow window:** the folder list above the sessions; or one button that opens it.
- **After going to another view and back:** the same folder; or All folders.
- **Clean up:** with browsing; or later, with its own requirements and security review.

## Decision

The owner chose a flat list inside History. The owner then approved a UI design with a side panel, and one button that opens the list on a narrow window. In design, the owner chose to keep the same folder after going to another view and back.

The work is split into three slices, the first two planned for 0.8.0:

1. **Browse by folder (#134):** FR-51, C-27, and NFR-21. This record covers only this slice.
2. **Folder totals (#135):** a selected folder's tokens, estimated cost, and dates. It has to read every session in the folder, not only the page shown, so it gets its own requirements.
3. **Clean up (#136):** not started until slice 1 has shipped. It gets its own design, requirements, and security review.

## Consequences

- A session belongs to the folder it started in, the one History already shows and Resume uses. Work that moved to another folder during a session stays under the first one.
- A parent folder doesn't include the sessions of the folders below it.
- No new data is read from transcripts, and nothing new is stored.
- The design marks a folder as "Folder no longer exists". The tool never touches a network folder to check it (0026), so it can't always tell. The page uses History's existing wording instead: gone, or not on a local drive.
- The chosen folder isn't kept in the address, so a reload goes back to All folders. This keeps folder paths out of the browser's history.
