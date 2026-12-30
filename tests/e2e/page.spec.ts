/// <reference lib="dom" />
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { resolve } from "node:path";
import { toSessionView } from "../../src/server/rules.js";
import type { ActionRequest, ActionResult } from "../../src/server/actions.js";
import type { HistoryEntry } from "../../src/server/history.js";
import type { Search, SearchStatus } from "../../src/server/search.js";
import { startServer, type RunningServer } from "../../src/server/server.js";
import type { SessionView, Snapshot } from "../../src/shared/protocol.js";

const HOUR = 3_600_000;
const LIVE_ID = "11111111-1111-4111-8111-111111111111";
const PAST_ID = "33333333-3333-4333-8333-333333333333";
const LISTED_PAST_ID = "44444444-4444-4444-8444-444444444444";
const SEARCH_ID = "0123456789abcdef0123456789abcdef";

function sessions(now: number): SessionView[] {
  return [
    {
      ...toSessionView({
        name: "editor",
        sessionId: LIVE_ID,
        cwd: "C:\\repos\\sample",
        kind: "interactive",
        status: "busy",
        pid: 4321,
        startedAt: now - HOUR,
      }),
      lastActivityAt: now - 60_000,
    },
    {
      ...toSessionView({
        name: "worker",
        id: "abcd1234",
        cwd: "C:\\repos\\sample",
        kind: "background",
        state: "working",
        startedAt: now - HOUR,
      }),
    },
  ];
}

const PARKED_ID = "66666666-6666-4666-8666-666666666666";
/** A background session that has finished and has no process, so it can take a message. */
function parked(now: number): SessionView {
  return {
    ...toSessionView({
      name: "parked",
      id: "cafe0001",
      sessionId: PARKED_ID,
      cwd: "C:\\repos\\sample",
      kind: "background",
      state: "done",
      startedAt: now - HOUR,
    }),
    lastActivityAt: now - 2 * HOUR,
  };
}

const snapshot = (fields: Partial<Snapshot> = {}): Snapshot => ({
  sessions: [...sessions(Date.now()), parked(Date.now())],
  error: null,
  warnings: [],
  ...fields,
});

function historyReply(page = 0, pages = 2): ActionResult {
  const now = Date.now();
  return {
    outcome: "succeeded",
    message: "History read.",
    history: {
      page,
      pages,
      total: 52,
      allTotal: 52,
      folders: [],
      sessions: [
        {
          sessionId:
            page === 0 ? PAST_ID : "55555555-5555-4555-8555-555555555555",
          folder: "C:\\repos\\old",
          startedAt: now - 30 * HOUR,
          lastActivityAt: now - 29 * HOUR,
          gitBranch: "main",
          inList: false,
        },
        {
          sessionId: LISTED_PAST_ID,
          folder: "C:\\repos\\sample",
          title: "Tidy the sample",
          startedAt: now - 3 * HOUR,
          lastActivityAt: now - 2 * HOUR,
          inList: true,
          listedAs: "running",
        },
      ],
    },
  };
}

let server: RunningServer;
let requests: ActionRequest[];
let reply: (request: ActionRequest) => ActionResult;
let searchQueries: string[];
let polls: SearchStatus[];
let cancels: number;

