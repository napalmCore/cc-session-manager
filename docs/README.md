# cc-session-manager docs

SDLC records for cc-session-manager, a tool for managing and monitoring Claude Code sessions.

## Current phase

**Iteration 6, Phase 6: Release, done.** 0.1.0 to 0.8.0 are released ([0017](decisions/0017-first-release.md)), and the repository is public. Iteration 6 brought macOS and Linux: monitoring, notifications, usage, History, Search, Stop, Delete, Send, Open, Resume, New session, and Fork, with End, Force end, and leftover programs staying Windows-only for now, tested on CI only until a machine is available ([0030](decisions/0030-iteration-6-plan.md), [0031](decisions/0031-iteration-6-requirements.md), [0032](decisions/0032-iteration-6-design.md)). CI runs on Windows, macOS, and Linux. Testing closed on 2026-11-20, and 0.5.0 was released the same day.

**0.6.0, session titles ([0033](decisions/0033-session-titles.md)): Release, done.** Sessions are named by the title in their transcript, the one the user set or else Claude Code's generated one, everywhere, held in memory only (#95, #116). Testing closed on 2026-12-01, and 0.6.0 was released the same day. Iteration 7 isn't planned yet.

**0.7.0, installable app ([0034](decisions/0034-installable-app.md)): Release, done.** The dashboard can be installed as a progressive web app, with a fixed port; the sign-in stays per run, after the security review (#119). It can also start at login ([0039](decisions/0039-start-at-login.md), #120). 0.7.0 was released on 2026-12-31 from `support/0.7`, without the 0.8.0 code already on `main` (#152).

**0.8.0, browse History by folder ([0038](decisions/0038-history-by-folder.md)): Release, done.** History has a list of the folders sessions started in (#134). Totals for a folder ([0040](decisions/0040-folder-totals.md), #135) came with it. 0.8.0 was released on 2027-01-01 from `main`.
**0.9.0, delete past sessions ([0042](decisions/0042-delete-past-sessions.md)): Requirements, approved by the owner.** Ticked sessions of a folder can be deleted from History, and the page shows the `claude purge` command for closing out a project (#136). Design is next, and the owner approves it before any code.

## How these docs work

- Living documents describe what is true today. Git keeps their history.
- Decision records capture why a choice was made. To change a decision, add a new record that supersedes the old one.

## Living documents

| Document                               | Status                                                                           |
| -------------------------------------- | -------------------------------------------------------------------------------- |
| [`requirements.md`](requirements.md)   | Signed off for iteration 6; 0.6.0 to 0.9.0 added by 0033, 0034, and 0038 to 0042 |
| [`design.md`](design.md)               | Signed off for iteration 6; 0.6.0 to 0.8.0 added by 0033, 0034, and 0038 to 0041 |
| [`test-plan.md`](test-plan.md)         | Exit criteria met for iterations 2 to 6                                          |
| [`release-notes.md`](release-notes.md) | 0.8.0, 0.7.0, 0.6.0, 0.5.0, 0.4.1, 0.4.0, 0.3.0, 0.2.0, and 0.1.0                |

## Decision log

| ID                                                      | Decision                                                | Status                                    |
| ------------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------- |
| [0001](decisions/0001-sdlc-model.md)                    | Follow an iterative SDLC                                | Accepted                                  |
| [0002](decisions/0002-product-direction.md)             | Build a new open-source thin layer                      | Accepted, amended by 0006                 |
| [0003](decisions/0003-first-iteration-and-platforms.md) | Start with read-only live monitoring, Windows first     | Accepted, amended by 0014                 |
| [0004](decisions/0004-provisional-stack.md)             | Local web dashboard in TypeScript on Node               | Accepted                                  |
| [0005](decisions/0005-project-setup.md)                 | Name, license, repository timing, docs layout           | Accepted                                  |
| [0006](decisions/0006-transcript-metadata.md)           | Allow transcript metadata for session activity          | Accepted                                  |
| [0007](decisions/0007-iteration-1-architecture.md)      | Iteration 1 architecture                                | Accepted                                  |
| [0008](decisions/0008-development-setup.md)             | Development setup                                       | Accepted                                  |
| [0009](decisions/0009-dashboard-ui.md)                  | Dashboard UI                                            | Accepted                                  |
| [0010](decisions/0010-style-nonce.md)                   | Per-run style nonce                                     | Accepted                                  |
| [0011](decisions/0011-testing-bug-fixes.md)             | Fixes for High bugs found in testing                    | Accepted                                  |
| [0012](decisions/0012-agent-approved-merges.md)         | Agent-approved merges and BUG-4                         | Accepted                                  |
| [0013](decisions/0013-release-without-wcag-claim.md)    | Release without a WCAG claim                            | Accepted, amended by 0018                 |
| [0014](decisions/0014-iteration-2-scope.md)             | Iteration 2 scope                                       | Accepted                                  |
| [0015](decisions/0015-iteration-2-design.md)            | Iteration 2 design choices                              | Accepted                                  |
| [0016](decisions/0016-defer-l10.md)                     | Defer L10 and close iteration 2 testing                 | Accepted, amended by 0018                 |
| [0017](decisions/0017-first-release.md)                 | First release, 0.1.0                                    | Accepted                                  |
| [0018](decisions/0018-iteration-3-plan.md)              | Plan for iterations 3 to 5, and iteration 3 scope       | Accepted, amended by 0021, 0022, and 0023 |
| [0019](decisions/0019-iteration-3-requirements.md)      | Iteration 3 requirements choices                        | Accepted                                  |
| [0020](decisions/0020-iteration-3-design.md)            | Iteration 3 design choices                              | Accepted                                  |
| [0021](decisions/0021-drop-nvda-testing.md)             | Drop screen-reader testing with NVDA                    | Accepted                                  |
| [0022](decisions/0022-skip-l10-iteration-3.md)          | Skip L10 in iteration 3                                 | Accepted                                  |
| [0023](decisions/0023-iteration-4-plan.md)              | Close iteration 3, and iteration 4 scope                | Accepted                                  |
| [0024](decisions/0024-iteration-4-requirements.md)      | Iteration 4 requirements choices                        | Accepted                                  |
| [0025](decisions/0025-iteration-4-design.md)            | Iteration 4 design choices                              | Accepted                                  |
| [0026](decisions/0026-iteration-4-page.md)              | How the iteration 4 page works                          | Accepted, amended by 0035                 |
| [0027](decisions/0027-iteration-5-plan.md)              | Close iteration 4, and iterations 5 and 6 scope         | Accepted                                  |
| [0028](decisions/0028-iteration-5-requirements.md)      | Iteration 5 requirements choices                        | Accepted                                  |
| [0029](decisions/0029-iteration-5-design.md)            | Iteration 5 design choices                              | Accepted                                  |
| [0030](decisions/0030-iteration-6-plan.md)              | Close iteration 5, and iteration 6 scope                | Accepted                                  |
| [0031](decisions/0031-iteration-6-requirements.md)      | Iteration 6 requirements choices                        | Accepted                                  |
| [0032](decisions/0032-iteration-6-design.md)            | Iteration 6 design choices                              | Accepted                                  |
| [0033](decisions/0033-session-titles.md)                | Session titles, for 0.6.0                               | Accepted                                  |
| [0034](decisions/0034-installable-app.md)               | Install the dashboard as an app, for 0.7.0              | Accepted                                  |
| [0035](decisions/0035-history-actions.md)               | What History and Search offer for listed sessions       | Accepted, amended by 0037                 |
| [0036](decisions/0036-cleared-conversations.md)         | What History and Search offer after `/clear`            | Accepted                                  |
| [0037](decisions/0037-unchecked-results.md)             | What results offer when a status isn't known            | Accepted                                  |
| [0038](decisions/0038-history-by-folder.md)             | Browse History by folder, for 0.8.0                     | Accepted                                  |
| [0039](decisions/0039-start-at-login.md)                | Start the dashboard at login, for 0.7.0                 | Accepted                                  |
| [0040](decisions/0040-folder-totals.md)                 | Show a folder's totals in History, for 0.8.0            | Accepted                                  |
| [0041](decisions/0041-intel-macs-in-ci.md)              | Test on Intel Macs in CI, and Apple silicon every night | Accepted                                  |
| [0042](decisions/0042-delete-past-sessions.md)          | Delete past sessions from History, for 0.9.0            | Accepted                                  |
