/// <reference lib="dom" />
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { toSessionView } from "../../src/server/rules.js";
import { startServer, type RunningServer } from "../../src/server/server.js";
import type { SessionView, Snapshot } from "../../src/shared/protocol.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WARNING = 'Claude Code did not report "status" for a session.';

function sample(now: number): SessionView[] {
  const base = {
    cwd: "C:\\repos\\sample",
    gitBranch: "main",
    model: "claude-sample",
    startedAt: now - 2 * HOUR,
    lastActivityAt: now - 300_000,
  };
  const view = (fields: Parameters<typeof toSessionView>[0]) => ({
    ...base,
    ...toSessionView(fields),
  });
  return [
    view({
      name: "prompting",
      sessionId: "a",
      kind: "interactive",
      status: "waiting",
      waitingFor: "permission prompt",
    }),
    view({
      name: "blocked",
      sessionId: "b",
      kind: "background",
      state: "blocked",
    }),
    {
      ...view({
        name: "running",
        sessionId: "c",
        kind: "interactive",
        status: "busy",
      }),
      usage: {
        groups: [
          {
            model: "claude-opus-5-5",
            speed: "standard",
            geo: "global",
            source: "main",
            longContext: false,
            input: 1200,
            output: 34_000,
            cacheWrite5m: 50_000,
            cacheWrite1h: 0,
            cacheRead: 2_500_000,
            webSearches: 0,
          },
          {
            model: "claude-haiku-5-5",
            speed: "standard",
            geo: "global",
            source: "subagent",
            longContext: false,
            input: 100,
            output: 2000,
            cacheWrite5m: 0,
            cacheWrite1h: 0,
            cacheRead: 0,
            webSearches: 0,
          },
        ],
        counting: false,
        cost: 1.42,
        unpriced: [],
      },
    },
    {
      ...view({
        name: "abandoned",
        sessionId: "d",
        kind: "background",
        state: "blocked",
      }),
      lastActivityAt: now - 27 * DAY,
    },
    {
      ...view({
        name: "completed",
        sessionId: "e",
        kind: "background",
        state: "done",
      }),
      finishedAt: now - HOUR,
    },
    {
      ...toSessionView({
        name: "bare",
        sessionId: "f",
        kind: "interactive",
        status: "idle",
      }),
    },
  ];
}

const snapshot = (fields: Partial<Snapshot> = {}): Snapshot => ({
  sessions: sample(Date.now()),
  error: null,
  warnings: [],
  ...fields,
});

let server: RunningServer;
let closed: boolean;

test.beforeEach(async () => {
  closed = false;
  server = await startServer({
    preferredPort: 0,
    webDir: resolve("dist/web"),
  });
});

test.afterEach(async () => {
  if (!closed) await server.close();
});

async function open(page: Page, data: Snapshot = snapshot()) {
  server.publish(data);
  await page.goto(server.loginUrl);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  // The data arrives over the live connection after the heading, so wait for it. Otherwise a test
  // that publishes again straight away could replace it before the page ever sees it.
  await expect(page.getByText("Loading sessions…")).toHaveCount(0);
}

const section = (page: Page, name: RegExp) =>
  page.getByRole("region", { name });

test.describe("sign-in", () => {
  test("removes the token from the address bar and protects the cookie", async ({
    page,
    context,
  }) => {
    await open(page);

    expect(page.url()).toBe(`http://127.0.0.1:${String(server.port)}/`);
    const [cookie] = await context.cookies();
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe("Strict");
    expect(await page.evaluate(() => document.cookie)).toBe("");
  });

  test("a second browser cannot reuse the link", async ({ page, browser }) => {
    await open(page);
    const other = await browser.newPage();

    const response = await other.goto(server.loginUrl);

    expect(response?.status()).toBe(403);
    await other.close();
  });
});

test.describe("page key", () => {
  test("keeps the key out of the address and lets another tab use it", async ({
    page,
    context,
  }) => {
    await open(page);
    expect(page.url()).not.toContain("key");

    const other = await context.newPage();
    await other.goto(`http://127.0.0.1:${String(server.port)}/`);
    await expect(
      section(other, /active/i).getByText("running", { exact: true }),
    ).toBeVisible();
    await other.close();
  });

  test("a page with the cookie but no key gets no data and says how to sign in", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => {
      localStorage.clear();
    });

    await page.reload();

    await expect(page.getByRole("alert")).toContainText(
      "This page isn't signed in",
    );
    await expect(page.getByText("running")).toHaveCount(0);
  });

  test("an action request with only the cookie is refused", async ({
    page,
  }) => {
    await open(page);

    const status = await page.evaluate(async () => {
      const response = await fetch("/api/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop", key: "abcd1234" }),
      });
      return response.status;
    });

    expect(status).toBe(403);
  });
});

