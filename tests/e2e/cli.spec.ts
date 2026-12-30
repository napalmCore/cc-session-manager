import { expect, test } from "@playwright/test";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataDirectory } from "../../src/server/store.js";

const CLI = join(import.meta.dirname, "../../dist/server/cli.js");

let home: string;
let env: NodeJS.ProcessEnv;
let children: ChildProcess[];

test.beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ccsm-cli-"));
  children = [];
  // A home and data folder of its own, and no claude, browser, or display to find.
  env = {
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: home,
    XDG_STATE_HOME: join(home, "state"),
    PATH: home,
    ...(process.env.SystemRoot === undefined
      ? {}
      : { SystemRoot: process.env.SystemRoot }),
  };
});
test.afterEach(() => {
  for (const child of children) child.kill("SIGKILL");
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

function start(...args: string[]) {
  const child = spawn(process.execPath, [CLI, ...args], { env, cwd: home });
  children.push(child);
  const run = { output: "", code: undefined as number | null | undefined };
  const add = (chunk: Buffer) => {
    run.output += chunk.toString();
  };
  child.stdout.on("data", add);
  child.stderr.on("data", add);
  child.on("close", (code) => {
    run.code = code;
  });
  return run;
}

async function finished(...args: string[]) {
  const run = start(...args);
  await expect.poll(() => run.code, { timeout: 20_000 }).not.toBeUndefined();
  return run;
}

/** A port that was free a moment ago. */
const freePort = () =>
  new Promise<string>((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => {
        resolve(String(port));
      });
    });
  });

test("a quiet start opens and prints no sign-in link, and --stop stops it (FR-52)", async () => {
  test.setTimeout(60_000);
  const port = await freePort();
  const lock = join(
    dataDirectory(process.platform, env, home),
    "instance.json",
  );
  expect((await finished("--stop")).output).toContain("isn't running");

  const dashboard = start("--background", "--port", port);
  await expect
    .poll(() => dashboard.output, { timeout: 20_000 })
    .toContain("with --stop to stop it");
  expect(existsSync(lock)).toBe(true);

  // A second quiet start leaves the running one alone.
  const second = await finished("--background", "--port", port);
  expect(second.code).toBe(0);
  expect(second.output).toContain("already running");
  expect(dashboard.output + second.output).not.toContain("token=");
  expect(dashboard.code).toBeUndefined();

  const stop = await finished("--stop");
  expect(stop.output).toContain("cc-session-manager stopped.");
  expect(stop.code).toBe(0);
  await expect.poll(() => dashboard.code).toBe(0);
  expect(existsSync(lock)).toBe(false);
});

test("refuses options that don't go together (FR-52)", async () => {
  const both = await finished("--stop", "--install-autostart");
  expect(both.code).toBe(1);
  expect(both.output).toContain("Use only one of");
  const port = await finished("--stop", "--port", "5000");
  expect(port.code).toBe(1);
  expect(port.output).toContain("--port can't be used with --stop");
});
