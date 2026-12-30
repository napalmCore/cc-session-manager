# 0034: Install the dashboard as an app, for 0.7.0

- **Status:** Accepted; [0039](0039-start-at-login.md) later added starting at login to 0.7.0
- **Date:** 2026-12-01
- **Follows:** [0033](0033-session-titles.md)
- **Adds:** FR-48, FR-49, FR-50, and C-26 in [requirements.md](../requirements.md)
- **Issue:** [#119](https://github.com/napalmCore/cc-session-manager/issues/119)

## Context

The owner wants the dashboard to be a progressive web app, opened from an app icon in its own window. Making it installable is small: a manifest, icons, and a service worker. Two parts of the design work against an installed app, though:

- **Sign-in:** a sign-in link is exchanged for a session cookie and a page key, and both are random for each run. An installed app opens a fixed address, `/`, so it needs a sign-in for each run of the tool.
- **Port:** an installed app belongs to one origin, which includes the port. When 4780 was taken, the tool moved to the next free port, and an installed app would silently find nothing.

A browser app also can't start the tool. Only a native launcher or an operating-system login item could.

## Options considered

- **Scope:** an installable shell only; that plus a sign-in that lasts and a fixed port; or a native launcher that also starts the tool.
- **How a sign-in lasts:** saved in the data folder for 30 days from the last sign-in link, with Sign out everywhere and `--reset-sign-in`; the same without an end date; or nothing saved, with the sign-in link each start opens signing the app in.
- **Port:** fixed, with a `--port` option, and stop with a clear message if it's taken; or keep moving to the next port, with a warning.
- **Starting with the computer:** in this release, on all three systems; or tracked separately.
- **Version and process:** 0.7.0 as a mini-iteration, as 0.6.0 was; or a full iteration with a record per phase.

## Decision

The owner first chose the installable app with a sign-in saved for 30 days, Sign out everywhere, and `--reset-sign-in`; a fixed port with `--port`; starting with the computer tracked separately, in #120; and 0.7.0 as a mini-iteration with this record.

### Revised after the security review

The security review of #121 found a High. On a computer shared with other users, any user can listen on `127.0.0.1:4780` while the tool is stopped. A browser or installed app opened then sends that program the cookie, and the program's page, on the same origin, reads the page key from storage. With a saved sign-in, both work again once the real tool restarts, for up to 30 days, and with them every action, such as starting Claude with a prompt, as the victim. A plain `http` origin on a port anyone can take can't prove which program answers on it, so no saved sign-in is safe there.

The owner chose to keep the sign-in random for each run, as before, and never saved, from four options: per-run; saved but only for viewing, with actions and Search needing the current run's key; saved only when asked for with an option; or saved with shorter, rotating keys and the risk accepted. Chrome and Edge give an installed app the browser's own cookies and storage, so the sign-in link each start of the tool opens in the browser signs the app in too.

## Consequences

- FR-48, FR-49, FR-50, and C-26 are added. NFR-2 is unchanged: the token and what it gives last one run.
- **Sign out everywhere** ends the current run's cookie and page key, for every tab and app, and the page says it's signed out. There's nothing to reset between runs, so there's no `--reset-sign-in`.
- After each start, the user closes the browser tab the tool opened, or keeps it, and uses the app. Safari's **Add to Dock** apps keep their own storage, so they need the link opened in them; the README says so. Firefox on the desktop can't install web apps.
- A program that held the port while the tool was stopped could also leave a service worker or stored data on the origin. The sign-in response sends `Clear-Site-Data: "storage"`, which clears a worker that lets the sign-in link reach the server; a browser test plants such a worker and checks this. Anything taken from the browser while the tool is stopped stops working when it restarts.
- **Accepted risk (M-1, second security review of #121):** a hostile worker can answer the sign-in link itself, so the server never sees it, read its one-time token from the address, and use it first, gaining actions as the user. It needs another user of the same computer to hold the port while the tool is stopped, the user to open the dashboard's address then, and a later sign-in link in the same browser profile. A plain `http` origin on a port anyone can take can't prevent it, and it was partly possible before, since 4780 was already the default; the installed app makes opening the address while the tool is stopped more likely. Only an origin another user can't predict, such as a random host for each run, would prevent it, and an installed app needs a fixed one. The owner accepted it. The README tells users of shared computers to pick an unusual `--port`, and to clear the site's data if a sign-in link unexpectedly says it was already used. Single-user computers aren't affected.
- The service worker keeps only the offline page, its stylesheet, and an icon. It never stores session data (C-26), and every other request goes to the server as before.
- If 4780 is taken by another program, the tool no longer starts on another port. It says so and suggests `--port`. Another user can hold the port to stop the tool starting; `--port` gets around it. If the program on the port is a dashboard that didn't answer a second start, the message says so, and its lock is kept.