test.beforeEach(async () => {
  requests = [];
  searchQueries = [];
  cancels = 0;
  polls = [
    { status: "running", filesDone: 3, filesTotal: 10 },
    {
      status: "done",
      filesDone: 10,
      filesTotal: 10,
      stopped: false,
      sessions: [
        {
          sessionId: PAST_ID,
          count: 2,
          snippets: ["…the needle in a <b>haystack</b>…", "another needle"],
          folder: "C:\\repos\\old",
          title: "Thread the needle",
          lastActivityAt: Date.now() - 29 * HOUR,
          inList: false,
        },
      ],
    },
  ];
  reply = (request) => {
    if (request.action === "history") return historyReply(request.page ?? 0);
    if (request.action === "listFolders") {
      return request.folder === "C:\\repos"
        ? {
            outcome: "succeeded",
            message: "Folders listed.",
            folder: "C:\\repos",
            folders: ["alpha", "beta"],
            drives: ["C:\\"],
          }
        : {
            outcome: "succeeded",
            message: "Folders listed.",
            folder: "C:\\Users\\me",
            folders: ["repos", "Documents"],
            drives: ["C:\\", "D:\\"],
          };
    }
    if (request.action === "start" || request.action === "fork") {
      return { outcome: "started", message: "The session started." };
    }
    return { outcome: "succeeded", message: "Done." };
  };
  const search = {
    start: (query: string) => {
      searchQueries.push(query);
      return query.trim().length >= 2 ? SEARCH_ID : null;
    },
    poll: () => polls.shift() ?? { status: "gone" },
    cancel: () => {
      cancels += 1;
      return true;
    },
  };
  server = await startServer({
    preferredPort: 0,
    webDir: resolve("dist/web"),
    onAction: (request) => {
      requests.push(request);
      return Promise.resolve(reply(request));
    },
    search: search as unknown as Search,
  });
});

test.afterEach(async () => {
  await server.close();
});

async function open(page: Page, data: Snapshot = snapshot()) {
  server.publish(data);
  await page.goto(server.loginUrl);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByText("Loading sessions…")).toHaveCount(0);
}

const views = (page: Page) => page.getByRole("navigation", { name: "Views" });

test.describe("views (0025)", () => {
  test("moves between Sessions, History, and Search by address, and Back returns", async ({
    page,
  }) => {
    await open(page);
    await expect(views(page).getByRole("link")).toHaveText([
      "Sessions",
      "History",
      "Search",
    ]);
    await expect(
      views(page).getByRole("link", { name: "Sessions" }),
    ).toHaveAttribute("aria-current", "page");

    await views(page).getByRole("link", { name: "History" }).click();
    await expect(page).toHaveURL(/#history$/);
    await expect(page.getByRole("heading", { name: /^History/ })).toBeFocused();
    await expect(page.getByText("editor")).toHaveCount(0);

    await views(page).getByRole("link", { name: "Search" }).click();
    await expect(page.getByRole("heading", { name: "Search" })).toBeFocused();

    await page.goBack();
    await expect(page).toHaveURL(/#history$/);
    await expect(page.getByRole("heading", { name: /^History/ })).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: /^History/ })).toBeVisible();
    // The page key survives the reload, so History still loads.
    await expect(page.getByText("C:\\repos\\old").first()).toBeVisible();
  });
});

test.describe("New session (FR-32)", () => {
  test("starts a background session from the form, and focus returns to the button", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "New session…" }).click();
    const dialog = page.getByRole("dialog", { name: "New session" });
    await expect(dialog.getByLabel("Folder")).toBeFocused();
    await dialog.getByLabel("Folder").fill("C:\\repos\\sample");
    await dialog.getByLabel("Name (optional)").fill("tidy");
    await dialog.getByLabel("Prompt", { exact: true }).fill("Tidy the README");
    await dialog.getByRole("button", { name: "Start session" }).click();
    await expect(dialog).toHaveCount(0);
    expect(requests.at(-1)).toEqual({
      action: "start",
      folder: "C:\\repos\\sample",
      kind: "background",
      name: "tidy",
      prompt: "Tidy the README",
    });
    await expect(page.locator("[data-announcer]")).toHaveText(
      "New session: The session started.",
    );
    await expect(
      page.getByRole("button", { name: "New session…" }),
    ).toBeFocused();
  });

  test("a terminal session sends no prompt, and a refusal stays in the form", async ({
    page,
  }) => {
    reply = () => ({ outcome: "refused", message: "A name can't contain %." });
    await open(page);
    await page.getByRole("button", { name: "New session…" }).click();
    const dialog = page.getByRole("dialog", { name: "New session" });
    await dialog.getByLabel("Folder").fill("C:\\repos\\sample");
    await dialog.getByText("In a new terminal").click();
    await expect(dialog.getByLabel("Prompt", { exact: true })).toHaveCount(0);
    await dialog.getByLabel("Name (optional)").fill("50%");
    await dialog.getByRole("button", { name: "Start session" }).click();
    await expect(dialog.getByRole("alert")).toHaveText(
      "A name can't contain %.",
    );
    expect(requests.at(-1)).toEqual({
      action: "start",
      folder: "C:\\repos\\sample",
      kind: "interactive",
      name: "50%",
    });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "New session…" }),
    ).toBeFocused();
  });

  test("Browse lists folders through the server and fills the folder in", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: "New session…" }).click();
    const dialog = page.getByRole("dialog", { name: "New session" });
    await dialog.getByRole("button", { name: "Browse…" }).click();
    await expect(dialog.getByText("C:\\Users\\me")).toBeVisible();
    await expect(
      dialog.getByRole("list", { name: "Drives" }).getByRole("button"),
    ).toHaveText(["C:\\", "D:\\"]);
    await dialog.getByRole("button", { name: "Up one level" }).click();
    expect(requests.at(-1)).toEqual({
      action: "listFolders",
      folder: "C:\\Users",
    });
    reply = (request) =>
      request.action === "listFolders"
        ? {
            outcome: "succeeded",
            message: "Folders listed.",
            folder: "C:\\repos",
            folders: ["alpha", "beta"],
            drives: [],
          }
        : { outcome: "succeeded", message: "Done." };
    await dialog.getByRole("button", { name: "Up one level" }).click();
    await expect(dialog.getByText("C:\\repos", { exact: true })).toBeFocused();
    await dialog.getByRole("button", { name: "Use this folder" }).click();
    await expect(dialog.getByLabel("Folder")).toHaveValue("C:\\repos");
    await expect(dialog.getByLabel("Folder")).toBeFocused();
  });
});

