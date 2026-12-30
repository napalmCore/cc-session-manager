/// <reference lib="dom" />
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { resolve } from "node:path";
import type { ActionResult, HistoryRequest } from "../../src/server/actions.js";
import { startServer, type RunningServer } from "../../src/server/server.js";
import type { FolderTotals } from "../../src/shared/usage-summary.js";

const HOUR = 3_600_000;
const ALPHA = "C:\\work\\alpha";
const BETA = "C:\\work\\beta";
/** Longer than the 5 seconds between refreshes. */
const REFRESH = { timeout: 9_000 };
const COUNTED = /^Folder totals counted\. Estimated cost \$/;

let server: RunningServer;
let requests: HistoryRequest[];
/** Alpha's sessions counted so far, of 60. Beta's 2 are always counted. */
let counted: number;
let state: FolderTotals["state"];
let fail: boolean;

function totals(folder: string): FolderTotals {
  const alpha = folder === ALPHA;
  const done = alpha ? counted : 2;
  return {
    firstStartedAt: Date.now() - 100 * HOUR,
    lastActivityAt: Date.now() - HOUR,
    sessions: alpha ? 60 : 2,
    counted: done,
    state: alpha ? state : "done",
    usage: {
      input: done * 1000,
      output: done * 10,
      cacheWrite: 0,
      cacheRead: 0,
      cost: done,
      leftOutOfCost: 0,
      noUsage: 0,
      partial: 0,
      counting: false,
      sessions: done,
    },
  };
}

function history({ folder, page = 0 }: HistoryRequest): ActionResult {
  const total = folder === undefined ? 62 : folder === ALPHA ? 60 : 2;
  return {
    outcome: "succeeded",
    message: "History read.",
    history: {
      ...(typeof folder === "string" ? { folder, totals: totals(folder) } : {}),
      page,
      pages: total > 50 ? 2 : 1,
      total,
      allTotal: 62,
      folders: [
        { path: ALPHA, count: 60, lastActivityAt: Date.now() - HOUR },
        { path: BETA, count: 2, lastActivityAt: Date.now() - 2 * HOUR },
      ],
      sessions: [
        {
          sessionId: "33333333-3333-4333-8333-333333333333",
          folder: folder ?? ALPHA,
          title: `On page ${String(page + 1)}`,
          startedAt: Date.now() - 2 * HOUR,
          lastActivityAt: Date.now() - HOUR,
          inList: false,
        },
      ],
    },
  };
}

test.beforeEach(async () => {
  requests = [];
  counted = 12;
  state = "counting";
  fail = false;
  server = await startServer({
    preferredPort: 0,
    webDir: resolve("dist/web"),
    onAction: (request) => {
      if (request.action !== "history") throw new Error("not expected");
      requests.push(request);
      return Promise.resolve(
        fail
          ? { outcome: "failed", message: "History couldn't be read." }
          : history(request),
      );
    },
  });
});

test.afterEach(async () => {
  await server.close();
});

const view = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Views" })
    .getByRole("link", { name })
    .click();
const box = (page: Page) => page.getByRole("region", { name: "Folder totals" });
const folder = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Folders" })
    .getByRole("button", { name: new RegExp(`^${name}`) });

/** Notes everything the page announces from now on, in `window.heard`. */
async function listen(page: Page) {
  await page.evaluate(() => {
    const heard: string[] = [];
    let last = "";
    (window as unknown as { heard: string[] }).heard = heard;
    const region = document.querySelector("[data-announcer]");
    if (region === null) throw new Error("no announcer");
    new MutationObserver(() => {
      const text = region.textContent ?? "";
      // The region is cleared between messages, so the same one can be heard twice.
      if (text !== "" && text !== last) heard.push(text);
      last = text;
    }).observe(region, { childList: true, characterData: true, subtree: true });
  });
}
const heard = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { heard: string[] }).heard.filter((text) =>
      text.startsWith("Folder totals"),
    ),
  );

async function open(page: Page) {
  server.publish({ sessions: [], error: null, warnings: [] });
  await page.goto(server.loginUrl);
  await view(page, "History");
  await expect(folder(page, "alpha")).toBeVisible();
  await listen(page);
}