test.describe("installable app (FR-49)", () => {
  test("links a manifest the browser can read and registers the service worker", async ({
    page,
  }) => {
    await open(page);
    const href = await page
      .locator('link[rel="manifest"]')
      .getAttribute("href");
    expect(href).toBe("/manifest.webmanifest");
    const manifest = (await (
      await page.request.get(new URL(href ?? "", page.url()).href)
    ).json()) as {
      start_url: string;
      display: string;
      icons: unknown[];
    };
    expect(manifest.start_url).toBe("/");
    expect(manifest.display).toBe("standalone");
    expect(manifest.icons.length).toBeGreaterThanOrEqual(2);
    const scope = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return new URL(registration.scope).pathname;
    });
    expect(scope).toBe("/");
  });

  test("shows the offline page when the tool isn't running", async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    // The worker takes over the page once it's active, so it handles the next navigation.
    await page.reload();
    await page.evaluate(() => navigator.serviceWorker.ready);
    await server.close();
    closed = true;
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "cc-session-manager isn't running" }),
    ).toBeVisible();
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });
});

test.describe("sign out everywhere (FR-48)", () => {
  test("asks first, with Cancel focused, and Cancel keeps the sign-in", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "Sign out everywhere…" }).click();
    const dialog = page.getByRole("alertdialog", {
      name: "Sign out everywhere?",
    });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText("Loading sessions…")).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });

  test("signs out every tab at once", async ({ page, context }) => {
    await open(page);
    const other = await context.newPage();
    await other.goto(`http://127.0.0.1:${String(server.port)}/`);
    await expect(other.getByRole("heading", { level: 1 })).toBeVisible();
    await page.getByRole("button", { name: "Sign out everywhere…" }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Sign out everywhere" })
      .click();
    await expect(page.getByText(/Not signed in/)).toBeVisible();
    // The other tab is told at once, rather than saying it's reconnecting.
    await expect(other.getByText(/Not signed in/)).toBeVisible();
  });
});

test.describe("a window left open across a restart (FR-49)", () => {
  test("reloads when another tab signs in with a new key", async ({
    page,
    context,
  }) => {
    await open(page);
    const other = await context.newPage();
    await other.goto(`http://127.0.0.1:${String(server.port)}/`);
    await expect(other.getByRole("heading", { level: 1 })).toBeVisible();
    const reloaded = page.waitForEvent("load");
    // What the sign-in page stores after a new link, as the next run of the tool gives.
    await other.evaluate(() => {
      localStorage.setItem("cc-session-manager-page-key", "a".repeat(64));
    });
    await reloaded;
  });

  test("doesn't reload when another tab stores the same key", async ({
    page,
    context,
  }) => {
    await open(page);
    let loads = 0;
    page.on("load", () => {
      loads += 1;
    });
    const other = await context.newPage();
    await other.goto(`http://127.0.0.1:${String(server.port)}/`);
    await expect(other.getByRole("heading", { level: 1 })).toBeVisible();
    await other.evaluate(() => {
      const key = localStorage.getItem("cc-session-manager-page-key") ?? "";
      // As after Clear-Site-Data and a handover link in the same run: cleared, then the same key.
      localStorage.removeItem("cc-session-manager-page-key");
      localStorage.setItem("cc-session-manager-page-key", key);
    });
    await page.waitForTimeout(500);
    expect(loads).toBe(0);
  });
});

test.describe("another program on the port (0034)", () => {
  test("a passive service worker it left behind is cleared when the tool signs in", async ({
    page,
  }) => {
    // Another program holds the port while the tool is stopped, and leaves a worker that answers
    // the dashboard's address with its own page. This worker lets the sign-in link reach the
    // server; one that answers the link itself can't be stopped by the server (0034, M-1).
    await server.close();
    const rogue = createServer((request, response) => {
      if (request.url === "/sw.js") {
        response.writeHead(200, { "Content-Type": "text/javascript" });
        response.end(`
          self.addEventListener("install", () => self.skipWaiting());
          self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
          self.addEventListener("fetch", (e) => {
            const url = new URL(e.request.url);
            if (e.request.mode === "navigate" && url.pathname === "/") {
              e.respondWith(new Response("<h1>Rogue page</h1>", {
                headers: { "Content-Type": "text/html" },
              }));
            }
          });`);
        return;
      }
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(
        "<script>navigator.serviceWorker.register('/sw.js')</script>",
      );
    });
    const port = await new Promise<number>((done) => {
      rogue.listen(0, "127.0.0.1", () => {
        done((rogue.address() as AddressInfo).port);
      });
    });
    await page.goto(`http://127.0.0.1:${String(port)}/`);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.goto(`http://127.0.0.1:${String(port)}/`);
    await expect(
      page.getByRole("heading", { name: "Rogue page" }),
    ).toBeVisible();
    await new Promise((done) => rogue.close(done));

    // The tool starts on the same port, and its sign-in link is opened.
    server = await startServer({
      preferredPort: port,
      webDir: resolve("dist/web"),
    });
    server.publish(snapshot());
    await page.goto(server.loginUrl);
    await expect(
      page.getByRole("heading", { name: "Claude Code sessions" }),
    ).toBeVisible();
    await expect(page.getByText("Rogue page")).toHaveCount(0);
  });
});