test.describe("Fork (FR-33)", () => {
  test("is offered on rows with a session ID, and runs in the session's own folder", async ({
    page,
  }) => {
    await open(page);
    const editor = page.getByRole("group", { name: /"editor"/ });
    await expect(editor.getByRole("button", { name: "Fork…" })).toBeVisible();
    await expect(
      page.getByRole("group", { name: /"worker"/ }).getByRole("button", {
        name: "Fork…",
      }),
    ).toHaveCount(0);

    await editor.getByRole("button", { name: "Fork…" }).click();
    const dialog = page.getByRole("dialog", { name: "Fork session" });
    // Its first field takes focus, so the ring shows where the keyboard is (NFR-16).
    await expect(
      dialog.getByRole("radio", { name: "Background, with a prompt" }),
    ).toBeFocused();
    await expect(dialog).toContainText("Folder: C:\\repos\\sample");
    await expect(dialog.getByLabel("Folder")).toHaveCount(0);
    await dialog.getByText("In a new terminal").click();
    await dialog.getByRole("button", { name: "Fork session" }).click();
    await expect(dialog).toHaveCount(0);
    expect(requests.at(-1)).toEqual({
      action: "fork",
      key: LIVE_ID,
      kind: "interactive",
    });
    await expect(editor.getByRole("button", { name: "Fork…" })).toBeFocused();
  });
});

