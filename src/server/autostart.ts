import { execFile } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, posix } from "node:path";
import {
  cleanPosixPath,
  findPosixProgram,
  isSafeProgramPath,
  sessionLaunchEnv,
} from "./programs.js";
import { hasRawControl } from "./text-checks.js";

const NAME = "cc-session-manager";
const UNIT = `${NAME}.service`;
const RUN_TIMEOUT_MS = 20_000;

/** What starts at login: this Node, this copy of the tool, and the port, if one was given. */
export interface AutostartCommand {
  node: string;
  cli: string;
  port?: number;
}

export interface AutostartResult {
  ok: boolean;
  message: string;
}

/** Runs a program with no shell. Gives its output, or null if it failed. */
export type RunProgram = (
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
) => Promise<string | null>;

export interface AutostartOptions {
  command: AutostartCommand;
  powershell: string | null;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  run?: RunProgram;
  find?: (name: string, env: NodeJS.ProcessEnv) => string | null;
  /** For tests: a folder to use in place of Windows' own Startup folder. */
  startupFolder?: string;
}

const runProgram: RunProgram = (file, args, env) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { env, timeout: RUN_TIMEOUT_MS, windowsHide: true, cwd: homedir() },
      (error, stdout) => {
        resolve(error === null ? stdout : null);
      },
    );
  });

function toolArguments(command: AutostartCommand): string[] {
  return [
    command.cli,
    "--background",
    ...(command.port === undefined ? [] : ["--port", String(command.port)]),
  ];
}

/**
 * Homebrew keeps Node in a folder named for its version, which an upgrade deletes, so its
 * version-free link is used when it leads to the same program.
 */
export function lastingNodePath(
  node: string,
  resolve: (path: string) => string = realpathSync,
): string {
  const match = /^(.*)\/Cellar\/([^/]+)\/[^/]+\/(.+)$/.exec(node);
  if (match === null) return node;
  const [, prefix = "", formula = "", rest = ""] = match;
  const link = `${prefix}/opt/${formula}/${rest}`;
  try {
    return resolve(link) === resolve(node) ? link : node;
  } catch {
    return node;
  }
}

/**
 * The variables the tool needs that a login item doesn't get from the user's shell: where to
 * find `claude`, and where Claude Code and the tool keep their files. Nothing else is saved.
 */
export function savedEnvironment(
  env: NodeJS.ProcessEnv,
): Record<string, string> {
  const saved: Record<string, string> = {};
  const path = cleanPosixPath(env.PATH);
  if (path !== "") saved.PATH = path;
  for (const name of ["CLAUDE_CONFIG_DIR", "XDG_STATE_HOME"]) {
    const value = env[name];
    if (value?.startsWith("/") === true) saved[name] = value;
  }
  return saved;
}

function xml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** The LaunchAgent for macOS. Programs the dashboard started outlive it (AbandonProcessGroup). */
export function launchAgent(
  command: AutostartCommand,
  env: Record<string, string>,
): string {
  const string = (value: string) => `<string>${xml(value)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${string(NAME)}
  <key>ProgramArguments</key>
  <array>
${[command.node, ...toolArguments(command)].map((value) => `    ${string(value)}`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env)
  .map(([key, value]) => `    <key>${key}</key>\n    ${string(value)}`)
  .join("\n")}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>AbandonProcessGroup</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
</dict>
</plist>
`;
}