test.describe("folder totals (FR-53)", () => {
  test("shows none for All folders, and a counted folder's at once, announced each time it's chosen", async ({
    page,
  }) => {
    await open(page);
    await expect(box(page)).toHaveCount(0);
    await folder(page, "beta").click();
    await expect(box(page)).toContainText("Estimated cost $2.00");
    await expect(box(page)).toContainText("Tokens: 2.00K input, 20 output");
    await expect(box(page)).toContainText(
      /2 sessions, first started .*, last active \S.* ago/,
    );
    await expect(box(page)).toContainText("Not what a Pro or Max plan costs.");
    await expect(box(page)).toContainText("A forked session's figures include");
    await expect(box(page)).not.toContainText("Still counting");
    await expect
      .poll(() => heard(page))
      .toEqual([expect.stringMatching(COUNTED)]);
    await expect(page.getByRole("heading", { name: "beta (2)" })).toBeFocused();

    await folder(page, "All folders").click();
    await expect(box(page)).toHaveCount(0);
    await folder(page, "beta").click();
    await expect(box(page)).toBeVisible();
    await expect.poll(async () => (await heard(page)).length).toBe(2);
  });

  test("grows until it's counted, across page turns, with one announcement and no change of focus", async ({
    page,
  }) => {
    await open(page);
    await folder(page, "alpha").click();
    await expect(box(page)).toContainText(
      "Still counting: 12 of 60 sessions counted so far.",
    );
    await page.getByRole("button", { name: "Older", exact: true }).click();
    await expect(page.getByText("On page 2", { exact: true })).toBeVisible();
    await expect(box(page)).toContainText("Estimated cost $12.00");
    const fork = page.getByRole("button", { name: "Fork…" });
    await fork.focus();
    counted = 40;
    await expect(box(page)).toContainText("40 of 60", REFRESH);
    // The refresh asks for the page and folder shown.
    expect(requests.at(-1)).toEqual({
      action: "history",
      page: 1,
      folder: ALPHA,
    });
    expect(await heard(page)).toEqual([]);
    counted = 60;
    state = "done";
    await expect(box(page)).toContainText("Estimated cost $60.00", REFRESH);
    await expect(box(page)).not.toContainText("Still counting");
    await expect.poll(async () => (await heard(page)).length).toBe(1);
    await expect(fork).toBeFocused();
    // Counted, so nothing more is asked for, and turning a page doesn't announce it again.
    const asked = requests.length;
    await page.waitForTimeout(6_000);
    expect(requests).toHaveLength(asked);
    await page.getByRole("button", { name: "Newer", exact: true }).click();
    await expect(page.getByText("On page 1", { exact: true })).toBeVisible();
    await page.waitForTimeout(500);
    expect(await heard(page)).toHaveLength(1);
  });

  test("keeps the last totals when refreshes fail, tries again, and recovers (#145)", async ({
    page,
  }) => {
    await open(page);
    await folder(page, "alpha").click();
    await expect(box(page)).toContainText("12 of 60");
    fail = true;
    const asked = requests.length;
    await expect(box(page)).toContainText(
      "Incomplete: History couldn't be read. Trying again.",
      REFRESH,
    );
    await expect(box(page)).toContainText("Estimated cost $12.00");
    await expect(page.getByRole("alert")).toBeVisible();
    await expect
      .poll(() => requests.length, REFRESH)
      .toBeGreaterThanOrEqual(asked + 2);
    fail = false;
    counted = 60;
    state = "done";
    await expect(box(page)).toContainText("Estimated cost $60.00", REFRESH);
    await expect(box(page)).not.toContainText("Incomplete");
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  test("announces a folder that's already chosen when History opens, and not one that stays shown after a failed choice", async ({
    page,
  }) => {
    state = "done";
    counted = 60;
    await open(page);
    await folder(page, "alpha").click();
    await expect.poll(async () => (await heard(page)).length).toBe(1);
    fail = true;
    await folder(page, "beta").click();
    await expect(page.getByRole("alert")).toBeVisible();
    fail = false;
    await page.getByRole("button", { name: "Older", exact: true }).click();
    await expect(page.getByText("On page 2", { exact: true })).toBeVisible();
    // Longer than an announcement takes to show.
    await page.waitForTimeout(1_500);
    expect(await heard(page)).toHaveLength(1);

    await view(page, "Search");
    await view(page, "History");
    await expect(box(page)).toBeVisible();
    await expect.poll(async () => (await heard(page)).length).toBe(2);
  });

  test("doesn't call a folder incomplete because another one couldn't be read", async ({
    page,
  }) => {
    await open(page);
    await folder(page, "alpha").click();
    await expect(box(page)).toContainText("Still counting");
    fail = true;
    await folder(page, "beta").click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(box(page)).toContainText("Still counting");
    await expect(box(page)).not.toContainText("Incomplete");
  });

  test("says it's incomplete when only the usage couldn't be read", async ({
    page,
  }) => {
    state = "failed";
    await open(page);
    await folder(page, "alpha").click();
    await expect(box(page)).toContainText("Incomplete:");
    state = "counting";
    await expect(box(page)).toContainText("Still counting", REFRESH);
  });

  test("stops when another folder is chosen or History is left, and goes on after coming back", async ({
    page,
  }) => {
    await open(page);
    await folder(page, "alpha").click();
    await expect(box(page)).toContainText("12 of 60");
    await folder(page, "beta").click();
    await expect(box(page)).toContainText("Estimated cost $2.00");
    let asked = requests.length;
    await page.waitForTimeout(6_000);
    expect(requests).toHaveLength(asked);

    await folder(page, "alpha").click();
    await expect(box(page)).toContainText("12 of 60");
    await view(page, "Search");
    await expect(box(page)).toHaveCount(0);
    asked = requests.length;
    await page.waitForTimeout(6_000);
    expect(requests).toHaveLength(asked);
    counted = 30;
    await view(page, "History");
    await expect(box(page)).toContainText("30 of 60");
  });

  for (const colorScheme of ["light", "dark"] as const) {
    for (const width of [1280, 400, 320]) {
      test(`has no automated WCAG violations or sideways scrolling, ${colorScheme}, ${String(width)} wide`, async ({
        page,
      }) => {
        await page.emulateMedia({ colorScheme });
        await open(page);
        await folder(page, "alpha").click();
        await expect(box(page)).toBeVisible();
        await page.setViewportSize({ width, height: 800 });
        const { violations } = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
          .analyze();
        expect(violations).toEqual([]);
        expect(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth -
              document.documentElement.clientWidth,
          ),
        ).toBe(0);
      });
    }
  }
});