test.describe("History (FR-35)", () => {
  test("lists past sessions with Resume and Fork, pages, and offers no Resume for a running one", async ({
    page,
  }) => {
    await open(page);
    await views(page).getByRole("link", { name: "History" }).click();
    await expect(
      page.getByRole("heading", { name: "History (52)" }),
    ).toBeVisible();
    const past = page.getByRole("group", { name: /C:\\repos\\old/ });
    // A session with a title is named by it, with its folder's own name (0033).
    const listed = page.getByRole("group", {
      name: /"Tidy the sample" in sample/,
    });
    await expect(
      page.getByText("Tidy the sample", { exact: true }),
    ).toBeVisible();
    await expect(past.getByRole("button")).toHaveText(["Resume", "Fork…"]);
    await expect(listed.getByRole("button")).toHaveText(["Fork…"]);
    await expect(
      page.getByText(
        "Also in the session list. It's still running, so it can't be resumed.",
      ),
    ).toBeVisible();

    await past.getByRole("button", { name: "Resume" }).click();
    await expect(page.getByText("Resume: Done.")).toBeVisible();
    expect(requests.at(-1)).toEqual({ action: "resume", key: PAST_ID });

    // By keyboard, focus stays on the button while the page loads, then moves to the heading.
    await page.route("**/api/actions", async (route) => {
      if (route.request().postDataJSON()?.page === 1) {
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      await route.continue();
    });
    await page.getByRole("button", { name: "Older", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("button", { name: "Older", exact: true }),
    ).toBeFocused();
    await expect(page.getByText("Page 2 of 2")).toBeVisible();
    expect(requests.at(-1)).toEqual({ action: "history", page: 1 });
    await expect(
      page.getByRole("heading", { name: "History (52)" }),
    ).toBeFocused();
  });
});

test.describe("what a listed session offers in History (0035)", () => {
  const show = (fields: Partial<HistoryEntry>) => {
    const base = historyReply(0, 1);
    reply = (request) =>
      request.action === "history" && base.history !== undefined
        ? {
            ...base,
            history: {
              ...base.history,
              sessions: base.history.sessions.slice(1).map((entry) => {
                const shown = { ...entry };
                delete shown.listedAs;
                return { ...shown, ...fields };
              }),
            },
          }
        : { outcome: "started", message: "Terminal started." };
  };

  test("Open and Fork for a background session the main list no longer shows", async ({
    page,
  }) => {
    show({ inList: false, listedAs: "background" });
    await open(page);
    await views(page).getByRole("link", { name: "History" }).click();
    const row = page.getByRole("group", { name: /"Tidy the sample"/ });
    await expect(row.getByRole("button")).toHaveText(["Open", "Fork…"]);
    await expect(page.getByText("Also in the session list")).toHaveCount(0);
    await row.getByRole("button", { name: "Open" }).click();
    await expect(page.getByText("Open: Terminal started.")).toBeVisible();
    expect(requests.at(-1)).toEqual({ action: "open", key: LISTED_PAST_ID });
  });

  test("Open goes to the background session's short ID (0036)", async ({
    page,
  }) => {
    show({ inList: true, listedAs: "background", openId: "abcd1234" });
    await open(page);
    await views(page).getByRole("link", { name: "History" }).click();
    const row = page.getByRole("group", { name: /"Tidy the sample"/ });
    await row.getByRole("button", { name: "Open" }).click();
    await expect(page.getByText("Open: Terminal started.")).toBeVisible();
    expect(requests.at(-1)).toEqual({ action: "open", key: "abcd1234" });
  });

  test("Resume and Fork, with a note, for a conversation left with /clear (0036)", async ({
    page,
  }) => {
    show({ inList: false, cleared: true });
    await open(page);
    await views(page).getByRole("link", { name: "History" }).click();
    const row = page.getByRole("group", { name: /"Tidy the sample"/ });
    await expect(row.getByRole("button")).toHaveText(["Resume", "Fork…"]);
    await expect(
      page.getByText(
        "Its background session moved to a newer conversation after /clear.",
      ),
    ).toBeVisible();
    await row.getByRole("button", { name: "Resume" }).click();
    await expect(page.getByText("Resume: Terminal started.")).toBeVisible();
    expect(requests.at(-1)).toEqual({ action: "resume", key: LISTED_PAST_ID });
  });

  test("focus moves to the row when a refresh takes away the focused button, which keeps its label while it runs (0037)", async ({
    page,
  }) => {
    const usage = { groups: [], counting: true, cost: 0, unpriced: [] };
    show({ inList: false, usage });
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/actions", async (route) => {
      const { action } = route.request().postDataJSON() as { action: string };
      if (action === "resume") await held;
      await route.continue();
    });
    await open(page);
    await views(page).getByRole("link", { name: "History" }).click();
    const buttons = page
      .getByRole("group", { name: /"Tidy the sample"/ })
      .getByRole("button");
    await expect(buttons).toHaveText(["Resume", "Fork…"]);
    await buttons.first().focus();
    await page.keyboard.press("Enter");
    await expect(buttons.first()).toHaveText(/Resuming…/);

    // The next read, 5 seconds later, finds it running.
    show({ inList: true, listedAs: "running" });
    await expect(page.getByText("It's still running")).toBeVisible({
      timeout: 10_000,
    });
    await expect(buttons.first()).toHaveText(/Resuming…/);
    await expect(buttons.first()).toBeFocused();

    // The user has scrolled away meanwhile, and the page doesn't jump back.
    await page.evaluate(() => {
      document.body.style.paddingBottom = "3000px";
      window.scrollTo(0, 2000);
    });
    release();
    await expect(buttons).toHaveText(["Fork…"]);
    await expect(
      page.locator(`[data-session-key="${LISTED_PAST_ID}"]`),
    ).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(1500);
  });

  test("focus moves to the heading when a refresh takes away the whole row (0037)", async ({
    page,
  }) => {
    const usage = { groups: [], counting: true, cost: 0, unpriced: [] };
    show({ inList: false, usage });
    await open(page);
    await views(page).getByRole("link", { name: "History" }).click();
    const row = page.getByRole("group", { name: /"Tidy the sample"/ });
    await row.getByRole("button", { name: "Resume" }).focus();

    show({ sessionId: "99999999-9999-4999-8999-999999999999", title: "Other" });
    await expect(row).toHaveCount(0, { timeout: 10_000 });
    await expect(
      page.getByRole("heading", { name: "History (52)" }),
    ).toBeFocused();
  });

  test("only Open for a background session whose folder has gone", async ({
    page,
  }) => {
    show({ inList: false, listedAs: "background", folderUsable: false });
    await open(page);
    await views(page).getByRole("link", { name: "History" }).click();
    const row = page.getByRole("group", { name: /"Tidy the sample"/ });
    await expect(row.getByRole("button")).toHaveText(["Open"]);
    await expect(
      page.getByText("so it can't be forked from here."),
    ).toBeVisible();
  });

  test("Resume and Fork for a finished session that's also in the list", async ({
    page,
  }) => {
    show({ listedAs: "finished" });
    await open(page);
    await views(page).getByRole("link", { name: "History" }).click();
    const row = page.getByRole("group", { name: /"Tidy the sample"/ });
    await expect(row.getByRole("button")).toHaveText(["Resume", "Fork…"]);
    await expect(
      page.getByText("Also in the session list.", { exact: true }),
    ).toBeVisible();
  });
});