/** Quoted for a unit file, where `%` starts a specifier. */
function unitQuote(text: string): string {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%")}"`;
}

/**
 * The systemd user unit for Linux. It starts with the desktop, so Open can start terminals, and
 * stopping it ends only the dashboard, not the terminals and sessions it started (KillMode).
 */
export function systemdUnit(
  command: AutostartCommand,
  env: Record<string, string>,
): string {
  // `$` would be read as a variable in an argument.
  const args = toolArguments(command).map((value) =>
    unitQuote(value).replace(/\$/g, "$$$$"),
  );
  return `[Unit]
Description=cc-session-manager dashboard
PartOf=graphical-session.target
After=graphical-session.target

[Service]
ExecStart=${[unitQuote(command.node), ...args].join(" ")}
${Object.entries(env)
  .map(([key, value]) => `Environment=${unitQuote(`${key}=${value}`)}\n`)
  .join("")}KillMode=process

[Install]
WantedBy=graphical-session.target
`;
}

/**
 * Creates the Startup shortcut, or deletes it. Every value comes in through a variable, never in
 * the script's text. The shortcut is made elsewhere and read back, in case a path was changed on
 * the way, and only then put in place, so a failure leaves an earlier one as it was.
 */
const STARTUP_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$folder = $env:CCSM_STARTUP
if (-not $folder) { $folder = [Environment]::GetFolderPath('Startup') }
if (-not $folder) { exit 1 }
$path = Join-Path $folder 'cc-session-manager.lnk'
if ($env:CCSM_MODE -eq 'remove') {
  if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force; 'removed' } else { 'none' }
  exit 0
}
$new = Join-Path ([IO.Path]::GetTempPath()) ('ccsm-' + [guid]::NewGuid().ToString('N') + '.lnk')
try {
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($new)
$link.TargetPath = $env:CCSM_TARGET
$link.Arguments = $env:CCSM_ARGUMENTS
$link.WorkingDirectory = $env:USERPROFILE
$link.Description = 'Starts the cc-session-manager dashboard'
$link.Save()
$saved = $shell.CreateShortcut($new)
if ($saved.TargetPath -ne $env:CCSM_TARGET -or $saved.Arguments -cne $env:CCSM_ARGUMENTS) { throw 'changed' }
[IO.File]::Copy($new, $path, $true)
'created'
} catch {
  if (Test-Path -LiteralPath $path) { 'kept' } else { 'failed' }
} finally {
  Remove-Item -LiteralPath $new -Force -ErrorAction SilentlyContinue
}
# Otherwise a failed clean-up would set the exit code, and the result above would be lost.
exit 0
`;

function windowsShortcut(options: AutostartOptions, mode: "create" | "remove") {
  const env = options.env ?? process.env;
  const run = options.run ?? runProgram;
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows";
  if (options.powershell === null) return Promise.resolve(null);
  const args = toolArguments(options.command);
  return run(
    options.powershell,
    ["-NoProfile", "-NonInteractive", "-Command", STARTUP_SCRIPT],
    {
      ...sessionLaunchEnv(env, "win32"),
      CCSM_MODE: mode,
      CCSM_STARTUP: options.startupFolder ?? "",
      // A console host with no window, since Node itself always gets one.
      CCSM_TARGET: join(root, "System32", "conhost.exe"),
      CCSM_ARGUMENTS: [
        "--headless",
        `"${options.command.node}"`,
        `"${args[0] ?? ""}"`,
        ...args.slice(1),
      ].join(" "),
    },
  ).then((output) => output?.trim() ?? null);
}

function entryPath(options: AutostartOptions): string {
  const home = options.home ?? homedir();
  if ((options.platform ?? process.platform) === "darwin") {
    return posix.join(home, "Library", "LaunchAgents", `${NAME}.plist`);
  }
  const config = (options.env ?? process.env).XDG_CONFIG_HOME;
  return posix.join(
    config?.startsWith("/") === true ? config : posix.join(home, ".config"),
    "systemd",
    "user",
    UNIT,
  );
}

async function systemctl(
  options: AutostartOptions,
  ...args: string[]
): Promise<boolean> {
  const env = options.env ?? process.env;
  const program = (options.find ?? findPosixProgram)("systemctl", env);
  if (program === null) return false;
  const output = await (options.run ?? runProgram)(
    program,
    ["--user", ...args],
    sessionLaunchEnv(env, "linux"),
  );
  return output !== null;
}

const INSTALLED =
  "cc-session-manager will start quietly when you next sign in to this computer. Run cc-session-manager to open the dashboard, --stop to stop it, and --remove-autostart to undo this. If you move this folder or Node.js, run --install-autostart again.";

/** What a failed setup left: the earlier one, or nothing. */
const left = (kept: boolean) =>
  kept
    ? "The earlier setup is unchanged, and still starts it."
    : "Nothing was set up.";

/**
 * Sets the dashboard to start at login (FR-52). It takes effect at the next one. If it fails, an
 * earlier setup stays as it was, and the message says so.
 */
export async function installAutostart(
  options: AutostartOptions,
): Promise<AutostartResult> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const { command } = options;
  if (platform === "win32") {
    if (![command.node, command.cli].every(isSafeProgramPath)) {
      return {
        ok: false,
        message:
          "The path to Node.js or to this folder has a character a shortcut can't hold safely (;, %, or \"), so nothing was changed.",
      };
    }
    const result = await windowsShortcut(options, "create");
    if (result === "created") return { ok: true, message: INSTALLED };
    const state =
      result === "kept" || result === "failed"
        ? left(result === "kept")
        : "To see whether an earlier one is there, press Windows+R and enter shell:startup.";
    return {
      ok: false,
      message: `Couldn't create the shortcut in the Startup folder. ${state}`,
    };
  }
  if (platform !== "darwin" && platform !== "linux") {
    return {
      ok: false,
      message: "Starting at login isn't available on this system.",
    };
  }
  const saved = savedEnvironment(env);
  if (
    [command.node, command.cli, ...Object.values(saved)].some((value) =>
      hasRawControl(value),
    ) ||
    command.node.includes("$")
  ) {
    return {
      ok: false,
      message:
        "A path to Node.js, this folder, or your settings has a character that can't be saved safely, so nothing was changed.",
    };
  }
  const path = entryPath(options);
  let earlier: string | null = null;
  try {
    earlier = readFileSync(path, "utf8");
  } catch {
    // Not set up before.
  }
  // Written beside it and moved over it, so a failure leaves the earlier one, and a link is
  // replaced rather than written through.
  const put = (text: string) => {
    const next = `${path}.new`;
    rmSync(next, { force: true });
    writeFileSync(next, text, { flag: "wx", mode: 0o600 });
    renameSync(next, path);
  };
  try {
    mkdirSync(posix.dirname(path), { recursive: true });
    put(
      platform === "darwin"
        ? launchAgent(command, saved)
        : systemdUnit(command, saved),
    );
  } catch {
    return {
      ok: false,
      message: `Couldn't write ${path}. ${left(earlier !== null)}`,
    };
  }
  if (platform === "linux" && !(await systemctl(options, "enable", UNIT))) {
    let kept = false;
    try {
      if (earlier === null) rmSync(path, { force: true });
      else {
        put(earlier);
        kept = true;
      }
    } catch {
      return {
        ok: false,
        message: `Couldn't turn on the systemd user unit. Delete ${path}.`,
      };
    }
    return {
      ok: false,
      message: `Couldn't turn on the systemd user unit. ${left(kept)} This needs systemd, and to be run from your own desktop session.`,
    };
  }
  return { ok: true, message: INSTALLED };
}

