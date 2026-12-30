/// <reference lib="dom" />
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { resolve } from "node:path";
import type { ActionResult, HistoryRequest } from "../../src/server/actions.js";
import type { HistoryEntry } from "../../src/server/history.js";
import { startServer, type RunningServer } from "../../src/server/server.js";

const HOUR = 3_600_000;
const PAGE_SIZE = 50;
const ALPHA = "C:\\work\\alpha";
const BETA = "C:\\work\\beta";
const ROOT = "D:\\";
const NARROW = { width: 400, height: 800 };
const GONE = "No sessions are left in that folder. Showing all folders.";

let server: RunningServer;
let requests: HistoryRequest[];
/** Every past session, newest first. */
let all: HistoryEntry[];
let unusable: Set<string>;
let fail: (request: HistoryRequest) => boolean;
/** Answers wait for this, by the folder asked for. */
let hold: (request: HistoryRequest) => Promise<void>;

function entries(
  folder: string | null,
  count: number,
  from: number,
  fields: Partial<HistoryEntry> = {},
): HistoryEntry[] {
  return Array.from({ length: count }, (_, i) => {
    const id = String(from + i).padStart(12, "0");
    const at = Date.now() - (from + i) * HOUR;
    return {
      sessionId: `33333333-3333-4333-8333-${id}`,
      folder,
      title: `Session ${String(from + i)}`,
      startedAt: at - HOUR,
      lastActivityAt: at,
      inList: false,
      ...fields,
    };
  });
}

/** Answers as the server does: a page of the chosen folder, and every folder. */
function history(request: HistoryRequest): ActionResult {
  const chosen =
    request.folder === undefined
      ? all
      : all.filter(({ folder }) => folder === request.folder);
  const paths = [...new Set(all.map(({ folder }) => folder))];
  const pages = Math.max(1, Math.ceil(chosen.length / PAGE_SIZE));
  const page = Math.min(request.page ?? 0, pages - 1);
  return {
    outcome: "succeeded",
    message: "History read.",
    history: {
      ...(request.folder === undefined || chosen.length === 0
        ? {}
        : { folder: request.folder }),
      page,
      pages,
      total: chosen.length,
      allTotal: all.length,
      folders: [
        ...paths.filter((path) => path !== null),
        ...(paths.includes(null) ? [null] : []),
      ].map((path) => {
        const own = all.filter(({ folder }) => folder === path);
        return {
          path,
          count: own.length,
          lastActivityAt: own[0]?.lastActivityAt ?? 0,
          ...(path === null ? {} : { usable: !unusable.has(path) }),
        };
      }),
      sessions: chosen
        .slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
        .map((entry) => ({
          ...entry,
          ...(entry.folder === null || unusable.has(entry.folder)
            ? { folderUsable: false }
            : {}),
        })),
    },
  };
}