test.describe("Search (FR-36)", () => {
  test("searches, shows progress, then matches as plain text, with Resume and Fork", async ({
    page,
  }) => {
    await open(page);
    await views(page).getByRole("link", { name: "Search" }).click();
    const box = page.getByRole("searchbox", {
      name: "Search your prompts and Claude's replies",
    });
    await box.fill("needle");
    await box.press("Enter");
    await expect(
      page
        .getByRole("region", { name: "Search" })
        .getByText("1 conversation matches."),
    ).toBeVisible();
    expect(searchQueries).toEqual(["needle"]);
    // A result is named by its session's title, not its folder (0033).
    const matches = page.getByRole("list", {
      name: /Matches in "Thread the needle" in old/,
    });
    // Snippets are shown as text, never as markup.
    await expect(matches.getByRole("listitem")).toHaveText([
      "…the needle in a <b>haystack</b>…",
      "another needle",
    ]);
    await expect(page.getByText("2 matches")).toBeVisible();
    await expect(
      page
        .getByRole("group", { name: /"Thread the needle" in old/ })
        .getByRole("button"),
    ).toHaveText(["Resume", "Fork…"]);
    await expect(page.locator("[data-announcer]")).toHaveText(
      "1 conversation matches.",
    );
  });

  test("opens a background session from a result, and offers only Fork when it can't be checked (0037)", async ({
    page,
  }) => {
    const hit = (sessionId: string, title: string) => ({
      sessionId,
      title,
      count: 1,
      snippets: ["needle"],
      folder: "C:\\repos\\old",
      lastActivityAt: Date.now() - HOUR,
    });
    polls = [
      {
        status: "done",
        filesDone: 2,
        filesTotal: 2,
        stopped: false,
        sessions: [
          {
            ...hit(PAST_ID, "In the background"),
            inList: false,
            listedAs: "background",
            openId: "abcd1234",
          },
          hit(LISTED_PAST_ID, "Unchecked"),
        ],
      },
    ];
    await open(page);
    await views(page).getByRole("link", { name: "Search" }).click();
    await page.getByRole("searchbox").fill("needle");
    await page.getByRole("searchbox").press("Enter");

    await expect(
      page.getByRole("group", { name: /"Unchecked"/ }).getByRole("button"),
    ).toHaveText(["Fork…"]);
    await expect(
      page.getByText("Couldn't check whether it's still running"),
    ).toHaveCount(1);
    const row = page.getByRole("group", { name: /"In the background"/ });
    await expect(row.getByRole("button")).toHaveText(["Open", "Fork…"]);
    await row.getByRole("button", { name: "Open" }).click();
    await expect(page.getByText("Open: Done.")).toBeVisible();
    expect(requests.at(-1)).toEqual({ action: "open", key: "abcd1234" });
  });

  test("cancels a running search when asked, and when leaving the view", async ({
    page,
  }) => {
    polls = Array.from({ length: 100 }, () => ({
      status: "running" as const,
      filesDone: 1,
      filesTotal: 10,
    }));
    await open(page);
    await views(page).getByRole("link", { name: "Search" }).click();
    const box = page.getByRole("searchbox");
    await box.fill("needle");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByText("1 of 10 conversations read")).toBeVisible();
    await page.getByRole("button", { name: "Cancel search" }).click();
    await expect.poll(() => cancels).toBe(1);

    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByText("1 of 10 conversations read")).toBeVisible();
    await views(page).getByRole("link", { name: "Sessions" }).click();
    await expect.poll(() => cancels).toBe(2);
  });
});