/** Undoes installAutostart. A dashboard that's running keeps running. */
export async function removeAutostart(
  options: AutostartOptions,
): Promise<AutostartResult> {
  const platform = options.platform ?? process.platform;
  const none = {
    ok: true,
    message: "cc-session-manager wasn't set to start at login.",
  };
  const removed = {
    ok: true,
    message:
      "cc-session-manager no longer starts at login. If it's running now, it keeps running until you stop it, with --stop.",
  };
  if (platform === "win32") {
    const result = await windowsShortcut(options, "remove");
    if (result === "removed") return removed;
    if (result === "none") return none;
    return {
      ok: false,
      message:
        "Couldn't delete the cc-session-manager shortcut from the Startup folder. Press Windows+R, enter shell:startup, and delete it there.",
    };
  }
  if (platform !== "darwin" && platform !== "linux") return none;
  const path = entryPath(options);
  try {
    if (platform === "linux") {
      await systemctl(options, "disable", UNIT);
      // In case systemctl couldn't: the link that turns the unit on.
      rmSync(
        posix.join(posix.dirname(path), "graphical-session.target.wants", UNIT),
        { force: true },
      );
    }
    rmSync(path);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? none
      : { ok: false, message: `Couldn't delete ${path}. Delete it yourself.` };
  }
  if (platform === "linux") await systemctl(options, "daemon-reload");
  return removed;
}