test.beforeEach(async () => {
  requests = [];
  unusable = new Set();
  fail = () => false;
  hold = () => Promise.resolve();
  all = [
    ...entries(ALPHA, 52, 1),
    ...entries(BETA, 2, 101),
    ...entries(ROOT, 1, 201),
    ...entries(null, 1, 301),
  ];
  server = await startServer({
    preferredPort: 0,
    webDir: resolve("dist/web"),
    onAction: async (request) => {
      if (request.action !== "history") throw new Error("not expected");
      requests.push(request);
      await hold(request);
      return fail(request)
        ? { outcome: "failed", message: "History couldn't be read." }
        : history(request);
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
const folders = (page: Page) =>
  page.getByRole("navigation", { name: "Folders" });
const folder = (page: Page, name: string) =>
  folders(page).getByRole("button", { name: new RegExp(`^${name}`) });
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true });
const toggle = (page: Page) =>
  folders(page).getByRole("button", { name: /^Folder: / });

async function openHistory(page: Page) {
  server.publish({ sessions: [], error: null, warnings: [] });
  await page.goto(server.loginUrl);
  await view(page, "History");
  await expect(heading(page, "History (56)")).toBeVisible();
}

test.describe("folders in History (FR-51)", () => {
  test("lists All folders first, then each folder with its count, and its path as the name of a drive root", async ({
    page,
  }) => {
    unusable.add(BETA);
    await openHistory(page);
    const buttons = folders(page).getByRole("button");
    await expect(buttons).toHaveText([
      /^All folders 56 sessions/,
      /^alpha 52 sessions.*C:\\work\\alpha.*Last active/,
      /^beta 2 sessions.*Gone, or not on a local drive/,
      /^D:\\ 1 session\s+Last active/,
      /^Folder unknown 1 session /,
    ]);
    await expect(
      folders(page).getByText("Gone, or not on a local drive"),
    ).toHaveCount(1);
    await expect(buttons.first()).toHaveAttribute("aria-current", "true");
    await expect(folders(page).locator("[aria-current]")).toHaveCount(1);
  });

  test("choosing by mouse shows that folder's sessions, with its path once, and focuses the heading", async ({
    page,
  }) => {
    await openHistory(page);
    const address = page.url();
    await folder(page, "beta").click();
    await expect(heading(page, "beta (2)")).toBeFocused();
    await expect(heading(page, "beta (2)")).toHaveCSS("text-transform", "none");
    expect(requests.at(-1)).toEqual({
      action: "history",
      page: 0,
      folder: BETA,
    });
    await expect(folder(page, "beta")).toHaveAttribute("aria-current", "true");
    await expect(folders(page).locator("[aria-current]")).toHaveCount(1);
    const sessions = page.getByRole("region", { name: "beta (2)" });
    await expect(sessions.getByText(BETA)).toHaveCount(1);

    // Nothing about the folder is kept in the address or the browser (C-27).
    expect(page.url()).toBe(address);
    expect(
      await page.evaluate(() =>
        JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
      ),
    ).not.toContain("beta");
  });

  test("by keyboard, moving doesn't choose, and Enter and Space do (NFR-21)", async ({
    page,
  }) => {
    await openHistory(page);
    const asked = requests.length;
    await folder(page, "All folders").focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(folder(page, "beta")).toBeFocused();
    expect(requests).toHaveLength(asked);
    await page.keyboard.press("Enter");
    await expect(heading(page, "beta (2)")).toBeFocused();
    await folder(page, "Folder unknown").focus();
    await page.keyboard.press("Space");
    await expect(heading(page, "Folder unknown (1)")).toBeFocused();
    expect(requests.at(-1)).toEqual({
      action: "history",
      page: 0,
      folder: null,
    });
  });

  test("Newer and Older stay in the folder", async ({ page }) => {
    await openHistory(page);
    await folder(page, "alpha").click();
    await expect(heading(page, "alpha (52)")).toBeFocused();
    await page.getByRole("button", { name: "Older", exact: true }).click();
    await expect(page.getByText("Page 2 of 2")).toBeVisible();
    await expect(heading(page, "alpha (52)")).toBeFocused();
    expect(requests.at(-1)).toEqual({
      action: "history",
      page: 1,
      folder: ALPHA,
    });
    // Another folder starts at its first page.
    await folder(page, "beta").click();
    await expect(heading(page, "beta (2)")).toBeVisible();
    expect(requests.at(-1)?.page).toBe(0);
  });

  test("the folder is kept across views, and a reload clears it", async ({
    page,
  }) => {
    await openHistory(page);
    await folder(page, "beta").click();
    await expect(heading(page, "beta (2)")).toBeVisible();
    await view(page, "Search");
    await view(page, "History");
    await expect(heading(page, "beta (2)")).toBeVisible();
    await page.reload();
    await expect(heading(page, "History (56)")).toBeVisible();
    await expect(folder(page, "All folders")).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  test("a late answer doesn't replace a newer choice", async ({ page }) => {
    await openHistory(page);
    let release = () => {};
    const held = new Promise<void>((done) => {
      release = done;
    });
    hold = (request) => (request.folder === ALPHA ? held : Promise.resolve());
    const late = page.waitForResponse(
      (response) => response.request().postDataJSON()?.folder === ALPHA,
    );
    await folder(page, "alpha").click();
    // What was shown stays until the answer comes.
    await expect(heading(page, "History (56)")).toBeVisible();
    await folder(page, "beta").click();
    await expect(heading(page, "beta (2)")).toBeFocused();
    release();
    await (await late).finished();
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => done(null))),
    );
    await expect(heading(page, "beta (2)")).toBeVisible();
    await expect(folder(page, "beta")).toHaveAttribute("aria-current", "true");
  });

  test("a failed choice keeps the folder and page shown, and the focus", async ({
    page,
  }) => {
    await openHistory(page);
    await folder(page, "alpha").click();
    await expect(heading(page, "alpha (52)")).toBeFocused();
    await page.getByRole("button", { name: "Older", exact: true }).click();
    await expect(page.getByText("Page 2 of 2")).toBeVisible();
    fail = (request) => request.folder === BETA;
    await folder(page, "beta").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert")).toHaveText(
      "History couldn't be read.",
    );
    await expect(folder(page, "beta")).toBeFocused();
    await expect(folder(page, "alpha")).toHaveAttribute("aria-current", "true");
    await expect(heading(page, "alpha (52)")).toBeVisible();
    await expect(page.getByText("Page 2 of 2")).toBeVisible();
    // The folder kept for other views is the one shown, not the one that failed.
    await view(page, "Search");
    await view(page, "History");
    await expect(heading(page, "alpha (52)")).toBeVisible();
  });

  test("a folder chosen just before leaving is shown on return, whatever its late answer says", async ({
    page,
  }) => {
    await openHistory(page);
    let release = () => {};
    const held = new Promise<void>((done) => {
      release = done;
    });
    hold = (request) => (request.folder === BETA ? held : Promise.resolve());
    // The late answer is a failure, which would put back the folder shown before.
    fail = (request) => request.folder === BETA;
    const late = page.waitForResponse(
      (response) => response.request().postDataJSON()?.folder === BETA,
    );
    await folder(page, "beta").click();
    await view(page, "Search");
    await expect(folders(page)).toHaveCount(0);
    release();
    await (await late).finished();
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => done(null))),
    );
    fail = () => false;
    await view(page, "History");
    await expect(heading(page, "beta (2)")).toBeVisible();
  });

  test("keeps what's shown when the chosen folder is empty and all folders can't be read", async ({
    page,
  }) => {
    await openHistory(page);
    await folder(page, "alpha").click();
    await expect(heading(page, "alpha (52)")).toBeFocused();
    all = all.filter((entry) => entry.folder !== BETA);
    fail = (request) => request.folder === undefined;
    await folder(page, "beta").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(heading(page, "alpha (52)")).toBeVisible();
    await expect(folder(page, "alpha")).toHaveAttribute("aria-current", "true");
    await expect(folder(page, "beta")).toBeFocused();
    await expect(page.getByText(GONE)).toHaveCount(0);
  });

  test("focus goes to the heading when no sessions are left at all", async ({
    page,
  }) => {
    await openHistory(page);
    all = [];
    await folder(page, "beta").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("No past sessions.")).toBeVisible();
    await expect(folders(page)).toHaveCount(0);
    await expect(heading(page, "History (0)")).toBeFocused();
  });

  test("focus stays in the folders when the window crosses the narrow width", async ({
    page,
  }) => {
    await openHistory(page);
    await folder(page, "alpha").focus();
    await page.setViewportSize(NARROW);
    await expect(toggle(page)).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(folder(page, "All folders")).toBeFocused();
  });

  test("shows all folders, and says so, when the chosen one has no sessions left", async ({
    page,
  }) => {
    await openHistory(page);
    all = all.filter((entry) => entry.folder !== BETA);
    await folder(page, "beta").focus();
    await page.keyboard.press("Enter");
    await expect(heading(page, "History (54)")).toBeFocused();
    await expect(
      page.getByRole("region", { name: "History (54)" }).getByText(GONE),
    ).toBeVisible();
    // Shown and announced.
    await expect(page.getByText(GONE)).toHaveCount(2);
    await expect(folder(page, "beta")).toHaveCount(0);
    await expect(folder(page, "All folders")).toHaveAttribute(
      "aria-current",
      "true",
    );
    // The next choice clears it.
    await folder(page, "alpha").click();
    await expect(
      page.getByRole("region", { name: "alpha (52)" }).getByText(GONE),
    ).toHaveCount(0);
  });

  test("the refresh while usage is counted stays in the folder, and doesn't move focus when it ends", async ({
    page,
  }) => {
    const usage = { groups: [], counting: true, cost: 0, unpriced: [] };
    all = all.map((entry) =>
      entry.folder === BETA ? { ...entry, usage } : entry,
    );
    await openHistory(page);
    await folder(page, "beta").click();
    await expect(heading(page, "beta (2)")).toBeFocused();
    const asked = requests.length;
    await expect
      .poll(() => requests.length, { timeout: 10_000 })
      .toBeGreaterThan(asked);
    expect(requests.at(-1)).toEqual({
      action: "history",
      page: 0,
      folder: BETA,
    });

    // The folder's sessions go while the user is on another folder's button.
    await folder(page, "alpha").focus();
    all = all.filter((entry) => entry.folder !== BETA);
    await expect(heading(page, "History (54)")).toBeVisible({
      timeout: 10_000,
    });
    await expect(folder(page, "alpha")).toBeFocused();
  });

  test("says why a session can't be resumed or forked, for an unknown folder and one that's gone", async ({
    page,
  }) => {
    unusable.add(BETA);
    all = [
      ...entries(null, 1, 1),
      ...entries(null, 1, 2, { listedAs: "background" }),
      ...entries(BETA, 1, 3, { listedAs: "background" }),
      ...entries(ALPHA, 53, 4),
    ];
    await openHistory(page);
    const note = (text: string) => page.getByText(text, { exact: true });
    const unknown =
      "Its folder isn't known, so it can't be resumed or forked from here.";
    // The note follows the session, so it's the same under All folders.
    await expect(note(unknown)).toBeVisible();
    await folder(page, "Folder unknown").click();
    await expect(heading(page, "Folder unknown (2)")).toBeVisible();
    await expect(note(unknown)).toBeVisible();
    await expect(
      note("Its folder isn't known, so it can't be forked from here."),
    ).toBeVisible();

    await folder(page, "beta").click();
    await expect(heading(page, "beta (1)")).toBeVisible();
    await expect(
      note(
        "Its folder is gone or isn't on a local drive, so it can't be forked from here.",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("group", { name: /^Actions for/ }).getByRole("button"),
    ).toHaveText(["Open"]);
  });
});