test.describe("races and edges (review of #64)", () => {
  test("a search cancelled while it's starting is stopped on the server, and never polled", async ({
    page,
  }) => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/search", async (route) => {
      await held;
      await route.continue();
    });
    await open(page);
    await views(page).getByRole("link", { name: "Search" }).click();
    await page.getByRole("searchbox").fill("needle");
    await page.getByRole("searchbox").press("Enter");
    await page.getByRole("button", { name: "Cancel search" }).click();
    await expect(page.getByRole("searchbox")).toBeFocused();
    release();
    await expect.poll(() => cancels).toBe(1);
    // Two polls were waiting; neither was taken.
    await page.waitForTimeout(1200);
    expect(polls).toHaveLength(2);
  });

  test("says when results have gone", async ({ page }) => {
    polls = [{ status: "gone" }];
    await open(page);
    await views(page).getByRole("link", { name: "Search" }).click();
    await page.getByRole("searchbox").fill("needle");
    await page.getByRole("searchbox").press("Enter");
    await expect(page.getByRole("alert")).toHaveText(
      "The search's results are no longer available. Search again.",
    );
  });

  test("offers no Resume or Fork in History where the folder can't be used", async ({
    page,
  }) => {
    const base = historyReply(0, 1);
    reply = (request) =>
      request.action === "history" && base.history !== undefined
        ? {
            ...base,
            history: {
              ...base.history,
              sessions: base.history.sessions.map((entry, index) =>
                index === 0 ? { ...entry, folderUsable: false } : entry,
              ),
            },
          }
        : { outcome: "succeeded", message: "Done." };
    await open(page);
    await views(page).getByRole("link", { name: "History" }).click();
    await expect(
      page.getByText("Its folder is gone or isn't on a local drive"),
    ).toBeVisible();
    await expect(
      page.getByRole("group", { name: /C:\\repos\\old/ }),
    ).toHaveCount(0);
    await expect(
      page
        .getByRole("group", { name: /"Tidy the sample" in sample/ })
        .getByRole("button"),
    ).toHaveText(["Fork…"]);
  });

  test("a form can't be closed while its start is pending", async ({
    page,
  }) => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/actions", async (route) => {
      if (route.request().postDataJSON()?.action === "start") await held;
      await route.continue();
    });
    await open(page);
    await page.getByRole("button", { name: "New session…" }).click();
    const dialog = page.getByRole("dialog", { name: "New session" });
    await dialog.getByLabel("Folder").fill("C:\\repos\\sample");
    await dialog.getByLabel("Prompt", { exact: true }).fill("Go");
    await dialog.getByRole("button", { name: "Start session" }).click();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    release();
    await expect(dialog).toHaveCount(0);
  });
});

