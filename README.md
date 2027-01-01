# cc-session-manager

A local dashboard for your Claude Code sessions. It shows which sessions need you, sends desktop notifications, and lets you open, resume, stop, delete, or end sessions from your browser.

cc-session-manager is an independent, open-source tool. It isn't made, endorsed, or supported by Anthropic. Claude and Claude Code are trademarks of Anthropic, PBC.

## Requirements

- Windows, macOS, or Linux. End, Force end, and ending leftover programs are Windows-only for now. macOS and Linux are tested on CI, not yet on a real computer.
- Git.
- [Node.js](https://nodejs.org/) 24 or later.
- [pnpm](https://pnpm.io/). On Node 24, running `corepack enable` once sets up the version this project uses. Later Node versions don't include corepack, so install it or pnpm first.
- [Claude Code](https://code.claude.com/), installed and signed in.

## Install and run

```
git clone --branch v0.8.0 https://github.com/napalmCore/cc-session-manager.git
cd cc-session-manager
pnpm install
pnpm build
pnpm start
```

The tool starts a server on `127.0.0.1` and opens the dashboard in your browser with a one-time sign-in link. The link works once, for 2 minutes. If no browser opens, it prints the link instead; on macOS and Linux it always prints it. Press Ctrl+C in its terminal to stop it, or run `pnpm start --stop` from another. Starting it again while it runs opens the running one instead.

The dashboard runs on port 4780. If another program uses that port, the tool says so and stops; start it with `--port <number>` to use another. `pnpm run start --help` lists the options.

### Start it at login

`pnpm start --install-autostart` makes the dashboard start by itself when you next sign in to your computer. It starts quietly, with no window or browser tab: run `pnpm start` to open it, signed in, and `pnpm start --stop` to stop it. Add `--port <number>` to use another port. `pnpm start --remove-autostart` undoes it.

It adds one file for your user only: a shortcut in the Startup folder on Windows, a LaunchAgent on macOS, or a systemd user unit on Linux, which starts with your desktop. If you move the project folder, Node.js, or `claude`, run `--install-autostart` again. If the dashboard isn't there after you sign in, run `pnpm start` to see why.

### Install it as an app

In Chrome or Edge, use the install button in the address bar, or the menu's **Install app**; in Safari on macOS, which hasn't been tested, use **File > Add to Dock**. The app opens in its own window. It can't start the tool itself, so starting it at login helps: if the tool isn't running, it says how to start it. Each start signs in for that run only: in Chrome and Edge, the link the tool opens in your browser signs the app in too, so you can close that tab. A Safari app keeps its own sign-in, so open the link in it. **Sign out everywhere** on the page signs out every tab and app until the next link.

On a computer shared with other users, any of them can listen on the dashboard's port while the tool is stopped, and a page they serve there could stay in your browser and catch your next sign-in link. Start the tool with an unusual `--port` on such a computer, and if a sign-in link ever says it was already used when you didn't use it, clear the site's data for `127.0.0.1` in your browser's settings and start the tool again.

To use Stop, Delete, End, and Send on every session, start it from a normal terminal, not from inside a Claude Code session. A session that starts the dashboard is protected from those actions.

## What it does

- Lists your interactive and background sessions, puts the ones that need you first, and keeps finished ones for 24 hours.
- Sends a desktop notification when a session needs you, finishes, or fails, while the page is open. Turn them on from the page.
- Opens or resumes a session in a new terminal, and stops, deletes, or ends one after you confirm.
- Shows each session's token use and an estimated cost at API list prices, with totals for the listed sessions.
- After it stops, deletes, or ends a session, lists any programs that session left running, and can end them after you confirm.
- Starts a new session, in the background with a prompt or in a new terminal, in any local folder, with an optional name.
- Forks a session into a new one that starts from its conversation so far, leaving the original unchanged.
- Shows a History of past sessions whose transcripts are still on this computer, all together or by folder, with Open or Resume, and Fork. A folder shows its total tokens and estimated cost.
- Searches your prompts and Claude's replies when you ask, and keeps nothing afterwards.
- Sends a message to a background session that has finished, stopped, or failed and has no process, as its next turn.
- Says what a waiting session waits for, such as a permission prompt or your answer, so you can answer it in Claude Code. The dashboard never answers prompts itself.

See the [release notes](docs/release-notes.md) for details, the safety rules for actions, privacy, and known limits.

## Privacy

The tool itself sends nothing off your computer. It runs `claude agents --json --all`, and Open, Resume, New session, Fork, and Send start Claude Code, which works as it normally does. It reads session transcripts for token counts, model, branch, folder, and times, never keeping message text. It also reads each session's title, the one you set or the one Claude Code generated from your prompts, and shows it on the page and in desktop notifications, but never saves it. Only Search reads message text, when you search, and it keeps only its results, in memory, until the page fetches them or for at most 60 seconds. It saves finished sessions with their token counts, without their names or message text, in `%LOCALAPPDATA%\cc-session-manager` on Windows, `~/Library/Application Support/cc-session-manager` on macOS, and `~/.local/state/cc-session-manager` on Linux, or `$XDG_STATE_HOME/cc-session-manager` when that's set. A damaged saved file is set aside with names removed, or deleted if it isn't JSON.

## Development

`pnpm check` runs type checks, lint, formatting, and unit tests. `pnpm test:e2e` builds and runs the browser tests. The project's requirements, design, test plan, and decisions are in [`docs/`](docs/README.md).

## Security

Report a vulnerability privately, as [SECURITY.md](SECURITY.md) explains.

## License

[MIT](LICENSE)
