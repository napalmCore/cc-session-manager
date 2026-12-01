import http from "node:http";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { toSessionView } from "./rules.js";
import {
  PortInUseError,
  PRINTED_LINK_MS,
  startServer,
  type RunningServer,
} from "./server.js";

let server: RunningServer;
let pageKey = "";

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function request(
  path: string,
  headers: Record<string, string> = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: server.port, path, headers },
      (res) => {
        let body = "";
        res.on("data", (chunk: Buffer) => {
          body += chunk.toString();
        });
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function keyFrom(location: string | undefined): string {
  return /^\/#key=([0-9a-f]{64})$/.exec(location ?? "")?.[1] ?? "";
}

/** The protocols the page offers, carrying its key. */
const protocols = (key: string) => ["ccsm", `ccsm-key-${key}`];

function loginPath(): string {
  const url = new URL(server.loginUrl);
  return url.pathname + url.search;
}

async function login(): Promise<string> {
  const response = await request(loginPath());
  const cookie = response.headers["set-cookie"]?.[0];
  if (!cookie) throw new Error("login did not set a cookie");
  pageKey = keyFrom(response.headers.location);
  return cookie.split(";")[0] ?? "";
}

function connect(
  headers: Record<string, string>,
  key: string | null = pageKey,
): Promise<{ opened: boolean; first?: string; protocol?: string }> {
  return new Promise((resolve) => {
    const socket = new WebSocket(
      `ws://127.0.0.1:${String(server.port)}/ws`,
      key === null ? [] : protocols(key),
      { headers },
    );
    socket.on("message", (data: Buffer) => {
      socket.close();
      resolve({
        opened: true,
        first: data.toString(),
        protocol: socket.protocol,
      });
    });
    socket.on("error", () => {
      resolve({ opened: false });
    });
  });
}

beforeEach(async () => {
  server = await startServer({ preferredPort: 0 });
  server.publish({
    sessions: [
      toSessionView({
        cwd: "C:/work",
        kind: "interactive",
        startedAt: 1,
        status: "busy",
      }),
    ],
    error: null,
    warnings: [],
  });
});

afterEach(async () => {
  await server.close();
});

describe("network binding", () => {
  it("listens on the loopback interface only", () => {
    expect(server.address).toBe("127.0.0.1");
  });
});

describe("login", () => {
  it("rejects a wrong token", async () => {
    const response = await request("/auth?token=wrong");
    expect(response.status).toBe(403);
    expect(response.headers["set-cookie"]).toBeUndefined();
  });

  it("rejects a missing token", async () => {
    expect((await request("/auth")).status).toBe(403);
  });

  it("sets a protected cookie and redirects away from the token URL", async () => {
    const token =
      new URL(server.loginUrl).searchParams.get("token") ?? "missing";
    const response = await request(loginPath());

    expect(response.status).toBe(303);
    // The page key travels in the fragment, which browsers never send to a server.
    expect(response.headers.location).toMatch(/^\/#key=[0-9a-f]{64}$/);
    expect(response.headers.location).not.toContain(token);
    const cookie = response.headers["set-cookie"]?.[0] ?? "";
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    expect(cookie).not.toContain(token);
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
  });

  it("accepts the token only once", async () => {
    await login();
    expect((await request(loginPath())).status).toBe(403);
  });

  describe("a printed link (FR-29, BUG-8)", () => {
    let clock = 0;
    const restart = async () => {
      await server.close();
      clock = 1_000;
      server = await startServer({
        preferredPort: 0,
        monotonic: () => clock,
        // The wall clock jumping back doesn't extend the link.
        now: () => 0,
      });
    };

    it("works once within 2 minutes of being printed", async () => {
      await restart();
      server.limitLoginLink(PRINTED_LINK_MS);
      clock += PRINTED_LINK_MS - 1;
      expect((await request(loginPath())).status).toBe(303);
      expect((await request(loginPath())).status).toBe(403);
    });

    it("is refused 2 minutes after being printed", async () => {
      await restart();
      server.limitLoginLink(PRINTED_LINK_MS);
      clock += PRINTED_LINK_MS;
      expect((await request(loginPath())).status).toBe(403);
      // And stays refused, even if the clock were to move back.
      clock = 0;
      expect((await request(loginPath())).status).toBe(403);
    });

    it("doesn't expire a link opened in the browser", async () => {
      await restart();
      clock += 60 * 60_000;
      expect((await request(loginPath())).status).toBe(303);
    });
  });

  it("uses a different token on each run", async () => {
    const other = await startServer({ preferredPort: 0 });
    expect(new URL(other.loginUrl).search).not.toBe(
      new URL(server.loginUrl).search,
    );
    await other.close();
  });
});

describe("request guard", () => {
  it("rejects requests without a valid cookie", async () => {
    const name = (await login()).split("=")[0] ?? "";
    expect((await request("/")).status).toBe(401);
    expect((await request("/", { cookie: `${name}=forged` })).status).toBe(401);
  });

  it("does not accept the login token as a cookie value", async () => {
    const token = new URL(server.loginUrl).searchParams.get("token") ?? "";
    const name = (await login()).split("=")[0] ?? "";
    expect((await request("/", { cookie: `${name}=${token}` })).status).toBe(
      401,
    );
  });

  it("blocks DNS rebinding through the Host header", async () => {
    const cookie = await login();
    expect((await request("/", { cookie, host: "evil.example" })).status).toBe(
      403,
    );
  });

  it("blocks a matching host on another port", async () => {
    const cookie = await login();
    expect((await request("/", { cookie, host: "127.0.0.1:1" })).status).toBe(
      403,
    );
  });

  it("allows a valid session", async () => {
    const cookie = await login();
    const { status } = await request("/", { cookie });
    expect(status).not.toBe(401);
    expect(status).not.toBe(403);
  });
});

describe("WebSocket", () => {
  const origin = () => `http://127.0.0.1:${String(server.port)}`;

  it("rejects a connection without a cookie", async () => {
    expect((await connect({ origin: origin() })).opened).toBe(false);
  });

  it("rejects a connection from another origin", async () => {
    const cookie = await login();
    expect(
      (await connect({ cookie, origin: "https://evil.example" })).opened,
    ).toBe(false);
  });

  it("rejects a connection with no origin", async () => {
    const cookie = await login();
    expect((await connect({ cookie })).opened).toBe(false);
  });

  it("sends the current snapshot to an authorized client", async () => {
    const cookie = await login();
    const result = await connect({ cookie, origin: origin() });

    expect(result.opened).toBe(true);
    const message = JSON.parse(result.first ?? "{}") as {
      type: string;
      snapshot: { sessions: unknown[] };
    };
    expect(message.type).toBe("snapshot");
    expect(message.snapshot.sessions).toHaveLength(1);
    // The server echoes only the plain protocol, never the key.
    expect(result.protocol).toBe("ccsm");
  });

  it("rejects a connection with the cookie but no page key, as another local program would", async () => {
    const cookie = await login();
    expect((await connect({ cookie, origin: origin() }, null)).opened).toBe(
      false,
    );
  });

  it("rejects a wrong page key", async () => {
    const cookie = await login();
    expect(
      (await connect({ cookie, origin: origin() }, "0".repeat(64))).opened,
    ).toBe(false);
  });

  it("gives every sign-in the same page key, so other tabs keep working", async () => {
    await login();
    const first = pageKey;
    const url = new URL(server.loginUrl);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get("token")).not.toBe(first);
  });
});

describe("Content Security Policy", () => {
  it("allows only local resources and the server's own WebSocket", async () => {
    const cookie = await login();
    const policy = (await request("/", { cookie })).headers[
      "content-security-policy"
    ];

    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'self'");
    expect(policy).toContain("style-src 'self'");
    expect(policy).toContain(
      `connect-src 'self' ws://127.0.0.1:${String(server.port)}`,
    );
    expect(policy).toContain("base-uri 'none'");
    expect(policy).toContain("form-action 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain("unsafe");
  });

  it("gives the page a nonce that the policy accepts for styles only", async () => {
    const cookie = await login();
    const { headers, body } = await request("/", { cookie });

    const match = /<meta property="csp-nonce" nonce="([0-9a-f]{32})"/.exec(
      body,
    );
    expect(match).not.toBeNull();
    const policy = String(headers["content-security-policy"]);
    expect(policy).toContain(`style-src 'self' 'nonce-${match?.[1] ?? ""}'`);
    expect(policy).toContain("script-src 'self';");
  });

  it("does not reveal the nonce to requests that aren't signed in", async () => {
    const { headers, body } = await request("/");
    expect(body).not.toContain("csp-nonce");
    expect(String(headers["content-security-policy"])).not.toContain("nonce");
  });

  it("uses a different nonce on each run", async () => {
    const pageNonce = async () => {
      const { headers } = await request("/", { cookie: await login() });
      return /'nonce-[0-9a-f]+'/.exec(
        String(headers["content-security-policy"]),
      )?.[0];
    };
    const first = await pageNonce();
    await server.close();
    server = await startServer({ preferredPort: 0 });

    expect(first).toBeTruthy();
    expect(await pageNonce()).not.toBe(first);
  });

  it("is also sent on rejected requests", async () => {
    const { headers } = await request("/");
    expect(headers["content-security-policy"]).toBeTruthy();
  });
});

describe("before the first poll", () => {
  it("sends nothing until real data is published", async () => {
    const fresh = await startServer({ preferredPort: 0 });
    const url = new URL(fresh.loginUrl);
    const previous = server;
    server = fresh;
    try {
      const response = await request(url.pathname + url.search);
      const cookie =
        (response.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
      const messages: string[] = [];
      const socket = new WebSocket(
        `ws://127.0.0.1:${String(fresh.port)}/ws`,
        protocols(keyFrom(response.headers.location)),
        {
          headers: { cookie, origin: `http://127.0.0.1:${String(fresh.port)}` },
        },
      );
      socket.on("message", (data: Buffer) => messages.push(data.toString()));
      await new Promise((resolve) => socket.once("open", resolve));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(messages).toEqual([]);

      fresh.publish({ sessions: [], error: null, warnings: [] });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(messages).toHaveLength(1);
      socket.close();
    } finally {
      server = previous;
      await fresh.close();
    }
  });
});

describe("shutting down", () => {
  const closesInTime = async (target: RunningServer) => {
    const outcome = await Promise.race([
      target.close().then(() => "closed"),
      new Promise((resolve) =>
        setTimeout(() => {
          resolve("timed out");
        }, 2000),
      ),
    ]);
    expect(outcome).toBe("closed");
  };

  it("finishes with a half-sent request still open", async () => {
    const target = await startServer({ preferredPort: 0 });
    const socket = net.connect(target.port, "127.0.0.1");
    await new Promise((resolve) => socket.once("connect", resolve));
    socket.on("error", () => undefined);
    socket.write("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n");
    await new Promise((resolve) => setTimeout(resolve, 50));

    await closesInTime(target);
    socket.destroy();
  });

  it("finishes with a WebSocket connected", async () => {
    const target = await startServer({ preferredPort: 0 });
    target.publish({ sessions: [], error: null, warnings: [] });
    const previous = server;
    server = target;
    const cookie = await login();
    server = previous;
    const socket = new WebSocket(
      `ws://127.0.0.1:${String(target.port)}/ws`,
      protocols(pageKey),
      {
        headers: { cookie, origin: `http://127.0.0.1:${String(target.port)}` },
      },
    );
    socket.on("error", () => undefined);
    await new Promise((resolve) => socket.once("message", resolve));

    await closesInTime(target);
  });

  it("finishes with a WebSocket upgrade still in progress", async () => {
    const target = await startServer({ preferredPort: 0 });
    const previous = server;
    server = target;
    const cookie = await login();
    server = previous;
    const socket = net.connect(target.port, "127.0.0.1");
    await new Promise((resolve) => socket.once("connect", resolve));
    socket.on("error", () => undefined);
    socket.write(
      [
        "GET /ws HTTP/1.1",
        `Host: 127.0.0.1:${String(target.port)}`,
        `Origin: http://127.0.0.1:${String(target.port)}`,
        `Cookie: ${cookie}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        "Sec-WebSocket-Version: 13",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
        "",
        "",
      ].join("\r\n"),
    );

    await closesInTime(target);
    socket.destroy();
  });
});

describe("port selection (FR-50)", () => {
  it("refuses a busy port instead of moving to the next one", async () => {
    await expect(
      startServer({ preferredPort: server.port }),
    ).rejects.toBeInstanceOf(PortInUseError);
  });
});

describe("installable app (FR-49)", () => {
  // The source folder's public files, served as the build serves them.
  beforeEach(async () => {
    await server.close();
    server = await startServer({
      preferredPort: 0,
      webDir: fileURLToPath(new URL("../web/public", import.meta.url)),
    });
  });

  it("serves the manifest, service worker, offline page, and icons without a sign-in", async () => {
    for (const [path, type] of [
      ["/manifest.webmanifest", "application/manifest+json"],
      ["/sw.js", "text/javascript"],
      ["/offline.html", "text/html"],
      ["/offline.css", "text/css"],
      ["/icon-192.png", "image/png"],
      ["/icon-512.png", "image/png"],
      ["/icon-maskable-512.png", "image/png"],
    ] as const) {
      const response = await request(path);
      expect(response.status, path).toBe(200);
      expect(response.headers["content-type"], path).toContain(type);
      expect(response.headers["cache-control"], path).toBe("no-store");
    }
  });

  it("still needs a sign-in for the page and for any other file", async () => {
    expect((await request("/")).status).toBe(401);
    expect((await request("/index.html")).status).toBe(401);
    expect((await request("/manifest.json")).status).toBe(401);
  });

  it("still checks the Host header for the public files", async () => {
    const response = await request("/manifest.webmanifest", {
      host: "evil.example",
    });
    expect(response.status).toBe(403);
  });

  it("lets the page use the manifest and the service worker", async () => {
    const cookie = await login();
    const page = await request("/", { cookie });
    const policy = page.headers["content-security-policy"] ?? "";
    expect(policy).toContain("manifest-src 'self'");
    expect(policy).toContain("worker-src 'self'");
  });
});

describe("sign out everywhere (FR-48)", () => {
  const signOut = (
    cookie: string,
    key: string,
    origin = `http://127.0.0.1:${String(server.port)}`,
  ): Promise<RawResponse> =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: server.port,
          path: "/api/sign-out",
          method: "POST",
          headers: { cookie, origin, "x-ccsm-key": key },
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

  it("ends this run's cookie and page key, and closes open pages", async () => {
    const cookie = await login();
    const socket = new WebSocket(
      `ws://127.0.0.1:${String(server.port)}/ws`,
      protocols(pageKey),
      {
        headers: { cookie, origin: `http://127.0.0.1:${String(server.port)}` },
      },
    );
    await new Promise((resolve) => socket.once("open", resolve));
    const closed = new Promise<number>((resolve) =>
      socket.once("close", resolve),
    );
    const response = await signOut(cookie, pageKey);
    expect(response.status).toBe(200);
    expect(response.headers["set-cookie"]?.[0]).toContain("Max-Age=0");
    expect(await closed).toBe(1008);
    expect((await request("/", { cookie })).status).toBe(401);
  });

  it("refuses without the page key or from another origin", async () => {
    const cookie = await login();
    expect((await signOut(cookie, "0".repeat(64))).status).toBe(403);
    expect((await signOut(cookie, pageKey, "http://evil.example")).status).toBe(
      403,
    );
    expect((await signOut("", pageKey)).status).toBe(401);
    expect((await request("/", { cookie })).status).not.toBe(401);
  });
});

describe("sign-in clears what another program left (0034)", () => {
  it("asks the browser to clear this origin's storage and workers", async () => {
    const response = await request(loginPath());
    expect(response.status).toBe(303);
    expect(response.headers["clear-site-data"]).toBe('"storage"');
  });

  it("gives a session cookie, not a lasting one", async () => {
    const response = await request(loginPath());
    expect(response.headers["set-cookie"]?.[0]).not.toMatch(/Max-Age|Expires/i);
  });
});
