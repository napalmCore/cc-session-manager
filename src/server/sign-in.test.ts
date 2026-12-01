import http from "node:http";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { startServer, type RunningServer } from "./server.js";
import {
  fileSignIn,
  memorySignIn,
  readSignIn,
  resetSignIn,
  SIGN_IN_MS,
  signInPath,
} from "./sign-in.js";

const DAY = 24 * 60 * 60 * 1000;
let folder = "";
let clock = 0;
const now = () => clock;
const noErrors = (message: string) => {
  throw new Error(message);
};

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "ccsm-sign-in-"));
  clock = 1_000_000;
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("the saved sign-in (FR-48)", () => {
  it("is made once and read back by the next start", () => {
    const first = fileSignIn(folder, noErrors, now).current();
    expect(first.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(first.pageKey).toMatch(/^[0-9a-f]{64}$/);
    expect(first.secret).not.toBe(first.pageKey);
    expect(fileSignIn(folder, noErrors, now).current()).toEqual(first);
  });

  it.skipIf(process.platform === "win32")(
    "is readable only by the user",
    () => {
      fileSignIn(folder, noErrors, now);
      expect(statSync(signInPath(folder)).mode & 0o777).toBe(0o600);
    },
  );

  it("leaves no temporary files behind", () => {
    const store = fileSignIn(folder, noErrors, now);
    store.renew();
    store.rotate();
    expect(readdirSync(folder)).toEqual(["sign-in.json"]);
  });

  it("ends 30 days after the last sign-in link, and a link renews it", () => {
    const store = fileSignIn(folder, noErrors, now);
    const first = store.current();
    expect(store.expiresAt()).toBe(clock + SIGN_IN_MS);
    clock += 20 * DAY;
    store.renew();
    expect(store.expiresAt()).toBe(clock + SIGN_IN_MS);
    clock += 29 * DAY;
    expect(fileSignIn(folder, noErrors, now).current().secret).toBe(
      first.secret,
    );
    clock += 2 * DAY;
    expect(readSignIn(folder, clock)).toBeNull();
    expect(fileSignIn(folder, noErrors, now).current().secret).not.toBe(
      first.secret,
    );
  });

  it("is replaced if it runs out while the tool is running", () => {
    const store = fileSignIn(folder, noErrors, now);
    const first = store.current().secret;
    clock += SIGN_IN_MS;
    expect(store.current().secret).not.toBe(first);
  });

  it("doesn't trust a sign-in from the future", () => {
    fileSignIn(folder, noErrors, now);
    clock -= 2 * 60_000;
    expect(readSignIn(folder, clock)).toBeNull();
  });

  it("is replaced when the file is damaged or has extra fields", () => {
    writeFileSync(signInPath(folder), "not json");
    expect(readSignIn(folder, clock)).toBeNull();
    const record = fileSignIn(folder, noErrors, now).current();
    writeFileSync(
      signInPath(folder),
      JSON.stringify({ ...record, extra: true }),
    );
    expect(readSignIn(folder, clock)).toBeNull();
  });

  it("is new after signing out everywhere or a reset", () => {
    const store = fileSignIn(folder, noErrors, now);
    const first = store.current();
    store.rotate();
    const second = store.current();
    expect(second.secret).not.toBe(first.secret);
    expect(second.pageKey).not.toBe(first.pageKey);
    expect(readSignIn(folder, clock)).toEqual(second);
    resetSignIn(folder);
    expect(readSignIn(folder, clock)).toBeNull();
  });

  it("still works for this run when it can't be saved", () => {
    const blocked = join(folder, "file");
    writeFileSync(blocked, "");
    const errors: string[] = [];
    // A folder path that is really a file can't be written to.
    const store = fileSignIn(blocked, (message) => errors.push(message), now);
    expect(store.current().secret).toMatch(/^[0-9a-f]{64}$/);
    expect(errors[0]).toContain("will end when the tool stops");
  });

  it("is per run in memory, as before, when no folder is given", () => {
    const store = memorySignIn(now);
    const first = store.current();
    store.rotate();
    expect(store.current().secret).not.toBe(first.secret);
  });
});

describe("the server's sign-in (FR-48)", () => {
  let server: RunningServer;
  const servers: RunningServer[] = [];

  const start = async () => {
    server = await startServer({
      preferredPort: 0,
      signIn: fileSignIn(folder, noErrors, now),
      now,
    });
    servers.push(server);
    return server;
  };

  afterEach(async () => {
    for (const one of servers.splice(0)) await one.close();
  });

  const request = (
    target: RunningServer,
    path: string,
    headers: Record<string, string> = {},
    method = "GET",
  ): Promise<{
    status: number;
    headers: http.IncomingHttpHeaders;
    body: string;
  }> =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: target.port,
          path,
          method,
          // A fresh connection each time, so a restarted server is really asked.
          agent: false,
          headers: { host: `127.0.0.1:${String(target.port)}`, ...headers },
        },
        (res) => {
          let body = "";
          res.on("data", (chunk: Buffer) => {
            body += chunk.toString();
          });
          res.on("end", () => {
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body,
            });
          });
        },
      );
      req.on("error", reject);
      req.end();
    });

  const signIn = async (target: RunningServer) => {
    const url = new URL(target.loginUrl);
    const response = await request(target, url.pathname + url.search);
    const setCookie = response.headers["set-cookie"]?.[0] ?? "";
    return {
      setCookie,
      cookie: setCookie.split(";")[0] ?? "",
      key: /^\/#key=([0-9a-f]{64})$/.exec(response.headers.location ?? "")?.[1],
    };
  };

  const signOut = (
    target: RunningServer,
    cookie: string,
    key: string | undefined,
    origin = `http://127.0.0.1:${String(target.port)}`,
  ) =>
    request(
      target,
      "/api/sign-out",
      { cookie, origin, "x-ccsm-key": key ?? "" },
      "POST",
    );

  it("gives the cookie a 30-day lifetime", async () => {
    const { setCookie } = await signIn(await start());
    expect(setCookie).toContain(`Max-Age=${String(SIGN_IN_MS / 1000)}`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
  });

  it("keeps working after the tool restarts, with the same page key", async () => {
    const first = await start();
    const { cookie, key } = await signIn(first);
    const port = first.port;
    await first.close();
    servers.length = 0;
    server = await startServer({
      preferredPort: port,
      signIn: fileSignIn(folder, noErrors, now),
      now,
    });
    servers.push(server);
    expect((await request(server, "/", { cookie })).status).not.toBe(401);
    const signed = await signIn(server);
    expect(signed.key).toBe(key);
  });

  it("stops working after 30 days with no new sign-in link", async () => {
    const target = await start();
    const { cookie } = await signIn(target);
    clock += SIGN_IN_MS;
    expect((await request(target, "/", { cookie })).status).toBe(401);
  });

  it("signs out everywhere: old cookies and page keys stop working", async () => {
    const target = await start();
    const { cookie, key } = await signIn(target);
    const socket = new WebSocket(
      `ws://127.0.0.1:${String(target.port)}/ws`,
      ["ccsm", `ccsm-key-${key ?? ""}`],
      {
        headers: { cookie, origin: `http://127.0.0.1:${String(target.port)}` },
      },
    );
    await new Promise((resolve) => socket.once("open", resolve));
    const closed = new Promise<number>((resolve) =>
      socket.once("close", resolve),
    );

    const response = await signOut(target, cookie, key);
    expect(response.status).toBe(200);
    expect(response.headers["set-cookie"]?.[0]).toContain("Max-Age=0");
    expect(await closed).toBe(1008);
    expect((await request(target, "/", { cookie })).status).toBe(401);
    expect(readSignIn(folder, clock)?.pageKey).not.toBe(key);
  });

  it("refuses to sign out without the page key or from another origin", async () => {
    const target = await start();
    const { cookie, key } = await signIn(target);
    expect((await signOut(target, cookie, "0".repeat(64))).status).toBe(403);
    expect(
      (await signOut(target, cookie, key, "http://evil.example")).status,
    ).toBe(403);
    expect((await signOut(target, "", key)).status).toBe(401);
    expect((await request(target, "/", { cookie })).status).not.toBe(401);
  });

  it("never sends the saved secret in the page", async () => {
    const target = await start();
    const { cookie } = await signIn(target);
    const saved = JSON.parse(readFileSync(signInPath(folder), "utf8")) as {
      secret: string;
    };
    const page = await request(target, "/", { cookie });
    expect(page.body).not.toContain(saved.secret);
  });
});