test.describe("Send (FR-37)", () => {
  const sendButton = (page: Page) =>
    page
      .getByRole("group", { name: /"parked"/ })
      .getByRole("button", { name: "Send…" });

  test("is offered only on a background session with no process, and sends what's typed", async ({
    page,
  }) => {
    await open(page);
    await expect(sendButton(page)).toBeVisible();
    await expect(
      page.getByRole("group", { name: /"worker"/ }).getByRole("button", {
        name: "Send…",
      }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("group", { name: /"editor"/ }).getByRole("button", {
        name: "Send…",
      }),
    ).toHaveCount(0);

    await sendButton(page).click();
    const dialog = page.getByRole("dialog", { name: "Send a message" });
    await expect(dialog.getByLabel("Message", { exact: true })).toBeFocused();
    await dialog
      .getByLabel("Message", { exact: true })
      .fill("Carry on, please.");
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(requests.at(-1)).toEqual({
      action: "send",
      key: "cafe0001",
      message: "Carry on, please.",
    });
    await expect(page.locator("[data-announcer]")).toContainText("Send,");
    await expect(page.locator("[data-announcer]")).not.toContainText(
      "Carry on",
    );
    await expect(sendButton(page)).toBeFocused();
  });

  test("keeps a refusal in the form, and closes on an unknown result so it isn't sent twice", async ({
    page,
  }) => {
    reply = () => ({
      outcome: "refused",
      message: "The session has changed. Check it and try again.",
    });
    await open(page);
    await sendButton(page).click();
    const dialog = page.getByRole("dialog", { name: "Send a message" });
    await dialog.getByLabel("Message", { exact: true }).fill("hi");
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    await expect(dialog.getByRole("alert")).toHaveText(
      "The session has changed. Check it and try again.",
    );
    reply = () => ({
      outcome: "unknown",
      message:
        "Claude Code didn't answer in time, so the message may have been sent. Check the session.",
    });
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("[data-announcer]")).toContainText(
      "may have been sent",
    );
  });

  test("highlights the new session Claude Code started instead, once it's listed", async ({
    page,
  }) => {
    reply = () => ({
      outcome: "started",
      message:
        "Claude Code started a new session, 78fe91f0, with your message, because this one was running.",
      newSessionId: "78fe91f0",
    });
    await open(page);
    await sendButton(page).click();
    const dialog = page.getByRole("dialog", { name: "Send a message" });
    await dialog.getByLabel("Message", { exact: true }).fill("hi");
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const now = Date.now();
    server.publish(
      snapshot({
        sessions: [
          ...sessions(now),
          parked(now),
          toSessionView({
            name: "the copy",
            id: "78fe91f0",
            cwd: "C:\\repos\\sample",
            kind: "background",
            state: "working",
            pid: 99,
            startedAt: now,
          }),
        ],
      }),
    );
    await expect(
      page.locator('[data-session-key="78fe91f0"][data-highlighted="true"]'),
    ).toBeVisible();
  });

  test("keeps focus on the row when Send… goes away as the session runs (NFR-8)", async ({
    page,
  }) => {
    await open(page);
    await sendButton(page).click();
    const dialog = page.getByRole("dialog", { name: "Send a message" });
    await dialog.getByLabel("Message", { exact: true }).fill("hi");
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(sendButton(page)).toBeFocused();
    const now = Date.now();
    server.publish(
      snapshot({
        sessions: [
          ...sessions(now),
          {
            ...parked(now),
            state: "working",
            statusLabel: "working",
            finished: false,
            pid: 77,
          },
        ],
      }),
    );
    await expect(sendButton(page)).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.activeElement
              ?.closest("[data-session-key]")
              ?.getAttribute("data-session-key") ??
            document.activeElement?.tagName,
        ),
      )
      .toBe("cafe0001");
  });

  test("keeps focus on the row when Send… goes away while the send runs, with no later update (BUG-A)", async ({
    page,
  }) => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/actions", async (route) => {
      if (route.request().postDataJSON()?.action === "send") await held;
      await route.continue();
    });
    await open(page);
    await sendButton(page).focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Send a message" });
    await page.keyboard.type("hi");
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    // The session gains a process while Claude Code runs, so Send… goes before the answer.
    const now = Date.now();
    server.publish(
      snapshot({
        sessions: [
          ...sessions(now),
          {
            ...parked(now),
            state: "working",
            statusLabel: "working",
            finished: false,
            pid: 77,
          },
        ],
      }),
    );
    await expect(sendButton(page)).toHaveCount(0);
    release();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.activeElement
              ?.closest("[data-session-key]")
              ?.getAttribute("data-session-key") ??
            document.activeElement?.tagName,
        ),
      )
      .toBe("cafe0001");
  });

  test("closes on a failed result too, since the message may have gone", async ({
    page,
  }) => {
    reply = () => ({
      outcome: "failed",
      message:
        "Claude Code took the message, but the session failed straight away.",
    });
    await open(page);
    await sendButton(page).click();
    const dialog = page.getByRole("dialog", { name: "Send a message" });
    await dialog.getByLabel("Message", { exact: true }).fill("hi");
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("[data-announcer]")).toContainText(
      "failed straight away",
    );
  });

  test("isn't offered on a finished background session that still has a process, which keeps Open", async ({
    page,
  }) => {
    const now = Date.now();
    await open(
      page,
      snapshot({
        sessions: [...sessions(now), { ...parked(now), pid: 55 }],
      }),
    );
    const actions = page.getByRole("group", { name: /"parked"/ });
    await expect(actions.getByRole("button", { name: "Open" })).toBeVisible();
    await expect(sendButton(page)).toHaveCount(0);
  });

  test("isn't offered where the folder has gone", async ({ page }) => {
    await open(page, snapshot({ missingFolders: [PARKED_ID] }));
    await expect(page.getByText("parked").first()).toBeVisible();
    await expect(sendButton(page)).toHaveCount(0);
  });

  test("isn't offered while actions are turned off", async ({ page }) => {
    await open(page, snapshot({ actionsBlocked: "Actions are turned off." }));
    await expect(page.getByText("parked").first()).toBeVisible();
    await expect(sendButton(page)).toHaveCount(0);
  });

  test("isn't offered on the protected session", async ({ page }) => {
    await open(page, snapshot({ protectedSessions: [PARKED_ID] }));
    await expect(page.getByText("parked").first()).toBeVisible();
    await expect(sendButton(page)).toHaveCount(0);
  });
});

