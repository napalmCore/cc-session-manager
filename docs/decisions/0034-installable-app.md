# 0034: Install the dashboard as an app, for 0.7.0

- **Status:** Accepted
- **Date:** 2026-12-01
- **Follows:** [0033](0033-session-titles.md)
- **Amends:** NFR-2 in [requirements.md](../requirements.md), and adds FR-48, FR-49, FR-50, and C-26
- **Issue:** [#119](https://github.com/napalmCore/cc-session-manager/issues/119)

## Context

The owner wants the dashboard to be a progressive web app, opened from an app icon in its own window. Making it installable is small: a manifest, icons, and a service worker. Two parts of the design work against an installed app, though:

- **Sign-in:** a sign-in link is exchanged for a session cookie and a page key, and both are random for each run. An installed app opens a fixed address, `/`, so after every restart of the tool it would be locked out until a new link was opened in it.
- **Port:** an installed app belongs to one origin, which includes the port. When 4780 was taken, the tool moved to the next free port, and an installed app would silently find nothing.

A browser app also can't start the tool. Only a native launcher or an operating-system login item could.

## Options considered

- **Scope:** an installable shell only, still opened from the terminal's link; that plus a sign-in that lasts and a fixed port; or a native launcher that also starts the tool.
- **How a sign-in lasts:** saved in the data folder for 30 days from the last sign-in link, with Sign out everywhere and `--reset-sign-in`; the same without an end date; or nothing saved, with each start of the tool opening the installed app with a new link.
- **Port:** fixed, with a `--port` option, and stop with a clear message if it's taken; or keep moving to the next port, with a warning.
- **Starting with the computer:** in this release, on all three systems; or tracked separately.
- **Version and process:** 0.7.0 as a mini-iteration, as 0.6.0 was; or a full iteration with a record per phase.

## Decision

The owner chose the installable app with a lasting sign-in and a fixed port; a sign-in saved for 30 days from the last sign-in link, with Sign out everywhere and `--reset-sign-in`; a fixed port with `--port`; starting with the computer tracked separately, in #120; and 0.7.0 as a mini-iteration with this record.

## Consequences

- FR-48, FR-49, FR-50, and C-26 are added, and NFR-2 now allows a saved sign-in. The "Not signed in" page now says to run the tool in a terminal for a link, since a running tool hands one over (U-15) and a restart isn't needed.
- The sign-in secret and page key are saved in `sign-in.json` in the data folder, mode 0600 on macOS and Linux inside the folder FR-41 already keeps private. Any program running as the user can read it, as it can read the transcripts and run `claude` already, so the threat model for programs of the same user doesn't change. Other users still can't.
- The cookie now lasts 30 days instead of until the browser closes. Browsers send a cookie to every port on a host, so another local web app could receive it for longer, but the page key still guards every request that reads sessions or acts on them (H-1, #29).
- A stolen copy of the file works until it ends or the user signs out everywhere. The security review must cover this.
- The service worker keeps only the offline page, its stylesheet, and an icon. It never stores session data (C-26), and every other request goes to the server as before.
- If 4780 is taken by another program, the tool no longer starts on another port. It says so and suggests `--port`.
- Firefox on the desktop can't install web apps; the dashboard works there as before. Chrome and Edge can, and Safari on macOS can add it to the Dock.