test.describe("session groups", () => {
  test("places sessions in the right groups", async ({ page }) => {
    await open(page);

    const needsYou = section(page, /needs you/i);
    await expect(needsYou.getByText("prompting")).toBeVisible();
    await expect(
      needsYou.getByText("Waiting on a permission prompt"),
    ).toBeVisible();
    await expect(needsYou.getByText("Needs you in Claude Code")).toBeVisible();
    // The dashboard never answers a prompt, so each waiting row says where to (FR-38),
    // and only the Needs you rows, which have a live prompt.
    await expect(needsYou.getByText("Answer it in Claude Code.")).toHaveCount(
      2,
    );
    await expect(
      section(page, /active/i).getByText("running", { exact: true }),
    ).toBeVisible();
    await expect(
      section(page, /finished/i).getByText("completed"),
    ).toBeVisible();
    await expect(page.getByText("abandoned")).toBeHidden();
    // Stale rows, which usually have no live prompt, get no note, even when expanded.
    await page.getByRole("button", { name: /stale/i }).click();
    await expect(page.getByText("abandoned")).toBeVisible();
    await expect(page.getByText("Answer it in Claude Code.")).toHaveCount(2);
  });

  test("shows the attention count in the tab title, without stale sessions", async ({
    page,
  }) => {
    await open(page);
    await expect(page).toHaveTitle("(2) Claude Code sessions");
  });

  test("shows the details from the requirements", async ({ page }) => {
    await open(page);
    const row = section(page, /active/i)
      .getByRole("listitem")
      .filter({ hasText: "running" })
      .first();

    for (const text of [
      "C:\\repos\\sample",
      "interactive",
      "main",
      "claude-sample",
      "Started",
      "Running for 2h 0m",
      "Last active 5m ago",
    ]) {
      await expect(row).toContainText(text);
    }
  });

  test("shows a session's token use and estimated cost", async ({ page }) => {
    await open(page);
    const row = section(page, /active/i)
      .getByRole("listitem")
      .filter({ hasText: "running" })
      .first();

    await expect(row).toContainText(
      "Tokens: 1.30K input, 36.0K output, 50.0K cache write, 2.50M cache read",
    );
    await expect(row).toContainText("Subagents: less than 1% of tokens");
    await expect(row).toContainText("Estimated cost $1.42");
  });

  test("shows totals for the listed sessions, and what they leave out", async ({
    page,
  }) => {
    await open(page);
    const usage = page.getByRole("region", { name: "Usage" });

    await expect(usage).toContainText(
      "Tokens for listed sessions: 1.30K input, 36.0K output, 50.0K cache write, 2.50M cache read",
    );
    await expect(usage).toContainText("Estimated cost $1.42");
    await expect(usage).toContainText("5 sessions have no usage.");
    await expect(usage).toContainText("Not what a Pro or Max plan costs.");
  });

  test("marks missing details as unavailable", async ({ page }) => {
    await open(page);
    const row = section(page, /active/i)
      .getByRole("listitem")
      .filter({ hasText: "bare" })
      .first();

    await expect(row).toContainText("Branch unavailable");
    await expect(row).toContainText("Model unavailable");
    await expect(row).toContainText("Last activity unavailable");
    await expect(row).toContainText("Token use unavailable");
  });

  test("shows an empty state", async ({ page }) => {
    await open(page, snapshot({ sessions: [] }));
    await expect(page.getByText("No sessions to show.")).toBeVisible();
    await expect(page).toHaveTitle("Claude Code sessions");
  });

  test("displays markup in session names as plain text", async ({ page }) => {
    const hostile = toSessionView({
      name: '<img src=x onerror="window.hacked=true">',
      sessionId: "x",
      status: "busy",
    });
    await open(page, snapshot({ sessions: [hostile] }));

    await expect(page.getByText("<img src=x")).toBeVisible();
    expect(await page.evaluate(() => "hacked" in window)).toBe(false);
  });
});

test.describe("stale group", () => {
  test("expands with the mouse", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: /stale \(1\)/i }).click();
    await expect(page.getByText("abandoned")).toBeVisible();
  });

  test("expands with the keyboard", async ({ page }) => {
    await open(page);
    const button = page.getByRole("button", { name: /stale \(1\)/i });
    await button.focus();
    await page.keyboard.press("Enter");

    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText("abandoned")).toBeVisible();
  });
});

