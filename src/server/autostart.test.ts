import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AutostartOptions,
  installAutostart,
  lastingNodePath,
  launchAgent,
  removeAutostart,
  type RunProgram,
  savedEnvironment,
  systemdUnit,
} from "./autostart.js";
import { resolvePrograms } from "./programs.js";

const command = {
  node: "/usr/local/bin/node",
  cli: "/home/me/cc session/dist/server/cli.js",
};
const HOSTILE = `/a b/$HOME/100%/"q"/it's/<x>&amp;/back\\slash/;\`id\`/cli.js`;

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ccsm-autostart-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("what's saved for login (FR-52)", () => {
  it("keeps only the variables the tool needs, with a clean PATH", () => {
    expect(
      savedEnvironment({
        PATH: "/usr/bin:.::bin:/opt/x",
        CLAUDE_CONFIG_DIR: "/home/me/.claude2",
        XDG_STATE_HOME: "relative",
        CLAUDECODE: "1",
        ANTHROPIC_API_KEY: "secret",
      }),
    ).toEqual({
      PATH: "/usr/bin:/opt/x",
      CLAUDE_CONFIG_DIR: "/home/me/.claude2",
    });
  });

  it("uses Homebrew's lasting link to Node, only if it's the same one", () => {
    const node = "/opt/homebrew/Cellar/node@24/24.1.0/bin/node";
    const link = "/opt/homebrew/opt/node@24/bin/node";
    expect(lastingNodePath(node, () => node)).toBe(link);
    expect(lastingNodePath(node, (path) => path)).toBe(node);
    expect(
      lastingNodePath(node, () => {
        throw new Error("missing");
      }),
    ).toBe(node);
    expect(lastingNodePath("/usr/bin/node", () => "x")).toBe("/usr/bin/node");
  });

  it("escapes a LaunchAgent's values", () => {
    const text = launchAgent(
      { node: "/n", cli: HOSTILE, port: 5000 },
      { PATH: "/a&b" },
    );
    expect(text).toContain("/&lt;x&gt;&amp;amp;/");
    expect(text).toContain("<string>/a&amp;b</string>");
    expect(text).toMatch(
      /<string>--background<\/string>\s*<string>--port<\/string>\s*<string>5000<\/string>/,
    );
  });

  it("escapes a systemd unit's values", () => {
    const text = systemdUnit({ node: "/n", cli: HOSTILE }, { PATH: "/50%/$x" });
    expect(text).toContain(
      String.raw`ExecStart="/n" "/a b/$$HOME/100%%/\"q\"/it's/<x>&amp;/back\\slash/;` +
        '`id`/cli.js" "--background"\n',
    );
    expect(text).toContain('Environment="PATH=/50%%/$x"\n');
    expect(text).toContain("WantedBy=graphical-session.target");
    expect(text).toContain("KillMode=process");
  });

  // The systems' own checkers, on the runners that have them.
  it.runIf(process.platform === "darwin")("is a valid property list", () => {
    const file = join(home, "agent.plist");
    writeFileSync(
      file,
      launchAgent({ node: "/n", cli: HOSTILE }, { PATH: "/a&b" }),
    );
    const read = JSON.parse(
      execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", file], {
        encoding: "utf8",
      }),
    ) as { ProgramArguments: string[]; EnvironmentVariables: unknown };
    expect(read.ProgramArguments).toEqual(["/n", HOSTILE, "--background"]);
    expect(read.EnvironmentVariables).toEqual({ PATH: "/a&b" });
  });

  it.runIf(
    process.platform === "linux" && existsSync("/usr/bin/systemd-analyze"),
  )("is a unit systemd accepts", () => {
    const file = join(home, "cc-session-manager.service");
    writeFileSync(
      file,
      systemdUnit(
        { node: process.execPath, cli: HOSTILE },
        { PATH: "/50%/$x" },
      ),
    );
    // It exits with an error, and says why, for a unit it can't use.
    execFileSync("/usr/bin/systemd-analyze", ["--user", "verify", file], {
      env: { ...process.env, XDG_RUNTIME_DIR: home },
      stdio: "pipe",
    });
  });
});

