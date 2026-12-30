#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DEFAULT_PORT, POLL_INTERVAL_MS } from "../shared/constants.js";
import { sessionKeys } from "../shared/notifications.js";
import {
  type ActionResult,
  createActionTracker,
  FRESHNESS_MS,
  isListingStale,
  type LeftoverHooks,
} from "./actions.js";
import {
  installAutostart,
  lastingNodePath,
  removeAutostart,
} from "./autostart.js";
import {
  CLOSE_WAIT_MS,
  createEndExecutors,
  createHelperRunner,
  helperAvailable,
  helperScriptPath,
} from "./end.js";
import {
  createLock,
  type InstanceLock,
  lockExists,
  lockPath,
  differentVersionMessage,
  newHandoverSecret,
  processAlive,
  readLock,
  removeLock,
  removeStaleLock,
  askHandover,
  stopRunning,
} from "./instance.js";
import {
  HANDOVER_LINK_NOTE,
  sweepRedirectFiles,
  openBrowser,
  PRINTED_LINK_NOTE,
} from "./browser.js";
import { createFolderWatch } from "./folders.js";
import { createLeftoverTracker } from "./leftovers.js";
import { createInputRunner, parseRecord } from "./leftovers-helper.js";
import {
  cachedLocalDrives,
  createFolderPicker,
  powershellLocalDrives,
} from "./folder-picker.js";
import { createHistory } from "./history.js";
import { createSearch } from "./search.js";
import {
  cachedDriveType,
  checkLocalFolder,
  powershellDriveType,
} from "./local-folder.js";
import { createOpenExecutors, launchDetached } from "./open.js";
import { createLauncher, FAILURE_WATCH_MS } from "./start.js";
import {
  createStopDeleteExecutors,
  runClaude,
  watchPoller,
} from "./stop-delete.js";
import { createPoller, runClaudeAgents } from "./poller.js";
import { resolvePrograms } from "./programs.js";
import {
  createProtection,
  PROTECTED_MESSAGE,
  processStartMs,
  type Identity,
  readIdentity,
} from "./protect.js";
import { toSessionView } from "./rules.js";
import { parseSessions } from "./schema.js";
import {
  HANDOVER_LINK_MS,
  PortInUseError,
  PRINTED_LINK_MS,
  startServer,
} from "./server.js";
import {
  checkPosixFolder,
  posixPlaces,
  readMountTable,
} from "./posix-folders.js";
import { walkFromHere } from "./process-walk.js";
import { createFileStore, dataDirectory, secureDataFolder } from "./store.js";
import type { Snapshot } from "../shared/protocol.js";
import { createSessionTracker, enrichWithFinished } from "./tracker.js";
import { createTranscriptReader, transcriptExists } from "./transcripts.js";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const USAGE = `Usage: cc-session-manager [--port <number>] [option]

  --port <number>        Run the dashboard on this port instead of ${String(DEFAULT_PORT)}.
  --stop                 Stop the running dashboard.
  --install-autostart    Start the dashboard quietly when you sign in to this computer.
                         With --port, on that port.
  --remove-autostart     Stop starting it at sign-in.
  --background           Start without opening a browser. Used at sign-in.
  --help                 Show this.`;

