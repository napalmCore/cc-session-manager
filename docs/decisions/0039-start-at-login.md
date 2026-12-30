# 0039: Start the dashboard at login, for 0.7.0

- **Status:** Accepted
- **Date:** 2026-12-30
- **Follows:** [0037](0037-unchecked-results.md)
- **Adds:** FR-52 and C-28 in [requirements.md](../requirements.md), and amends C-22
- **Issue:** [#120](https://github.com/napalmCore/cc-session-manager/issues/120)

## Context

An installed app (0034) can't start the tool, so its icon only works while the tool runs. The issue asked for an opt-in command that starts the tool at login. 0034 had left it out of 0.7.0.

## Options considered

- **At login:** start quietly; or open the dashboard in the browser each time.
- **Windows:** a file in the Startup folder; or a Task Scheduler task.
- **Release:** 0.7.0, with the installable app; or 0.8.0.
- **Stopping a dashboard with no terminal:** a `--stop` option; the system's own tools only; or `--stop` and a button on the page.
- **Linux:** start with the desktop; or at any login, even with no desktop.

## Decision

The owner chose the first option each time. macOS uses a LaunchAgent and Linux a systemd user unit, as the issue proposed.

## Consequences

- `--install-autostart`, `--remove-autostart`, `--stop`, and `--background` are added. Setting it up takes effect at the next login, and removing it doesn't stop a running dashboard.
- **A quiet start gives out no sign-in link.** Its first link never works, and none is printed, because systemd keeps a service's output. Running the tool later opens a signed-in page through the hand-over, as a second start always has.
- **`--stop` proves it knows the lock's secret**, as the hand-over does, with a proof that only works for stopping. A web page can't send it. A dashboard from before 0.7.0 doesn't know the request, and the command says to use Ctrl+C.
- **Windows:** Node always gets a console window, so the shortcut runs it through `conhost.exe --headless`, which shows none. Microsoft doesn't document that option, so a Windows update could change it, and some security software on managed computers flags it, since malware uses it too. VBScript, the usual way to hide a window, is being removed from Windows.
- **macOS and Linux:** a login item doesn't get the shell's variables, so `PATH`, `CLAUDE_CONFIG_DIR`, and `XDG_STATE_HOME` are saved in the file, and nothing else is. If `claude` moves, the command must be run again.
- **Windows** gives a login item the variables set in its settings, but not ones set only in a PowerShell profile. A `CLAUDE_CONFIG_DIR` set only there isn't used at login.
- The file names this copy of the tool and of Node, so moving either one stops it working until the command is run again. For Homebrew's Node, the link that survives upgrades is used.
- On Linux, it doesn't start without a desktop, or under a window manager that doesn't start `graphical-session.target`. Stopping the unit ends only the dashboard, not the terminals and sessions it opened.
- If a quiet start fails, such as because its port is taken, nothing on the screen says so, except in systemd's journal on Linux. Running the tool in a terminal shows the reason.
- macOS and Linux are tested on CI only, as before (0027).