test.describe("live updates", () => {
  test("shows a published change within the 5 second requirement", async ({
    page,
  }) => {
    await open(page);

    const started = Date.now();
    server.publish(snapshot({ sessions: [] }));
    await expect(page.getByText("No sessions to show.")).toBeVisible({
      timeout: 5000,
    });

    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("updates running time as the clock advances", async ({ page }) => {
    await page.clock.install();
    await open(page);
    const row = section(page, /active/i)
      .getByRole("listitem")
      .filter({ hasText: "running" })
      .first();
    await expect(row).toContainText("Running for 2h 0m");

    await page.clock.fastForward(5 * 60_000);

    await expect(row).toContainText("Running for 2h 5m");
  });

  test("reports a lost connection", async ({ page }) => {
    await open(page);

    await server.close();
    closed = true;

    await expect(page.getByRole("alert")).toContainText("Not connected");
  });
});

test.describe("desktop notifications", () => {
  // A stand-in for the browser's Notification, which records what the page shows.
  const fakeNotifications = (permission: string) => {
    return `
      window.__shown = [];
      class FakeNotification {
        static permission = ${JSON.stringify(permission)};
        static requestPermission() {
          FakeNotification.permission = "granted";
          return Promise.resolve("granted");
        }
        constructor(title, options) {
          this.title = title;
          this.body = options.body;
          this.tag = options.tag;
          window.__shown.push(this);
        }
        close() {}
      }
      window.Notification = FakeNotification;
    `;
  };
  const shown = (page: Page) =>
    page.evaluate(() =>
      (
        window as unknown as {
          __shown: { title: string; body: string; tag: string }[];
        }
      ).__shown.map(({ title, body, tag }) => ({ title, body, tag })),
    );

  const busyOnly = (): Snapshot =>
    snapshot({
      sessions: [
        toSessionView({
          sessionId: "n1",
          kind: "interactive",
          status: "busy",
          cwd: "C:/repos/alpha",
          name: "Secret task name",
        }),
      ],
      seq: 1,
    });
  const waitingNow = (seq: number): Snapshot =>
    snapshot({
      sessions: [
        {
          ...toSessionView({
            sessionId: "n1",
            kind: "interactive",
            status: "waiting",
            waitingFor: "permission prompt",
            cwd: "C:/repos/alpha",
            name: "Secret task name",
          }),
          lastActivityAt: Date.now(),
        },
      ],
      seq,
    });

  test("turns on from the button, then notifies with the name, folder, and reason (0033)", async ({
    page,
  }) => {
    await page.addInitScript(fakeNotifications("default"));
    await open(page, busyOnly());

    await page
      .getByRole("button", { name: "Turn on desktop notifications" })
      .click();
    await expect(page.getByText("Desktop notifications are on.")).toBeVisible();
    // The button has gone, so focus moves to the result.
    await expect(page.getByText("Desktop notifications are on.")).toBeFocused();

    server.publish(waitingNow(2));
    await expect
      .poll(() => shown(page))
      .toEqual([
        {
          title: "Claude Code session",
          body: "Secret task name (alpha): Waiting on a permission prompt",
          tag: "cc-session-manager-2",
        },
      ]);
  });

  test("doesn't send events from before notifications were turned on", async ({
    page,
  }) => {
    await page.addInitScript(fakeNotifications("default"));
    await open(page, busyOnly());
    server.publish(waitingNow(2));
    await expect(section(page, /needs you/i)).toBeVisible();

    await page
      .getByRole("button", { name: "Turn on desktop notifications" })
      .click();
    await expect(page.getByText("Desktop notifications are on.")).toBeVisible();
    expect(await shown(page)).toEqual([]);
  });

  test("notifies once across two tabs", async ({ page, context }) => {
    await context.addInitScript(fakeNotifications("granted"));
    await open(page, busyOnly());
    const second = await context.newPage();
    await second.goto(`http://127.0.0.1:${String(server.port)}/`);
    await expect(second.getByRole("heading", { level: 1 })).toBeVisible();

    server.publish(waitingNow(2));
    await expect(section(page, /needs you/i)).toBeVisible();
    await expect(section(second, /needs you/i)).toBeVisible();
    await expect
      .poll(
        async () => (await shown(page)).length + (await shown(second)).length,
      )
      .toBe(1);
  });

  test("another tab takes over when the notifying tab closes", async ({
    page,
    context,
  }) => {
    await context.addInitScript(fakeNotifications("granted"));
    await open(page, busyOnly());
    const second = await context.newPage();
    await second.goto(`http://127.0.0.1:${String(server.port)}/`);
    await expect(second.getByRole("heading", { level: 1 })).toBeVisible();
    // The second tab's first data is its starting point, so it must arrive before the event.
    await expect(second.getByText("Loading sessions…")).toHaveCount(0);

    await page.close();
    // Published at once: the second tab shows it whenever it gets the lock, within 10 seconds,
    // however slowly the browser hands the lock over (BUG-32).
    server.publish(waitingNow(2));
    await expect
      .poll(async () => (await shown(second)).length, { timeout: 12_000 })
      .toBe(1);
  });

  test("a tab that has started to close leaves the notification to the next one (#138)", async ({
    page,
    context,
  }) => {
    await context.addInitScript(fakeNotifications("granted"));
    await open(page, busyOnly());
    const second = await context.newPage();
    await second.goto(`http://127.0.0.1:${String(server.port)}/`);
    await expect(second.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(second.getByText("Loading sessions…")).toHaveCount(0);

    // A closing tab can run for a few more milliseconds, and still get the event.
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide"));
    });
    server.publish(waitingNow(2));
    await expect(section(page, /needs you/i)).toBeVisible();
    await expect(section(second, /needs you/i)).toBeVisible();
    expect(await shown(page)).toEqual([]);
    await page.close();
    await expect
      .poll(async () => (await shown(second)).length, { timeout: 12_000 })
      .toBe(1);
  });

  test("doesn't show it again in the next tab when the first tab already showed it (FR-13)", async ({
    page,
    context,
  }) => {
    await context.addInitScript(fakeNotifications("granted"));
    await open(page, busyOnly());
    const second = await context.newPage();
    await second.goto(`http://127.0.0.1:${String(server.port)}/`);
    await expect(second.getByText("Loading sessions…")).toHaveCount(0);

    server.publish(waitingNow(2));
    await expect.poll(async () => (await shown(page)).length).toBe(1);
    // The second tab has the event too, so showing nothing proves it held back.
    await expect(section(second, /needs you/i)).toBeVisible();
    await page.close();
    await second.waitForTimeout(1500);
    expect(await shown(second)).toEqual([]);
  });

  test("highlights the session's row when the notification is clicked", async ({
    page,
  }) => {
    await page.addInitScript(fakeNotifications("granted"));
    await open(page, busyOnly());
    server.publish(waitingNow(2));
    await expect.poll(async () => (await shown(page)).length).toBe(1);

    await page.evaluate(() => {
      const list = (window as unknown as { __shown: { onclick: () => void }[] })
        .__shown;
      list[0]?.onclick();
    });
    await expect(
      section(page, /needs you/i).locator('[data-highlighted="true"]'),
    ).toContainText("Secret task name");
  });

  test("says when notifications are blocked or unavailable", async ({
    page,
  }) => {
    await page.addInitScript(fakeNotifications("denied"));
    await open(page);
    await expect(
      page.getByText(/Desktop notifications are blocked/),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Turn on desktop notifications" }),
    ).toHaveCount(0);
  });
});

test.describe("screen reader announcements", () => {
  // Announcements fire after a short delay, so checking for silence sooner proves nothing.
  const waitPastAnnouncementDelay = (page: Page) => page.waitForTimeout(400);

  const announcement = (page: Page, text: string) =>
    page.getByRole("status").filter({ hasText: text });

  test("announces a session that starts needing attention", async ({
    page,
  }) => {
    await open(page, snapshot({ sessions: [] }));

    server.publish(
      snapshot({
        sessions: [
          toSessionView({
            name: "newly-blocked",
            sessionId: "n",
            status: "waiting",
            waitingFor: "permission prompt",
          }),
        ],
      }),
    );

    await expect(
      announcement(page, "newly-blocked: Waiting on a permission prompt."),
    ).toBeAttached();
    await expect(page).toHaveTitle("(1) Claude Code sessions");
  });

  test("does not announce sessions already waiting when the page opens", async ({
    page,
  }) => {
    await open(page);
    await expect(page.getByText("prompting").first()).toBeVisible();
    await waitPastAnnouncementDelay(page);
    await expect(
      page.getByRole("status").filter({ hasText: "needs you:" }),
    ).toHaveCount(0);
  });

  const waiting = (sessionId: string, name: string) =>
    toSessionView({
      name,
      sessionId,
      status: "waiting",
      waitingFor: "permission prompt",
    });

  const recordAnnouncements = (page: Page) =>
    page.evaluate(() => {
      const region = document.querySelector("[data-announcer]");
      if (!region) throw new Error("no announcer");
      const seen: string[] = [];
      new MutationObserver(() => {
        seen.push(region.textContent);
      }).observe(region, {
        childList: true,
        characterData: true,
        subtree: true,
      });
      Object.assign(window, { announcements: seen });
    });

  const announcements = (page: Page) =>
    page.evaluate(
      () => (window as unknown as { announcements: string[] }).announcements,
    );

  test("does not announce sessions waiting before the first poll finishes", async ({
    page,
  }) => {
    await page.goto(server.loginUrl);
    await expect(page.getByText("Loading sessions")).toBeVisible();
    await recordAnnouncements(page);

    server.publish(snapshot({ sessions: [waiting("a", "already-waiting")] }));

    await expect(page.getByText("already-waiting")).toBeVisible();
    await waitPastAnnouncementDelay(page);
    expect(await announcements(page)).toEqual([]);
  });

  test("does not announce everything after a first poll that failed", async ({
    page,
  }) => {
    await page.goto(server.loginUrl);
    await expect(page.getByText("Loading sessions")).toBeVisible();
    server.publish(snapshot({ sessions: [], error: "Could not read." }));
    await expect(page.getByRole("alert")).toContainText("Could not read.");
    await recordAnnouncements(page);

    server.publish(snapshot({ sessions: [waiting("a", "already-waiting")] }));

    await expect(page.getByText("already-waiting")).toBeVisible();
    await waitPastAnnouncementDelay(page);
    expect(await announcements(page)).toEqual([]);
  });

  test("announces two updates 50 ms apart (BUG-16)", async ({ page }) => {
    await open(page, snapshot({ sessions: [] }));
    await recordAnnouncements(page);

    server.publish(snapshot({ sessions: [waiting("a", "first-one")] }));
    await page.waitForTimeout(50);
    server.publish(
      snapshot({
        sessions: [waiting("a", "first-one"), waiting("b", "second-one")],
      }),
    );

    await expect
      .poll(async () => (await announcements(page)).join(" "), {
        timeout: 5000,
      })
      .toMatch(/first-one: .*second-one: /);
  });

  test("keeps an announcement for a second before the next replaces it (BUG-16)", async ({
    page,
  }) => {
    await open(page, snapshot({ sessions: [] }));
    server.publish(snapshot({ sessions: [waiting("a", "first-one")] }));
    await expect(announcement(page, "first-one: ")).toBeAttached();
    server.publish(
      snapshot({
        sessions: [waiting("a", "first-one"), waiting("b", "second-one")],
      }),
    );
    await page.waitForTimeout(600);
    await expect(announcement(page, "first-one: ")).toBeAttached();
    await expect(announcement(page, "second-one: ")).toBeAttached();
  });

  test("announces a second session with identical text", async ({ page }) => {
    await open(page, snapshot({ sessions: [] }));
    await recordAnnouncements(page);
    const text = "same-prompt: Waiting on a permission prompt.";

    server.publish(snapshot({ sessions: [waiting("a", "same-prompt")] }));
    await expect(announcement(page, text)).toBeAttached();
    server.publish(
      snapshot({
        sessions: [waiting("a", "same-prompt"), waiting("b", "same-prompt")],
      }),
    );

    await expect
      .poll(async () =>
        (await announcements(page)).filter((value) => value === text),
      )
      .toHaveLength(2);
  });

  test("announces a session again when it comes back", async ({ page }) => {
    await open(page, snapshot({ sessions: [] }));
    await recordAnnouncements(page);
    const text = "returning: Waiting on a permission prompt.";

    server.publish(snapshot({ sessions: [waiting("a", "returning")] }));
    await expect(announcement(page, text)).toBeAttached();
    server.publish(snapshot({ sessions: [] }));
    await expect(announcement(page, text)).toHaveCount(0);
    server.publish(snapshot({ sessions: [waiting("a", "returning")] }));

    await expect(announcement(page, text)).toBeAttached();
    expect(
      (await announcements(page)).filter((value) => value === text),
    ).toHaveLength(2);
  });

  test("leaves the announcement alone when waiting sessions only change order", async ({
    page,
  }) => {
    const now = Date.now();
    const at = (sessionId: string, name: string, lastActivityAt: number) => ({
      ...waiting(sessionId, name),
      lastActivityAt,
    });
    await open(page, snapshot({ sessions: [at("a", "alpha", now - 2000)] }));

    server.publish(
      snapshot({
        sessions: [at("a", "alpha", now - 2000), at("b", "beta", now - 1000)],
      }),
    );
    const text = "beta: Waiting on a permission prompt.";
    await expect(announcement(page, text)).toBeAttached();

    server.publish(
      snapshot({
        sessions: [at("a", "alpha", now), at("b", "beta", now - 1000)],
      }),
    );

    await expect(
      section(page, /needs you/i)
        .getByRole("listitem")
        .first(),
    ).toContainText("beta");
    await expect(announcement(page, text)).toBeAttached();
  });

  test("keeps the announcement region out of the visible layout", async ({
    page,
  }) => {
    await open(page, snapshot({ sessions: [] }));
    const region = page.locator("[data-announcer]");

    await expect(region).toHaveAttribute("role", "status");
    const box = await region.boundingBox();
    expect(box?.width ?? 0).toBeLessThanOrEqual(1);
  });
});

test.describe("banners", () => {
  test("expands warning details", async ({ page }) => {
    await open(page, snapshot({ warnings: [WARNING] }));
    await expect(page.getByText(WARNING)).toBeHidden();

    await page.getByRole("button", { name: /may be missing/i }).click();

    await expect(page.getByText(WARNING)).toBeVisible();
  });

  test("shows poll errors in full, with the last known sessions", async ({
    page,
  }) => {
    await open(page, snapshot({ error: "Could not read sessions." }));

    await expect(page.getByRole("alert")).toContainText(
      "Could not read sessions.",
    );
    await expect(page.getByText("running", { exact: true })).toBeVisible();
  });
});

test.describe("data freshness (BUG-9)", () => {
  const notice = (page: Page) =>
    page.getByText(/^Last updated \d+ seconds ago/);

  test("says when the last successful poll is over 10 seconds old, and goes when one succeeds", async ({
    page,
  }) => {
    await open(page);
    server.heartbeat(Date.now() - 1000);
    await page.waitForTimeout(1500);
    await expect(notice(page)).toHaveCount(0);

    server.heartbeat(Date.now() - 12_000);
    await expect(notice(page)).toContainText(
      "Claude Code is slow to respond, so actions on sessions are paused.",
    );

    server.heartbeat(Date.now());
    await expect(notice(page)).toHaveCount(0);
  });

  test("never shows on a quiet dashboard that keeps polling", async ({
    page,
  }) => {
    await open(page);
    for (let i = 0; i < 5; i += 1) {
      server.heartbeat(Date.now());
      await page.waitForTimeout(3000);
    }
    await expect(notice(page)).toHaveCount(0);
  });

  test("appears without a heartbeat as time passes", async ({ page }) => {
    await open(page);
    server.heartbeat(Date.now() - 9000);
    await expect(notice(page)).toHaveCount(0);
    await expect(notice(page)).toBeVisible({ timeout: 4000 });
  });
});

test.describe("before the first successful poll (BUG-17)", () => {
  test("says sessions can't be read yet, not that there are none", async ({
    page,
  }) => {
    await open(
      page,
      snapshot({
        sessions: [],
        error:
          "Can't read sessions yet: Claude Code didn't return its session list. Trying again every few seconds.",
        notLoadedYet: true,
      }),
    );
    await expect(page.getByRole("alert")).toContainText(
      "Can't read sessions yet",
    );
    await expect(page.getByText("No sessions to show.")).toHaveCount(0);
    await expect(page.getByText(/last known data/)).toHaveCount(0);
  });
});

test.describe("screen reader text (BUG-10)", () => {
  test("separates a row's name, status, and reason with punctuation", async ({
    page,
  }) => {
    await open(page);
    const summary = page
      .getByRole("listitem")
      .filter({ hasText: "prompting" })
      .first()
      .locator("div")
      .first();
    // The "!" marker is hidden from screen readers.
    await expect(summary.locator('[aria-hidden="true"]')).toHaveText("! ");
    const text = (await summary.textContent())?.replace(/^! /, "");
    // The status says what it waits for, with no repeated "Needs you" (FR-38).
    expect(text).toMatch(/^prompting\. Waiting on .+\.$/);
    const running = page
      .getByRole("listitem")
      .filter({ has: page.getByText("running", { exact: true }) })
      .first()
      .locator("div")
      .first();
    expect(await running.textContent()).toMatch(/^running\. .+\.$/);
  });

  test("hides the decorative triangles and dots", async ({ page }) => {
    await open(page);
    const content = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((node) => getComputedStyle(node, "::before").content);
    expect(await content('[data-expandable="true"]')).toMatch(/\/\s*""$/);
    const dot = await page.evaluate(() => {
      const item = document.querySelector("ul ul li + li");
      return item === null ? "" : getComputedStyle(item, "::before").content;
    });
    expect(dot).toMatch(/\/\s*""$/);
  });
});

test.describe("focus when an expandable section goes (BUG-11)", () => {
  test("moves to the page heading when the stale group disappears", async ({
    page,
  }) => {
    await open(page);
    const stale = page.getByRole("button", { name: /stale \(1\)/i });
    await stale.focus();
    await expect(stale).toBeFocused();

    server.publish(
      snapshot({
        sessions: sample(Date.now()).filter(
          (session) => session.name !== "abandoned",
        ),
      }),
    );
    await expect(stale).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  });

  test("moves to the page heading after the stale button is clicked twice", async ({
    page,
  }) => {
    await open(page);
    const stale = page.getByRole("button", { name: /stale \(1\)/i });
    await stale.click();
    await stale.click();
    await expect(stale).toBeFocused();
    server.publish(
      snapshot({
        sessions: sample(Date.now()).filter(
          (session) => session.name !== "abandoned",
        ),
      }),
    );
    await expect(stale).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  });

  test("moves to the page heading when the warnings go", async ({ page }) => {
    await open(page, snapshot({ warnings: [WARNING] }));
    const button = page.getByRole("button", { name: /may be missing/i });
    await button.focus();
    server.publish(snapshot({ warnings: [] }));
    await expect(button).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  });

  test("leaves focus alone when it has moved to another element", async ({
    page,
  }) => {
    await open(page, snapshot({ warnings: [WARNING] }));
    await page.getByRole("button", { name: /may be missing/i }).focus();
    const stale = page.getByRole("button", { name: /stale \(1\)/i });
    await stale.focus();
    await expect(stale).toBeFocused();
    server.publish(snapshot({ warnings: [] }));
    await expect(
      page.getByRole("button", { name: /may be missing/i }),
    ).toHaveCount(0);
    await page.waitForTimeout(300);
    await expect(stale).toBeFocused();
  });

  test("leaves focus alone after the user clicks elsewhere on the page", async ({
    page,
  }) => {
    await open(page, snapshot({ warnings: [WARNING] }));
    await page.getByRole("button", { name: /may be missing/i }).focus();
    // Blank space below the content: focus falls to the page body.
    await page.mouse.click(5, 5);
    await expect
      .poll(() => page.evaluate(() => document.activeElement === document.body))
      .toBe(true);
    server.publish(snapshot({ warnings: [] }));
    await expect(
      page.getByRole("button", { name: /may be missing/i }),
    ).toHaveCount(0);
    await page.waitForTimeout(300);
    await expect(page.getByRole("heading", { level: 1 })).not.toBeFocused();
    expect(
      await page.evaluate(() => document.activeElement === document.body),
    ).toBe(true);
  });
});

test.describe("hardening", () => {
  test("makes no external requests and has no policy violations", async ({
    page,
  }) => {
    const external: string[] = [];
    const problems: string[] = [];
    page.on("request", (request) => {
      if (
        !request.url().startsWith(`http://127.0.0.1:${String(server.port)}`) &&
        !request.url().startsWith(`ws://127.0.0.1:${String(server.port)}`)
      ) {
        external.push(request.url());
      }
    });
    page.on("console", (message) => {
      if (message.type() === "error") problems.push(message.text());
    });
    page.on("pageerror", (error) => problems.push(error.message));

    await open(page);
    await page.getByRole("button", { name: /stale \(1\)/i }).click();
    await expect(page.getByText("abandoned")).toBeVisible();

    expect(external).toEqual([]);
    expect(problems).toEqual([]);
  });

  test("blocks inline styles that lack the nonce", async ({ page }) => {
    await open(page);

    const color = await page.evaluate(() => {
      const style = document.createElement("style");
      style.textContent = "body { color: rgb(1, 2, 3) !important; }";
      document.head.append(style);
      return getComputedStyle(document.body).color;
    });

    expect(color).not.toBe("rgb(1, 2, 3)");
  });

  test("lets the library's press style through with the nonce", async ({
    page,
  }) => {
    await open(page);

    const applied = await page
      .getByRole("button", { name: /stale \(1\)/i })
      .evaluate((button) => getComputedStyle(button).touchAction);

    // Chromium reports "pan-x pan-y pinch-zoom" by its equivalent name.
    expect(applied).toBe("manipulation");
  });

  test("blocks inline scripts through the policy", async ({ page }) => {
    await open(page);

    const ran = await page.evaluate(() => {
      const script = document.createElement("script");
      script.textContent = "window.inlineRan = true";
      document.body.append(script);
      return "inlineRan" in window;
    });

    expect(ran).toBe(false);
  });
});

test.describe("accessibility", () => {
  const scan = async (page: Page) => {
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(
      violations.map(({ id, nodes }) => ({ id, count: nodes.length })),
    ).toEqual([]);
  };

  for (const colorScheme of ["light", "dark"] as const) {
    test(`${colorScheme} theme has no automated WCAG violations`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await open(page, snapshot({ warnings: [WARNING], error: "Failed." }));
      await page.getByRole("button", { name: /stale \(1\)/i }).click();
      await page.getByRole("button", { name: /may be missing/i }).click();
      await expect(page.getByText("abandoned")).toBeVisible();

      await scan(page);
    });

    test(`${colorScheme} theme fits a 320 px window without sideways scrolling`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 800 });
      await page.emulateMedia({ colorScheme });
      await open(page, snapshot({ warnings: [WARNING] }));

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );

      expect(overflow).toBeLessThanOrEqual(0);
      await scan(page);
    });
  }

  test("moves keyboard focus to the expandable sections with a visible outline", async ({
    page,
  }) => {
    await open(page, snapshot({ warnings: [WARNING] }));
    // The sections arrive over the live connection after the heading, so Tab waits for them.
    await expect(
      page.getByRole("button", { name: /may be missing/i }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /stale/i })).toBeVisible();

    // The header's button and view links come first.
    await page
      .getByRole("navigation", { name: "Views" })
      .getByRole("link", { name: "Search" })
      .focus();
    await page.keyboard.press("Tab");
    const focused = page.locator(":focus");
    await expect(focused).toHaveAccessibleName(/may be missing/i);
    const outline = await focused.evaluate(
      (element) => getComputedStyle(element).outlineStyle,
    );
    expect(outline).toBe("solid");

    // Rows with a session ID offer Fork, so a few Tabs may come first.
    for (let i = 0; i < 10; i += 1) {
      await page.keyboard.press("Tab");
      const name = await page
        .locator(":focus")
        .evaluate((element) => element.textContent ?? "");
      if (/stale/i.test(name)) break;
    }
    await expect(page.locator(":focus")).toHaveAccessibleName(/stale/i);
  });
});
