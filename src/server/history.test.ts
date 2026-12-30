import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionView } from "../shared/protocol.js";
import {
  createHistory,
  FORK_COPY_MS,
  HEAD_BYTES,
  HISTORY_PAGE_SIZE,
  readHead,
  readLastTimestamp,
  startTime,
  type UsageReader,
} from "./history.js";
import { createTranscriptReader } from "./transcripts.js";

// Close to now, so a freshly written file doesn't look like a fork with copied timestamps.
const T0 = Date.now() - 30_000;
const id = (n: number) =>
  `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ccsm-history-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function transcript(
  project: string,
  sessionId: string,
  lines: unknown[],
  modifiedAt?: number,
): string {
  mkdirSync(join(root, project), { recursive: true });
  const file = join(root, project, `${sessionId}.jsonl`);
  writeFileSync(
    file,
    lines.map((line) => JSON.stringify(line)).join("\n") + "\n",
  );
  if (modifiedAt !== undefined)
    utimesSync(file, modifiedAt / 1000, modifiedAt / 1000);
  return file;
}

const header = { type: "summary", leafUuid: "x" };
const user = (time: number, cwd = "C:\\work\\alpha") => ({
  type: "user",
  cwd,
  sessionId: "ignored",
  timestamp: new Date(time).toISOString(),
  gitBranch: "main",
  message: { role: "user", content: "private prompt text" },
});

const noUsage: UsageReader = (sessions) =>
  Promise.resolve({ sessions, warnings: [], readings: new Map() });

describe("reading a transcript's start (U-23)", () => {
  it("takes the first cwd and the first timestamp, and no message text", async () => {
    const file = transcript("p", id(1), [
      header,
      user(T0, "C:\\first"),
      user(T0 + 5000, "C:\\second"),
    ]);
    const head = await readHead(file);
    expect(head).toEqual({ folder: "C:\\first", firstTimestamp: T0 });
    expect(JSON.stringify(head)).not.toContain("private");
  });

  it("reads only the first 64 KB, and ignores a cut-off last line", async () => {
    const big = { type: "x", pad: "y".repeat(HEAD_BYTES) };
    const file = transcript("p", id(2), [header, big, user(T0)]);
    expect(await readHead(file)).toEqual({
      folder: null,
      firstTimestamp: null,
    });
  });

  it("uses the file's creation time for a fork, whose first timestamps are copied", () => {
    expect(startTime(T0, T0 + 1000)).toBe(T0);
    expect(startTime(T0, T0 + FORK_COPY_MS + 1)).toBe(T0 + FORK_COPY_MS + 1);
    expect(startTime(null, T0)).toBeNull();
  });
});

describe("History pages (FR-35)", () => {
  it("lists every main transcript newest first, with no names, and leaves out empty ones", async () => {
    transcript("a", id(1), [header, user(T0)], T0 + 1000);
    transcript("b", id(2), [header, user(T0, "C:\\work\\beta")], T0 + 2000);
    transcript("b", id(3), [header], T0 + 3000);
    mkdirSync(join(root, "b", id(2)), { recursive: true });
    writeFileSync(join(root, "b", id(2), "agent-sub.jsonl"), "{}\n");
    writeFileSync(join(root, "b", "not-a-session.jsonl"), "{}\n");
    const history = createHistory({ root, read: noUsage });
    const page = await history.page(0, []);
    // The transcript with no messages isn't counted.
    expect(page.total).toBe(2);
    expect(page.sessions.map((entry) => entry.sessionId)).toEqual([
      id(2),
      id(1),
    ]);
    expect(page.sessions[0]).toMatchObject({
      folder: "C:\\work\\beta",
      startedAt: T0,
      inList: false,
    });
    expect(JSON.stringify(page)).not.toContain("private");
    expect(JSON.stringify(page)).not.toContain("name");
  });

  it("pages 50 at a time, clamping a page past the end", async () => {
    for (let i = 0; i < HISTORY_PAGE_SIZE + 3; i += 1) {
      transcript("p", id(i), [user(T0 + i)], T0 + i * 1000);
    }
    const history = createHistory({ root, read: noUsage });
    const first = await history.page(0, []);
    expect(first.pages).toBe(2);
    expect(first.sessions).toHaveLength(HISTORY_PAGE_SIZE);
    const last = await history.page(99, []);
    expect(last.page).toBe(1);
    expect(last.sessions).toHaveLength(3);
  });

  it("marks sessions Claude Code still lists", async () => {
    transcript("p", id(1), [user(T0)]);
    const history = createHistory({ root, read: noUsage });
    const listing = [{ sessionId: id(1) } as SessionView];
    expect((await history.page(0, listing)).sessions[0]?.inList).toBe(true);
  });

  it("says what a listed session is, on a page and in search details (0035)", async () => {
    for (const n of [1, 2, 3, 4, 5]) transcript("p", id(n), [user(T0)]);
    const view = (n: number, fields: Partial<SessionView>): SessionView => ({
      sessionId: id(n),
      needsAttention: false,
      attentionReason: null,
      finished: false,
      statusLabel: "",
      ...fields,
    });
    const listing = [
      view(1, { kind: "interactive" }),
      view(2, { kind: "interactive", finished: true }),
      // Listed twice, once running: it must never be offered Resume.
      view(4, { kind: "interactive", finished: true }),
      view(4, { kind: "interactive" }),
    ];
    const hidden = [
      view(3, { kind: "background", id: "abcd1234", finished: true }),
    ];
    const expected = new Map([
      [id(1), [true, "running"]],
      [id(2), [true, "finished"]],
      [id(3), [false, "background"]],
      [id(4), [true, "running"]],
      [id(5), [false, undefined]],
    ]);
    const history = createHistory({ root, read: noUsage });
    const { sessions } = await history.page(0, listing, hidden);
    expect(
      new Map(sessions.map((e) => [e.sessionId, [e.inList, e.listedAs]])),
    ).toEqual(expected);
    const found = await history.places([...expected.keys()], listing, hidden);
    expect(
      new Map([...found].map(([key, e]) => [key, [e.inList, e.listedAs]])),
    ).toEqual(expected);
  });

  it("tells a listed session of another kind apart from one that isn't listed (0037)", async () => {
    const view = (n: number, fields: Partial<SessionView>): SessionView => ({
      sessionId: id(n),
      needsAttention: false,
      attentionReason: null,
      finished: true,
      statusLabel: "",
      ...fields,
    });
    const hidden = [
      view(1, { kind: "something-new" }),
      // No short ID, so it can't be opened.
      view(2, { kind: "background" }),
      // Claude Code still lists it, so Resume would be refused.
      view(3, { kind: "interactive", state: "done" }),
    ];
    const history = createHistory({ root, read: noUsage });
    const found = await history.places([1, 2, 3, 4].map(id), [], hidden);
    for (const n of [1, 2, 3]) {
      expect(found.get(id(n))).toEqual({ inList: false, listedAs: "other" });
    }
    expect(found.get(id(4))).toEqual({ inList: false });
    // Whichever comes first, Resume isn't offered if either rules it out.
    const twice = [
      view(5, { kind: "interactive" }),
      view(5, { kind: "something-new" }),
    ];
    for (const listing of [twice, [...twice].reverse()]) {
      const places = await history.places([id(5)], listing);
      expect(places.get(id(5))?.listedAs).toBe("other");
    }
  });

  describe("after /clear in a background session (0036)", () => {
    /** A conversation begun with /clear from another, as Claude Code writes it. */
    const begunFrom = (n: number, left: number, kind?: "bg", via = "clear") =>
      transcript("p", id(n), [
        {
          type: "derived-from",
          v: 1,
          sessionId: id(n),
          sessions: [{ type: "claude_code_session", id: id(left), via }],
        },
        { ...user(T0 + n), ...(kind && { sessionKind: kind }) },
      ]);
    const job = (
      n: number,
      fields: Partial<SessionView> = {},
    ): SessionView => ({
      sessionId: id(n),
      id: "abcd1234",
      kind: "background",
      state: "done",
      needsAttention: false,
      attentionReason: null,
      finished: true,
      statusLabel: "",
      ...fields,
    });
    const offered = async (
      listing: SessionView[],
      hidden: SessionView[] = [],
    ) => {
      const history = createHistory({ root, read: noUsage });
      const page = await history.page(0, listing, hidden);
      const ids = page.sessions.map((entry) => entry.sessionId);
      const found = await history.places(ids, listing, hidden);
      const pick = (e: {
        inList: boolean;
        listedAs?: string;
        openId?: string;
        cleared?: true;
      }) => [e.inList, e.listedAs, e.openId, e.cleared];
      const shown = Object.fromEntries(
        page.sessions.map((e) => [Number(e.sessionId.slice(0, 8)), pick(e)]),
      );
      // Search says the same as History.
      expect(
        Object.fromEntries(
          [...found].map(([key, e]) => [Number(key.slice(0, 8)), pick(e)]),
        ),
      ).toEqual(shown);
      return shown;
    };
    const none = [false, undefined, undefined, undefined];
    const left = [false, undefined, undefined, true];

    it("gives Open to the newest conversation, though the first one's ID is listed", async () => {
      transcript("p", id(1), [user(T0)]);
      begunFrom(2, 1, "bg");
      begunFrom(3, 2, "bg");
      const newest = ["background", "abcd1234", undefined];
      expect(await offered([job(1)])).toEqual({
        1: left,
        2: left,
        3: [true, ...newest],
      });
      expect(await offered([], [job(1)])).toEqual({
        1: left,
        2: left,
        3: [false, ...newest],
      });
    });

    it("keeps Open on the listed conversation while the session runs", async () => {
      transcript("p", id(1), [user(T0)]);
      begunFrom(2, 1, "bg");
      begunFrom(3, 2, "bg");
      expect(await offered([job(2, { pid: 10, finished: false })])).toEqual({
        1: left,
        2: [true, "background", "abcd1234", undefined],
        3: none,
      });
    });

    it("never offers Resume on a conversation that's also running in a terminal", async () => {
      transcript("p", id(1), [user(T0)]);
      begunFrom(2, 1, "bg");
      const terminal = (n: number) =>
        job(n, { kind: "interactive", finished: false, pid: 11 });
      delete (terminal(1) as { id?: string }).id;
      const shown = await offered([job(1), terminal(1)]);
      expect(shown[1]?.[1]).toBe("running");
      expect((await offered([job(1), terminal(2)]))[2]?.[1]).toBe("running");
    });

    it.each([
      ["/clear in a terminal session", undefined, "clear"],
      ["another kind of link", "bg", "fork"],
    ] as const)("ignores %s", async (_label, kind, via) => {
      transcript("p", id(1), [user(T0)]);
      begunFrom(2, 1, kind, via);
      expect(await offered([job(1)])).toEqual({
        1: [true, "background", "abcd1234", undefined],
        2: none,
      });
    });

    it("goes no further when two conversations were begun from one", async () => {
      transcript("p", id(1), [user(T0)]);
      begunFrom(2, 1, "bg");
      begunFrom(3, 1, "bg");
      expect(await offered([job(1)])).toEqual({
        1: [true, "background", "abcd1234", undefined],
        2: none,
        3: none,
      });
    });

    it("stops at links that go round in a circle", async () => {
      begunFrom(1, 2, "bg");
      begunFrom(2, 1, "bg");
      expect(await offered([job(1)])).toEqual({
        1: [true, "background", "abcd1234", undefined],
        2: left,
      });
    });

    it("ignores a link copied from another session, or to something that isn't an ID", async () => {
      const line = (sessionId: string, from: string) => ({
        type: "derived-from",
        sessionId,
        sessions: [null, { id: from, via: "clear" }],
      });
      const file = (n: number, first: unknown) =>
        transcript("p", id(n), [first, { ...user(T0), sessionKind: "bg" }]);
      expect(await readHead(file(4, line(id(9), id(1))))).not.toHaveProperty(
        "clearedFrom",
      );
      expect(await readHead(file(5, line(id(5), "../x")))).not.toHaveProperty(
        "clearedFrom",
      );
      expect(await readHead(file(6, line(id(6), id(1))))).toHaveProperty(
        "clearedFrom",
        id(1),
      );
    });

    it("offers no Resume on a listed conversation that was left while its session isn't at rest", async () => {
      transcript("p", id(1), [user(T0)]);
      begunFrom(2, 1, "bg");
      expect(await offered([job(1, { state: "blocked" })])).toEqual({
        1: [false, "running", undefined, true],
        2: [true, "background", "abcd1234", undefined],
      });
    });

    it("isn't misled by a fork, whose line repeats the link of the conversation it copied", async () => {
      transcript("p", id(1), [user(T0)]);
      begunFrom(2, 1, "bg");
      transcript("p", id(3), [
        {
          type: "derived-from",
          sessionId: id(3),
          sessions: [
            { id: id(1), via: "clear" },
            { id: id(2), via: "fork" },
          ],
        },
        { ...user(T0), sessionKind: "bg" },
      ]);
      expect(await offered([job(1)])).toEqual({
        1: left,
        2: [true, "background", "abcd1234", undefined],
        3: none,
      });
    });

    it("says where a conversation stands, for Resume's check", async () => {
      transcript("p", id(1), [user(T0)]);
      begunFrom(2, 1, "bg");
      const history = createHistory({ root, read: noUsage });
      expect(await history.placeOf(id(1), [job(1)])).toEqual({
        inList: false,
        cleared: true,
      });
      expect(await history.placeOf(id(2), [job(1)])).toMatchObject({
        listedAs: "background",
      });
      expect(await history.placeOf(id(1), [])).toEqual({ inList: false });
    });
  });

  it("adds branch, model, activity, and usage from the reader, and survives its failure", async () => {
    transcript("p", id(1), [user(T0)]);
    const read = vi.fn<UsageReader>((sessions) =>
      Promise.resolve({
        sessions: sessions.map((session) => ({
          ...session,
          gitBranch: "feature",
          model: "claude-opus-5-5",
        })),
        warnings: [],
        readings: new Map(
          sessions.map(({ sessionId = "" }) => [
            sessionId,
            {
              usage: { groups: [], counting: true, cost: 0, unpriced: [] },
              bytes: 1,
              stuck: false,
              failed: false,
            },
          ]),
        ),
      }),
    );
    const page = await createHistory({ root, read }).page(0, []);
    expect(page.sessions[0]).toMatchObject({
      gitBranch: "feature",
      model: "claude-opus-5-5",
      usage: { counting: true },
    });
    const broken = createHistory({
      root,
      read: () => Promise.reject(new Error("x")),
    });
    expect((await broken.page(0, [])).sessions).toHaveLength(1);
  });

  it("reads only when asked, so a closed History reads nothing (NFR-15)", async () => {
    transcript("p", id(1), [user(T0)]);
    const read = vi.fn(noUsage);
    createHistory({ root, read });
    expect(read).not.toHaveBeenCalled();
  });

  it("works with the real transcript reader, with no message text in the result", async () => {
    transcript("p", id(1), [
      user(T0),
      {
        type: "assistant",
        timestamp: new Date(T0 + 1000).toISOString(),
        gitBranch: "main",
        message: {
          id: "msg_1",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: "private reply text" }],
          usage: {
            input_tokens: 10,
            output_tokens: 20,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        },
      },
    ]);
    const reader = createTranscriptReader(root);
    const page = await createHistory({
      root,
      read: (s, extras) => reader.enrich(s, extras),
    }).page(0, []);
    expect(page.sessions[0]?.model).toBe("claude-opus-5-5");
    expect(page.sessions[0]?.usage?.groups[0]?.output).toBe(20);
    expect(JSON.stringify(page)).not.toContain("private");
  });

  it("finds a past session's folder by ID, and refuses a malformed ID", async () => {
    transcript("p", id(7), [user(T0, "C:\\work\\gamma")]);
    const history = createHistory({ root, read: noUsage });
    expect((await history.find(id(7)))?.folder).toBe("C:\\work\\gamma");
    expect(await history.find(id(8))).toBeNull();
    expect(await history.find("../../etc")).toBeNull();
  });
});

describe("History order and turns (FR-35, review of #61)", () => {
  it("orders every page by last activity, not by when a file was last changed", async () => {
    // Sixty sessions; the files changed most recently hold the oldest activity.
    for (let i = 0; i < HISTORY_PAGE_SIZE + 10; i += 1) {
      transcript(
        "p",
        id(i),
        [user(T0 + i * 1000)],
        T0 + (HISTORY_PAGE_SIZE + 10 - i) * 60_000,
      );
    }
    const history = createHistory({ root, read: noUsage });
    const first = await history.page(0, []);
    const second = await history.page(1, []);
    const times = [...first.sessions, ...second.sessions].map(
      (entry) => entry.lastActivityAt ?? 0,
    );
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(first.sessions[0]?.sessionId).toBe(id(HISTORY_PAGE_SIZE + 9));
  });

  it("reads the last timestamp from the end of a transcript only", async () => {
    const file = transcript("p", id(1), [
      user(T0),
      user(T0 + 7000),
      { type: "summary" },
    ]);
    expect(
      await readLastTimestamp(
        file,
        (await import("node:fs")).statSync(file).size,
      ),
    ).toBe(T0 + 7000);
  });

  it("makes requests take turns, so the reader never serves two at once", async () => {
    for (let i = 0; i < 3; i += 1) transcript("p", id(i), [user(T0 + i)]);
    let active = 0;
    let most = 0;
    const read: UsageReader = async (sessions) => {
      active += 1;
      most = Math.max(most, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active -= 1;
      return { sessions, warnings: [], readings: new Map() };
    };
    const history = createHistory({ root, read });
    await Promise.all([
      history.page(0, []),
      history.page(0, []),
      history.find(id(1)),
    ]);
    expect(most).toBe(1);
  });

  it("keeps going after a request fails", async () => {
    transcript("p", id(1), [user(T0)]);
    let fail = true;
    const read: UsageReader = (sessions) => {
      if (fail) {
        fail = false;
        return Promise.reject(new Error("x"));
      }
      return Promise.resolve({ sessions, warnings: [], readings: new Map() });
    };
    const history = createHistory({ root, read });
    expect((await history.page(0, [])).sessions).toHaveLength(1);
    expect((await history.page(0, [])).sessions).toHaveLength(1);
  });

  it("shows a session found in two project folders once, from its newer file", async () => {
    transcript("old", id(1), [user(T0, "C:\\older")], T0);
    transcript("new", id(1), [user(T0, "C:\\newer")], T0 + 60_000);
    const page = await createHistory({ root, read: noUsage }).page(0, []);
    expect(page.sessions).toHaveLength(1);
    expect(page.sessions[0]?.folder).toBe("C:\\newer");
  });

  it("never starts a fork after its last activity", () => {
    expect(startTime(T0, T0 + FORK_COPY_MS * 10, T0 + 5000)).toBe(T0 + 5000);
  });
});

describe("reading the last timestamp quickly", () => {
  it("finds it in the short tail, and falls back to 256 KB when the end is one long line", async () => {
    const plain = transcript("p", id(1), [user(T0), user(T0 + 4000)]);
    const { statSync } = await import("node:fs");
    expect(
      await readLastTimestamp(plain, statSync(plain).size, 16 * 1024),
    ).toBe(T0 + 4000);
    const padded = transcript("p", id(2), [
      user(T0 + 9000),
      { type: "x", pad: "z".repeat(40 * 1024) },
    ]);
    expect(
      await readLastTimestamp(padded, statSync(padded).size, 16 * 1024),
    ).toBeNull();
    const page = await createHistory({ root, read: noUsage }).page(0, []);
    expect(
      page.sessions.find((entry) => entry.sessionId === id(2))?.lastActivityAt,
    ).toBe(T0 + 9000);
  });
});

describe("details for search results (FR-36)", () => {
  it("gives folder, last activity, and whether it's listed, for the sessions asked for only", async () => {
    transcript("a", id(1), [header, user(T0)], T0 + 1000);
    transcript("b", id(2), [header, user(T0 + 5000, "C:\\work\\beta")]);
    transcript("c", id(3), [header, user(T0)]);
    const history = createHistory({ root, read: noUsage });
    const listed = {
      sessionId: id(2),
      needsAttention: false,
      attentionReason: null,
      finished: false,
      statusLabel: "idle",
    } satisfies SessionView;
    const places = await history.places([id(1), id(2)], [listed]);
    expect(places.get(id(1))?.inList).toBe(false);
    expect(places.get(id(2))?.inList).toBe(true);
    const found = await history.describe([id(1), id(2), "not-an-id"]);
    expect([...found.keys()].sort()).toEqual([id(1), id(2)]);
    expect(found.get(id(1))).toEqual({
      folder: "C:\\work\\alpha",
      lastActivityAt: T0,
    });
    expect(found.get(id(2))).toMatchObject({
      folder: "C:\\work\\beta",
      lastActivityAt: T0 + 5000,
    });
  });
});

describe("whether a past session's folder can be used (FR-33)", () => {
  it("asks for each entry on a page and in search details, and leaves it out if the check fails", async () => {
    transcript("a", id(1), [header, user(T0)], T0 + 1000);
    transcript("b", id(2), [header, user(T0, "C:\\work\\gone")], T0 + 2000);
    const canUse = vi.fn((folder: string) =>
      folder.endsWith("gone") ? Promise.resolve(false) : Promise.resolve(true),
    );
    const history = createHistory({
      root,
      read: noUsage,
      checker: () => canUse,
    });
    const page = await history.page(0, []);
    expect(
      page.sessions.map((entry) => [entry.sessionId, entry.folderUsable]),
    ).toEqual([
      [id(2), false],
      [id(1), true],
    ]);
    const found = await history.describe([id(2)]);
    expect(found.get(id(2))?.folderUsable).toBe(false);

    const broken = createHistory({
      root,
      read: noUsage,
      checker: () => () => Promise.reject(new Error("no")),
    });
    const unknown = await broken.page(0, []);
    expect(unknown.sessions[0]?.folderUsable).toBeUndefined();
  });
});

describe("browsing by folder (FR-51, C-27)", () => {
  const make = (options: Partial<Parameters<typeof createHistory>[0]> = {}) =>
    createHistory({ root, read: noUsage, platform: "win32", ...options });

  it("lists each folder once, most recently active first, with unknown last", async () => {
    transcript("a", id(1), [user(T0, "C:\\work\\alpha")]);
    transcript("a", id(2), [user(T0 + 4000, "c:\\Work\\Alpha")]);
    transcript("b", id(3), [user(T0 + 2000, "C:\\work\\alpha\\sub")]);
    transcript("c", id(4), [user(T0 + 3000, "D:\\other\\alpha")]);
    transcript("d", id(5), [
      { type: "user", timestamp: new Date(T0 + 9000).toISOString() },
    ]);
    const page = await make().page(0, []);
    expect(page.folders).toEqual([
      // Spelled as its most recently active session does, and without its subfolder's session.
      { path: "c:\\Work\\Alpha", count: 2, lastActivityAt: T0 + 4000 },
      { path: "D:\\other\\alpha", count: 1, lastActivityAt: T0 + 3000 },
      { path: "C:\\work\\alpha\\sub", count: 1, lastActivityAt: T0 + 2000 },
      { path: null, count: 1, lastActivityAt: T0 + 9000 },
    ]);
    expect([page.total, page.allTotal]).toEqual([5, 5]);
  });

  it("keeps folders that differ only by case apart on Linux", async () => {
    transcript("a", id(1), [user(T0, "/work/a")]);
    transcript("a", id(2), [user(T0, "/work/A")]);
    const page = await make({ platform: "linux" }).page(0, []);
    expect(page.folders).toHaveLength(2);
  });

  it("gives only the chosen folder's sessions, with its own pages", async () => {
    for (let i = 0; i < HISTORY_PAGE_SIZE + 2; i += 1) {
      transcript("p", id(i), [user(T0 + i, "C:\\big")]);
    }
    transcript("q", id(900), [user(T0 + 5000, "C:\\small")]);
    transcript("r", id(901), [
      { type: "user", timestamp: new Date(T0).toISOString() },
    ]);
    const history = make();
    const big = await history.page(1, [], [], "c:\\BIG");
    expect([big.page, big.pages, big.total]).toEqual([1, 2, 52]);
    // Named as the list spells it, not as it was asked for.
    expect(big.folder).toBe("C:\\big");
    expect(await history.page(0, [])).not.toHaveProperty("folder");
    expect(big.allTotal).toBe(54);
    expect(big.sessions.map((entry) => entry.sessionId)).toEqual([
      id(1),
      id(0),
    ]);
    // The list always covers every folder.
    expect(big.folders).toHaveLength(3);
    const unknown = await history.page(0, [], [], null);
    expect(unknown.folder).toBeNull();
    expect(unknown.sessions.map((entry) => entry.sessionId)).toEqual([id(901)]);
  });

  it("gives no sessions for a folder that isn't in the list, and never checks it", async () => {
    transcript("p", id(1), [user(T0)]);
    const check = vi.fn(() => Promise.resolve(true));
    const history = make({ checker: () => check });
    for (const folder of [
      "C:\\elsewhere",
      "\\\\server\\share",
      "C:\\work",
      "C:\\work\\alpha\\..\\alpha",
      "",
      "null",
    ]) {
      const page = await history.page(0, [], [], folder);
      expect([page.total, page.pages, page.sessions]).toEqual([0, 1, []]);
      expect(page.folders).toHaveLength(1);
      expect(page).not.toHaveProperty("folder");
    }
    expect(new Set(check.mock.calls.flat())).toEqual(
      new Set(["C:\\work\\alpha"]),
    );
  });

  it("says which folders can be used, checking the page's first, and none for unknown", async () => {
    transcript("a", id(1), [user(T0 + 3000, "C:\\new")]);
    transcript("a", id(2), [user(T0 + 2000, "C:\\odd")]);
    transcript("a", id(3), [user(T0 + 1000, "C:\\gone")]);
    transcript("a", id(4), [
      { type: "user", timestamp: new Date(T0).toISOString() },
    ]);
    const check = vi.fn((folder: string) =>
      Promise.resolve(folder === "C:\\odd" ? undefined : folder === "C:\\new"),
    );
    const page = await make({ checker: () => check }).page(
      0,
      [],
      [],
      "C:\\gone",
    );
    expect(check.mock.calls[0]).toEqual(["C:\\gone"]);
    expect(check).toHaveBeenCalledTimes(3);
    expect(page.sessions[0]?.folderUsable).toBe(false);
    expect(page.folders.map(({ path, usable }) => [path, usable])).toEqual([
      ["C:\\new", true],
      ["C:\\odd", undefined],
      ["C:\\gone", false],
      [null, undefined],
    ]);
    const unknown = await make().page(0, [], [], null);
    expect(unknown.sessions[0]?.folderUsable).toBe(false);
  });

  it("answers pages and search details in time when a disk is stuck", async () => {
    transcript("a", id(1), [user(T0)]);
    const history = make({
      checker: () => () => new Promise(() => undefined),
      folderChecksMs: 20,
    });
    const page = await history.page(0, []);
    expect(page.sessions[0]).not.toHaveProperty("folderUsable");
    expect(page.folders[0]).not.toHaveProperty("usable");
    const found = await history.describe([id(1)]);
    expect(found.get(id(1))?.folder).toBe("C:\\work\\alpha");
  });

  it("doesn't make other requests wait for a stuck disk in turn", async () => {
    transcript("a", id(1), [user(T0)]);
    let started: () => void = () => undefined;
    const stuck = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release: (usable: boolean) => void = () => undefined;
    const history = make({
      checker: () => () => {
        started();
        return new Promise((resolve) => {
          release = resolve;
        });
      },
      // Never reached: the test lets the check finish itself.
      folderChecksMs: 60_000,
    });
    let answered = false;
    const waiting = Promise.all([
      history.page(0, []),
      history.describe([id(1)]),
    ]).then(() => {
      answered = true;
    });
    await stuck;
    expect((await history.find(id(1)))?.sessionId).toBe(id(1));
    expect((await history.placeOf(id(1), [])).inList).toBe(false);
    // Both came back while the page and the details were still waiting for their checks.
    expect(answered).toBe(false);
    release(true);
    await waiting;
  });

  it("reads usage only for the sessions shown, not the whole folder list", async () => {
    transcript("a", id(1), [user(T0, "C:\\one")]);
    transcript("a", id(2), [user(T0, "C:\\two")]);
    const read = vi.fn(noUsage);
    const page = await make({ read }).page(0, [], [], "C:\\one");
    expect(page.folders).toHaveLength(2);
    expect(
      read.mock.calls.map(([views]) => views.map((view) => view.sessionId)),
    ).toEqual([[id(1)]]);
  });

  it("counts an empty folder as unknown", async () => {
    transcript("a", id(1), [user(T0, "")]);
    const page = await make().page(0, []);
    expect(page.folders.map(({ path }) => path)).toEqual([null]);
  });
});

describe("session titles in History and search (0033)", () => {
  const aiTitle = (title: string) => ({ type: "ai-title", aiTitle: title });
  const customTitle = (title: string) => ({
    type: "custom-title",
    customTitle: title,
  });

  it("shows each session's title, preferring one the user set", async () => {
    transcript("a", id(1), [header, user(T0), aiTitle("Generated")], T0 + 1000);
    transcript(
      "a",
      id(2),
      [header, user(T0), customTitle("Mine"), aiTitle("Generated")],
      T0 + 2000,
    );
    transcript("a", id(3), [header, user(T0)], T0 + 3000);
    const history = createHistory({ root, read: noUsage });

    const page = await history.page(0, []);
    const titles = new Map(
      page.sessions.map((entry) => [entry.sessionId, entry.title]),
    );

    expect(titles.get(id(1))).toBe("Generated");
    expect(titles.get(id(2))).toBe("Mine");
    expect(titles.get(id(3))).toBeUndefined();
    expect(JSON.stringify(page)).not.toContain("private");
  });

  it("gives search results their title", async () => {
    transcript("a", id(1), [header, user(T0), aiTitle("Generated")]);
    const history = createHistory({ root, read: noUsage });
    const found = await history.describe([id(1)]);
    expect(found.get(id(1))?.title).toBe("Generated");
  });
});