describe.skipIf(process.platform === "win32")(
  "setting it up on macOS and Linux (FR-52)",
  () => {
    const options = (
      platform: NodeJS.Platform,
      run: RunProgram,
      extra: Partial<AutostartOptions> = {},
    ): AutostartOptions => ({
      command,
      powershell: null,
      platform,
      env: { PATH: "/usr/bin" },
      home,
      run,
      find: (name) => `/usr/bin/${name}`,
      ...extra,
    });

    it("writes a private LaunchAgent, replaces it, and deletes it", async () => {
      const run = vi.fn<RunProgram>(() => Promise.resolve(""));
      const file = join(home, "Library/LaunchAgents/cc-session-manager.plist");
      expect((await installAutostart(options("darwin", run))).ok).toBe(true);
      const again = options("darwin", run, {
        command: { ...command, port: 5000 },
      });
      expect((await installAutostart(again)).ok).toBe(true);
      expect(readFileSync(file, "utf8")).toContain("<string>5000</string>");
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect((await removeAutostart(options("darwin", run))).ok).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect((await removeAutostart(options("darwin", run))).message).toBe(
        "cc-session-manager wasn't set to start at login.",
      );
      expect(run).not.toHaveBeenCalled();
    });

    it("turns the Linux unit on and off through systemctl", async () => {
      const run = vi.fn<RunProgram>(() => Promise.resolve(""));
      const file = join(
        home,
        ".config/systemd/user/cc-session-manager.service",
      );
      expect((await installAutostart(options("linux", run))).ok).toBe(true);
      expect(existsSync(file)).toBe(true);
      expect((await removeAutostart(options("linux", run))).ok).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(
        run.mock.calls.map(([program, args]) => [program, ...args]),
      ).toEqual(
        [
          ["enable", "cc-session-manager.service"],
          ["disable", "cc-session-manager.service"],
          ["daemon-reload"],
        ].map((args) => ["/usr/bin/systemctl", "--user", ...args]),
      );
    });

    it("leaves nothing behind when systemctl is missing or fails", async () => {
      const failed: RunProgram = () => Promise.resolve(null);
      for (const extra of [{}, { find: () => null }]) {
        const result = await installAutostart(options("linux", failed, extra));
        expect(result.ok).toBe(false);
        expect(
          existsSync(
            join(home, ".config/systemd/user/cc-session-manager.service"),
          ),
        ).toBe(false);
      }
    });

    it("keeps an earlier setup when replacing it fails, and says so", async () => {
      const file = join(
        home,
        ".config/systemd/user/cc-session-manager.service",
      );
      await installAutostart(options("linux", () => Promise.resolve("")));
      const before = readFileSync(file, "utf8");
      const result = await installAutostart(
        options("linux", () => Promise.resolve(null), {
          command: { ...command, port: 5000 },
        }),
      );
      expect(result.ok).toBe(false);
      expect(result.message).toContain("The earlier setup is unchanged");
      expect(readFileSync(file, "utf8")).toBe(before);
      expect(existsSync(`${file}.new`)).toBe(false);
    });

    it("refuses a path with a control character", async () => {
      const result = await installAutostart(
        options("linux", () => Promise.resolve(""), {
          command: { ...command, cli: "/a\nExecStart=/bad" },
        }),
      );
      expect(result.ok).toBe(false);
      expect(existsSync(join(home, ".config"))).toBe(false);
    });
  },
);

describe.runIf(process.platform === "win32")(
  "the Startup shortcut on Windows (FR-52)",
  () => {
    const { powershell } = resolvePrograms();
    const readBack = (file: string) =>
      JSON.parse(
        execFileSync(
          powershell ?? "",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "[Console]::OutputEncoding = [Text.Encoding]::UTF8; $l = (New-Object -ComObject WScript.Shell).CreateShortcut($env:CCSM_FILE); ConvertTo-Json @($l.TargetPath, $l.Arguments)",
          ],
          { encoding: "utf8", env: { ...process.env, CCSM_FILE: file } },
        ),
      ) as [string, string];

    it("creates it, replaces it, and deletes it, with the paths as they are", async () => {
      const startupFolder = join(home, "Startup $x 'q'");
      mkdirSync(startupFolder);
      const file = join(startupFolder, "cc-session-manager.lnk");
      const options = (cli: string, port?: number): AutostartOptions => ({
        command: {
          node: "C:\\Program Files\\nodejs\\node.exe",
          cli,
          ...(port === undefined ? {} : { port }),
        },
        powershell,
        startupFolder,
      });
      const cli = "C:\\Users\\José\\it's $(x) `n & co\\cli.js";
      expect((await installAutostart(options(cli))).ok).toBe(true);
      expect((await installAutostart(options(cli, 5000))).ok).toBe(true);
      const [target, args] = readBack(file);
      expect(target.toLowerCase()).toMatch(/\\system32\\conhost\.exe$/);
      expect(args).toBe(
        `--headless "C:\\Program Files\\nodejs\\node.exe" "${cli}" --background --port 5000`,
      );
      // One that can't be replaced stays as it was, and the message says so.
      chmodSync(file, 0o444);
      const failed = await installAutostart(options(cli, 6000));
      expect(failed.ok).toBe(false);
      expect(failed.message).toContain("The earlier setup is unchanged");
      expect(readBack(file)[1]).toBe(args);
      chmodSync(file, 0o666);
      // Nor does a clean-up that fails, here with no usable temporary folder, hide the result.
      const notFolder = join(home, "file");
      writeFileSync(notFolder, "");
      const temp = join(notFolder, "temp");
      const noTemp = await installAutostart({
        ...options(cli, 6000),
        env: { ...process.env, TEMP: temp, TMP: temp },
      });
      expect(noTemp.ok).toBe(false);
      expect(noTemp.message).toContain("The earlier setup is unchanged");
      expect(readBack(file)[1]).toBe(args);
      expect((await removeAutostart(options(cli))).message).toContain(
        "no longer starts at login",
      );
      expect(existsSync(file)).toBe(false);
      expect((await removeAutostart(options(cli))).message).toContain(
        "wasn't set",
      );
    }, 60_000);

    it("says where to look when the script gives no answer", async () => {
      const result = await installAutostart({
        command: { node: "C:\\node.exe", cli: "C:\\x\\cli.js" },
        powershell,
        startupFolder: home,
        run: () => Promise.resolve(null),
      });
      expect(result.ok).toBe(false);
      expect(result.message).toContain("shell:startup");
    });

    it("refuses a path a shortcut can't hold safely", async () => {
      const run = vi.fn<RunProgram>();
      const result = await installAutostart({
        command: { node: "C:\\node.exe", cli: "C:\\100%PATH%\\cli.js" },
        powershell,
        startupFolder: home,
        run,
      });
      expect(result.ok).toBe(false);
      expect(run).not.toHaveBeenCalled();
    });
  },
);