// Options (FR-50). Anything else is refused, so a typo doesn't start the tool unnoticed.
let parsed;
try {
  parsed = parseArgs({
    options: {
      port: { type: "string" },
      stop: { type: "boolean" },
      "install-autostart": { type: "boolean" },
      "remove-autostart": { type: "boolean" },
      background: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
    allowPositionals: false,
  }).values;
} catch (error) {
  console.error(`${(error as Error).message}\n\n${USAGE}`);
  process.exit(1);
}
if (parsed.help === true) {
  console.log(USAGE);
  process.exit(0);
}
let port = DEFAULT_PORT;
if (parsed.port !== undefined) {
  port = /^\d{1,5}$/.test(parsed.port) ? Number(parsed.port) : 0;
  if (port < 1024 || port > 65535) {
    console.error(`--port needs a number from 1024 to 65535.\n\n${USAGE}`);
    process.exit(1);
  }
}

const modes = (
  ["stop", "install-autostart", "remove-autostart", "background"] as const
).filter((name) => parsed[name] === true);
if (modes.length > 1) {
  console.error(`Use only one of --${modes.join(" and --")}.\n\n${USAGE}`);
  process.exit(1);
}
const mode = modes[0];
if (
  parsed.port !== undefined &&
  (mode === "stop" || mode === "remove-autostart")
) {
  console.error(`--port can't be used with --${mode}.\n\n${USAGE}`);
  process.exit(1);
}
/** Started at sign-in: no browser, and no sign-in link printed, since output may be kept (FR-52). */
const quiet = mode === "background";

const programs = resolvePrograms();
if (mode === "install-autostart" || mode === "remove-autostart") {
  const options = {
    powershell: programs.powershell,
    command: {
      node: lastingNodePath(process.execPath),
      cli: fileURLToPath(import.meta.url),
      ...(parsed.port === undefined ? {} : { port }),
    },
  };
  const result =
    mode === "install-autostart"
      ? await installAutostart(options)
      : await removeAutostart(options);
  (result.ok ? console.log : console.error)(result.message);
  if (result.ok && mode === "install-autostart" && programs.claude === null) {
    console.log(
      "Claude Code's program wasn't found, so the dashboard won't list sessions. Once claude runs from this terminal, run --install-autostart again.",
    );
  }
  process.exit(result.ok ? 0 : 1);
}
const dataFolder = dataDirectory();
// On macOS and Linux the folder holds the hand-over secret, so it must be the user's alone (FR-41).
const unsafeFolder = secureDataFolder(dataFolder);
if (unsafeFolder !== null) {
  console.error(unsafeFolder);
  process.exit(1);
}

if (mode === "stop") {
  const result = await stopRunning(dataFolder);
  (result.ok ? console.log : console.error)(result.message);
  process.exit(result.ok ? 0 : 1);
}

// The session this start came from, if any, so it's protected from Stop, Delete, and End (FR-22).
const identity = readIdentity(process.env);
if (identity.pid !== undefined) {
  const startMs = await processStartMs(programs.powershell, identity.pid);
  if (startMs !== null) identity.pidStartMs = startMs;
}
// On macOS and Linux, the parent processes too, in addition to the variables: either one
// finding a session protects it. A walk that fails can't tell, so actions are turned off (FR-45).
const identities: Identity[] = [identity];
if (process.platform !== "win32") {
  const walked = await walkFromHere();
  if (walked.kind === "found") {
    identities.push({
      insideClaude: true,
      pid: walked.pid,
      pidStartMs: walked.startMs,
      startToSecond: true,
    });
  } else if (walked.kind === "failed") {
    identities.push({ insideClaude: true });
  }
}

// A second start hands over to the running instance, so the port stays the same (U-15).
// It tries twice, a second apart, so a lock that's still being written, or an instance that's
// busy, isn't taken for a stale one.
const handOver = async (): Promise<boolean> => {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt > 0) await pause(1_000);
    const existing = readLock(dataFolder);
    if (existing === null) {
      if (!lockExists(dataFolder)) return false;
      continue;
    }
    // A dead instance's port could be anyone's now, so don't ask it for anything.
    if (!processAlive(existing.pid)) return false;
    const result = await askHandover(existing, identities);
    // A running dashboard that refused, such as another version, keeps its lock, and this
    // start stops rather than run a second dashboard beside it (BUG-41).
    if (result.kind === "refused" && processAlive(existing.pid)) {
      console.error(
        differentVersionMessage(existing.port, lockPath(dataFolder)),
      );
      process.exit(1);
    }
    const link = result.kind === "link" ? result.url : null;
    if (link !== null) {
      console.log(
        `cc-session-manager is already running at http://127.0.0.1:${String(existing.port)}`,
      );
      if (existing.port !== port) {
        console.log(
          `It keeps its port, so --port ${String(port)} applies the next time it starts.`,
        );
      }
      if (quiet) return true;
      await openBrowser(link, {
        note: HANDOVER_LINK_NOTE,
        redirectFolder: dataFolder,
        lifetimeMs: HANDOVER_LINK_MS,
      });
      return true;
    }
    if (!processAlive(existing.pid)) return false;
  }
  return false;
};
if (await handOver()) process.exit(0);
// Kept in case its program is a dashboard that was too busy to answer, so the port error below
// can say so and put its lock back (review of #121).
const unanswered = readLock(dataFolder);
removeStaleLock(dataFolder);
// No dashboard is running, so every earlier link is dead, and so are their redirect files.
sweepRedirectFiles(dataFolder, Infinity);