test.describe("folders on a narrow window (NFR-21)", () => {
  test.use({ viewport: NARROW });

  test("one button opens the list, and Escape or the button closes it", async ({
    page,
  }) => {
    await openHistory(page);
    await expect(folders(page).getByRole("button")).toHaveCount(1);
    await expect(toggle(page)).toHaveText("Folder: All folders (56)");
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
    await toggle(page).focus();
    await page.keyboard.press("Enter");
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Tab");
    await expect(folder(page, "All folders")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(toggle(page)).toBeFocused();
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
    await toggle(page).click();
    await expect(folder(page, "beta")).toBeVisible();
    await toggle(page).click();
    await expect(folder(page, "beta")).toHaveCount(0);
    await expect(toggle(page)).toBeFocused();
  });

  test("choosing closes the list, with focus on the button and then the heading", async ({
    page,
  }) => {
    await openHistory(page);
    let release = () => {};
    const held = new Promise<void>((done) => {
      release = done;
    });
    hold = (request) => (request.folder === BETA ? held : Promise.resolve());
    await toggle(page).click();
    await folder(page, "beta").click();
    await expect(folder(page, "alpha")).toHaveCount(0);
    await expect(toggle(page)).toBeFocused();
    await expect(toggle(page)).toHaveText("Folder: beta (2)");
    release();
    await expect(heading(page, "beta (2)")).toBeFocused();

    // One that has just emptied leaves it there too, as the user didn't ask for all folders.
    all = all.filter((entry) => entry.folder !== ROOT);
    await toggle(page).click();
    await folder(page, "D:").click();
    await expect(heading(page, "History (55)")).toBeVisible();
    await expect(toggle(page)).toBeFocused();
    await expect(toggle(page)).toHaveText("Folder: All folders (55)");

    // A failed one leaves focus on the button, and names the folder still shown.
    fail = (request) => request.folder === ALPHA;
    await toggle(page).click();
    await folder(page, "alpha").click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(toggle(page)).toBeFocused();
    await expect(toggle(page)).toHaveText("Folder: All folders (55)");
  });
});

for (const colorScheme of ["light", "dark"] as const) {
  for (const [size, viewport] of [
    ["wide", { width: 1280, height: 800 }],
    ["narrow", NARROW],
    ["smallest", { width: 320, height: 640 }],
  ] as const) {
    test(`folders have no automated WCAG violations or sideways scrolling, ${colorScheme}, ${size}`, async ({
      page,
    }) => {
      unusable.add(BETA);
      all.push(...entries(`C:\\work\\${"long-name-".repeat(12)}`, 1, 401));
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize(viewport);
      server.publish({ sessions: [], error: null, warnings: [] });
      await page.goto(server.loginUrl);
      await view(page, "History");
      await expect(heading(page, "History (57)")).toBeVisible();
      if (size !== "wide") await toggle(page).click();
      await expect(folder(page, "beta")).toBeVisible();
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