test.describe("accessibility (NFR-16)", () => {
  const check = async (page: Page) => {
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(violations).toEqual([]);
  };

  for (const colorScheme of ["light", "dark"] as const) {
    test(`${colorScheme} theme has no automated WCAG violations in the new views and forms`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await open(page);
      await page.getByRole("button", { name: "New session…" }).click();
      const dialog = page.getByRole("dialog", { name: "New session" });
      await dialog.getByRole("button", { name: "Browse…" }).click();
      await expect(dialog.getByText("C:\\Users\\me")).toBeVisible();
      await check(page);
      await dialog.getByRole("button", { name: "Cancel" }).click();

      await page
        .getByRole("group", { name: /"editor"/ })
        .getByRole("button", { name: "Fork…" })
        .click();
      await expect(
        page.getByRole("dialog", { name: "Fork session" }),
      ).toBeVisible();
      await check(page);
      await page.getByRole("button", { name: "Cancel" }).click();

      await page
        .getByRole("group", { name: /"parked"/ })
        .getByRole("button", { name: "Send…" })
        .click();
      await expect(
        page.getByRole("dialog", { name: "Send a message" }),
      ).toBeVisible();
      await check(page);
      await page.getByRole("button", { name: "Cancel" }).click();

      await views(page).getByRole("link", { name: "History" }).click();
      await expect(page.getByText("Page 1 of 2")).toBeVisible();
      await check(page);

      await views(page).getByRole("link", { name: "Search" }).click();
      await page.getByRole("searchbox").fill("needle");
      await page.getByRole("searchbox").press("Enter");
      await expect(
        page
          .getByRole("region", { name: "Search" })
          .getByText("1 conversation matches."),
      ).toBeVisible();
      await check(page);
    });
  }
});