async function folderExists(folder: string): Promise<boolean> {
  // macOS and Linux: through the mount table first, so a dead network mount is never touched (FR-44).
  if (process.platform !== "win32") return (await checkPosixFolder(folder)).ok;
  try {
    return existsSync(folder) && statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

const protection = createProtection(identities);
let lastSnapshot: Snapshot | null = null;
let sequence = 0;
const runId = randomBytes(4).toString("hex");
// A deleted folder doesn't change the sessions, so the watch resends the snapshot itself.
const folderWatch = createFolderWatch({
  onChange: () => {
    if (lastSnapshot !== null) publish(lastSnapshot);
  },
});
const publish = (snapshot: Snapshot) => {
  lastSnapshot = snapshot;
  const missing = folderWatch.missing(snapshot.sessions);
  sequence += 1;
  serverRef.current?.publish({
    ...snapshot,
    actionsBlocked: protection.blockedReason(),
    // End, Force end, and End leftover programs are Windows-only for now (FR-46).
    endWindowsOnly: process.platform !== "win32",
    seq: sequence,
    runId,
    ownActions: actionsRef.current?.ownActionSessions() ?? [],
    protectedSessions: snapshot.sessions
      .filter(
        (session) => protection.isProtected(session) === PROTECTED_MESSAGE,
      )
      .flatMap(sessionKeys),
    missingFolders: missing,
    leftovers: leftoversRef.current?.offers() ?? [],
  });
};

// The tracker needs the poller, which needs the server, so the server reads the tracker through
// this holder once it exists.
const actionsRef: { current?: ReturnType<typeof createActionTracker> } = {};
const leftoversRef: { current?: ReturnType<typeof createLeftoverTracker> } = {};
const serverRef: { current?: Awaited<ReturnType<typeof startServer>> } = {};
const handoverSecret = newHandoverSecret();
// History reads with a reader of its own, so live sessions keep their budget (NFR-15).
const historyReader = createTranscriptReader();
const history = createHistory({
  read: (sessions) => historyReader.enrich(sessions),
  // The drive type is checked before the folder is touched, so network folders never are.
  checker: () => {
    // One reading of the mount table serves a request's checks, on macOS and Linux.
    let table: ReturnType<typeof readMountTable> | undefined;
    const readTable = () => (table ??= readMountTable());
    return async (folder) => {
      const checked = await checkLocalFolder(
        folder,
        driveType,
        process.platform,
        readTable,
      );
      // Nothing is known if the drive or mount table couldn't be read (0038).
      if (!checked.ok && checked.unchecked === true) return undefined;
      return checked.ok;
    };
  },
});
// Search reads History's list of transcripts, only while a search runs (FR-36, C-16).
const search = createSearch({
  files: () => history.files(),
  places: (ids) => {
    const state = poller.state();
    // A list that's out of date can't say what's running, so the results say so (0037).
    if (isListingStale(state)) return Promise.reject(new Error("stale"));
    return history.places(ids, state.sessions, state.hidden);
  },
  describe: (ids) => history.describe(ids),
});
let server: Awaited<ReturnType<typeof startServer>>;
try {
  server = await startServer({
    preferredPort: port,
    search,
    onAction: (request) =>
      actionsRef.current === undefined
        ? Promise.resolve({ outcome: "unavailable", message: "Not ready yet." })
        : actionsRef.current.handle(request),
    handover: {
      secret: handoverSecret,
      onHandover: (handed) => {
        for (const one of handed) protection.add(one);
        if (lastSnapshot !== null) publish(lastSnapshot);
        // The second start exits at once, so its redirect file is deleted here once its link
        // has expired.
        setTimeout(() => {
          sweepRedirectFiles(dataFolder);
        }, HANDOVER_LINK_MS + 1_000).unref();
      },
      onStop: () => {
        shutdown();
      },
    },
  });
} catch (error) {
  if (!(error instanceof PortInUseError)) throw error;
  if (
    unanswered !== null &&
    unanswered.port === port &&
    processAlive(unanswered.pid)
  ) {
    try {
      createLock(dataFolder, unanswered);
    } catch {
      // A later start finds no lock, and says the port is in use.
    }
    console.error(
      `cc-session-manager seems to be running at http://127.0.0.1:${String(port)} but didn't answer. Wait a moment and start again, or stop it with --stop, or with Ctrl+C in its terminal. If no dashboard of yours is running, delete ${lockPath(dataFolder)} and start again.`,
    );
    process.exit(1);
  }
  // The tool doesn't move to another port, since an installed app only knows one (FR-50).
  console.error(
    `Port ${String(port)} is in use by another program, so cc-session-manager can't start. Close that program, or start with --port <number>. An app installed from the dashboard only works on the port it was installed from.`,
  );
  process.exit(1);
}
serverRef.current = server;

const lock: InstanceLock = {
  version: 1,
  pid: process.pid,
  port: server.port,
  secret: handoverSecret,
};
let locked = false;
try {
  locked = createLock(dataFolder, lock);
  if (!locked) {
    // Another start won the race while this one was starting.
    if (await handOver()) {
      await server.close();
      process.exit(0);
    }
    removeStaleLock(dataFolder);
    locked = createLock(dataFolder, lock);
  }
} catch {
  locked = false;
}
if (!locked && quiet) {
  // With no lock and no terminal, nothing could open or stop it.
  console.error(`Couldn't create ${lockPath(dataFolder)}, so it didn't start.`);
  await server.close();
  process.exit(1);
}
if (!locked) {
  console.log(
    "Couldn't create the instance lock, so a second start will open its own dashboard.",
  );
}

const tracker = createSessionTracker({ store: createFileStore() });
if (programs.claude === null) {
  console.log(
    "Couldn't find claude.exe, so session actions will be unavailable. Monitoring still works.",
  );
}
const poller = createPoller({
  run: () => runClaudeAgents(programs.claude),
  intervalMs: POLL_INTERVAL_MS,
  onSnapshot: publish,
  track: (current) => {
    // The poller only publishes when the sessions change, so a change in whether actions are
    // turned off, such as a handed-over session being found, is published here.
    if (protection.observe(current) && lastSnapshot !== null) {
      publish(lastSnapshot);
    }
    const tracked = tracker.update(current);
    // Starts any due folder checks, even when nothing else changes.
    folderWatch.missing(tracked.sessions);
    return tracked;
  },
  enrich: enrichWithFinished(tracker, createTranscriptReader()),
  onPoll: (state) => {
    serverRef.current?.heartbeat(state.lastSuccessAt);
  },
});
const openExecutors = createOpenExecutors({
  programs,
  folderExists,
  transcriptExists: (sessionId) => transcriptExists(sessionId),
  homeFolder: homedir(),
});
const claudeExe = programs.claude;
const stopDelete = createStopDeleteExecutors({
  claudeAvailable: claudeExe !== null,
  run: (args) =>
    claudeExe === null
      ? Promise.resolve({ kind: "error" as const })
      : runClaude(claudeExe, args),
  watch: watchPoller(() => poller.state()),
});
const helperScript = helperScriptPath();
const powershell = programs.powershell;
const canRunHelper = helperAvailable(powershell, helperScript);
const runHelper =
  powershell === null
    ? () => Promise.resolve({ kind: "error" as const })
    : createHelperRunner(powershell, helperScript);
const leftovers = createLeftoverTracker({
  run:
    powershell === null || !canRunHelper
      ? null
      : createInputRunner(powershell, helperScript),
  onChange: () => {
    if (lastSnapshot !== null) publish(lastSnapshot);
  },
});
leftoversRef.current = leftovers;
const endExecutors = createEndExecutors({
  helperAvailable: canRunHelper,
  run: runHelper,
  watch: watchPoller(() => poller.state(), CLOSE_WAIT_MS),
  confirmListing: async () => {
    try {
      return parseSessions(
        await runClaudeAgents(programs.claude, FRESHNESS_MS),
      ).sessions.map(toSessionView);
    } catch {
      return null;
    }
  },
});
// One drive-type cache for Start, Fork, and Browse.
const driveType = cachedDriveType(powershellDriveType(programs.powershell));
const launcher = createLauncher({
  programs,
  driveType,
  launch: launchDetached,
  watch: watchPoller(() => poller.state(), FAILURE_WATCH_MS),
});
// Stop and Delete record the session's programs first, with the same ownership check End uses.
// A session with no process, such as a stopped one, has nothing new to record.
const leftoverHooks: LeftoverHooks = {
  record: async (session) => {
    const { pid, startedAt } = session;
    if (pid === undefined) return undefined;
    // A process with no start time can't pass the ownership check, so it can't be recorded.
    if (startedAt === undefined) return null;
    if (!canRunHelper) return null;
    const outcome = await runHelper({
      action: "record",
      pid,
      startedAtMs: startedAt,
      toolPid: process.pid,
    });
    if (outcome.kind !== "ok" || outcome.result.ok !== true) return null;
    return parseRecord(outcome.result.record);
  },
  hold: (session, action, record, result) => {
    leftovers.hold(session, action, record, result);
  },
  find: (key) => leftovers.find(key),
  end: (key) => leftovers.end(key),
};
const END_WINDOWS_ONLY: ActionResult = {
  outcome: "unavailable",
  message: "End and Force end are Windows-only for now.",
};
actionsRef.current = createActionTracker({
  listing: () => poller.state(),
  freshListing: async () =>
    parseSessions(
      await runClaudeAgents(programs.claude, FRESHNESS_MS),
    ).sessions.map(toSessionView),
  executors: {
    open: (session) => openExecutors.open(session),
    resume: (session) => openExecutors.resume(session),
    stop: (session) => stopDelete.stop(session),
    delete: (session) => stopDelete.delete(session),
    // The page doesn't offer End on macOS or Linux, and the server refuses it too (FR-46).
    end: (session) =>
      process.platform === "win32"
        ? endExecutors.end(session)
        : Promise.resolve(END_WINDOWS_ONLY),
    forceEnd: (session, record) =>
      process.platform === "win32"
        ? endExecutors.forceEnd(session, record)
        : Promise.resolve(END_WINDOWS_ONLY),
  },
  isProtected: (session) => protection.isProtected(session),
  history: (page, listing, hidden, folder) =>
    history.page(page, listing, hidden, folder),
  listFolders: createFolderPicker({
    driveType,
    // macOS and Linux have no drives: Browse starts from home, /, and local volumes (FR-44).
    localDrives:
      process.platform === "win32"
        ? cachedLocalDrives(powershellLocalDrives(programs.powershell))
        : () => posixPlaces(),
  }),
  start: (request) => launcher.start(request),
  fork: (request, target) => launcher.fork(request, target),
  send: (request, target) => launcher.send(request, target),
  checkSend: (message, folder) => launcher.checkSend(message, folder),
  // A past session's folder, only if it's still a local folder that can be used (FR-33, FR-35).
  historyFolder: async (sessionId) => {
    const entry = await history.find(sessionId);
    if (entry?.folder === null || entry?.folder === undefined) return null;
    const checked = await checkLocalFolder(entry.folder, driveType);
    // The recorded folder, once its resolved path passes the checks, so Resume runs where the
    // session was saved.
    return checked.ok ? entry.folder : null;
  },
  placeOf: (sessionId, listing) => history.placeOf(sessionId, listing),
  transcriptExists: (sessionId) => transcriptExists(sessionId),
  lastActivity: async (sessionId) =>
    (await history.find(sessionId))?.lastActivityAt ?? null,
  // On macOS and Linux, Stop and Delete record no leftover programs and say nothing about them,
  // and End leftover programs isn't offered (FR-46).
  ...(process.platform === "win32" ? { leftovers: leftoverHooks } : {}),
});
poller.start();

console.log(
  `cc-session-manager is running at http://${server.address}:${String(server.port)}`,
);
if (quiet) {
  // No one gets the first link, so it never works. A later start hands over a new one.
  server.limitLoginLink(0);
  console.log("Run cc-session-manager to open it, or with --stop to stop it.");
} else {
  console.log("Press Ctrl+C to stop.");
  // The first link always has a time limit, whether or not a browser opens (M1).
  server.limitLoginLink(PRINTED_LINK_MS);
  void openBrowser(server.loginUrl, {
    note: PRINTED_LINK_NOTE,
    beforePrint: () => {
      server.limitLoginLink(PRINTED_LINK_MS);
    },
    redirectFolder: dataFolder,
    lifetimeMs: PRINTED_LINK_MS,
  });
}

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  poller.stop();
  leftovers.stop();
  if (locked) removeLock(dataFolder, lock);
  // Every link dies with the dashboard, so its redirect files go too.
  sweepRedirectFiles(dataFolder, Infinity);
  void server.close().finally(() => process.exit(0));
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
// Closing the terminal on macOS and Linux, so the lock isn't left behind (review of #106).
if (process.platform !== "win32") process.on("SIGHUP", shutdown);
