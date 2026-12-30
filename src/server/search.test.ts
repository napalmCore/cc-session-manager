import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSearch,
  MAX_QUERY,
  findMatches,
  matchText,
  MAX_LINE_CHARS,
  SNIPPET_LENGTH,
  type SearchFile,
  type SearchStatus,
  snippetAround,
  visibleText,
  PLACES_MS,
  SESSIONS_WITH_SNIPPETS,
} from "./search.js";

const id = (n: number) =>
  `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ccsm-search-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function transcript(n: number, lines: unknown[]): SearchFile {
  const file = join(root, `${id(n)}.jsonl`);
  writeFileSync(
    file,
    lines.map((line) => JSON.stringify(line)).join("\n") + "\n",
  );
  return { sessionId: id(n), file };
}

const typed = (text: string) => ({
  type: "user",
  origin: { kind: "human" },
  promptSource: "typed",
  message: { role: "user", content: text },
});
const reply = (text: string) => ({
  type: "assistant",
  message: { model: "claude-opus-5-5", content: [{ type: "text", text }] },
});

async function finish(
  search: ReturnType<typeof createSearch>,
  searchId: string,
) {
  for (let i = 0; i < 200; i += 1) {
    const status = search.poll(searchId);
    if (status.status !== "running") return status;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("search didn't finish");
}

describe("what search reads (U-22, FR-36)", () => {
  it.each([
    ["a typed prompt", typed("NEEDLE"), ["NEEDLE"]],
    [
      "an SDK prompt",
      {
        type: "user",
        promptSource: "sdk",
        message: { content: [{ type: "text", text: "NEEDLE" }] },
      },
      ["NEEDLE"],
    ],
    ["a visible reply", reply("NEEDLE"), ["NEEDLE"]],
    [
      "thinking",
      {
        type: "assistant",
        message: { content: [{ type: "thinking", thinking: "NEEDLE" }] },
      },
      [],
    ],
    [
      "a tool call",
      {
        type: "assistant",
        message: { content: [{ type: "tool_use", input: { q: "NEEDLE" } }] },
      },
      [],
    ],
    [
      "a tool result",
      {
        type: "user",
        toolUseResult: { stdout: "NEEDLE" },
        message: { content: "NEEDLE" },
      },
      [],
    ],
    ["an inserted message", { ...typed("NEEDLE"), isMeta: true }, []],
    [
      "a compaction summary",
      { ...typed("NEEDLE"), isCompactSummary: true },
      [],
    ],
    [
      "a task notification",
      {
        type: "user",
        origin: { kind: "task-notification" },
        message: { content: "NEEDLE" },
      },
      [],
    ],
    [
      "a command line with no origin",
      {
        type: "user",
        message: { content: "<command-name>NEEDLE</command-name>" },
      },
      [],
    ],
    [
      "a synthetic reply",
      {
        type: "assistant",
        message: {
          model: "<synthetic>",
          content: [{ type: "text", text: "NEEDLE" }],
        },
      },
      [],
    ],
    ["an API error reply", { ...reply("NEEDLE"), isApiErrorMessage: true }, []],
    ["a subagent line", { ...reply("NEEDLE"), isSidechain: true }, []],
    ["a system line", { type: "system", content: "NEEDLE" }, []],
    [
      "an attachment",
      { type: "attachment", attachment: { content: "NEEDLE" } },
      [],
    ],
    [
      "a request blob",
      { type: "api-request-blob", message: { content: "NEEDLE" } },
      [],
    ],
  ])("%s", (_label, line, expected) => {
    expect(visibleText(line as Record<string, unknown>)).toEqual(expected);
  });
});

describe("snippets (FR-36)", () => {
  it("is at most 160 characters, with the match in it, and whitespace collapsed", () => {
    const text = `${"a ".repeat(300)}\n\nTHE MATCH\t${"b ".repeat(300)}`;
    const at = text.indexOf("THE MATCH");
    const snippet = snippetAround(text, at, "THE MATCH".length);
    expect(snippet.length).toBeLessThanOrEqual(SNIPPET_LENGTH);
    expect(snippet).toContain("THE MATCH");
    expect(snippet).not.toMatch(/\s{2}|\n|\t/);
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
  });

  it("keeps a short text whole", () => {
    expect(snippetAround("find me here", 5, 2)).toBe("find me here");
  });
});

describe("searching (FR-36, NFR-15, C-16)", () => {
  it("counts matches case-insensitively and keeps up to three snippets per session", async () => {
    const files = [
      transcript(1, [
        typed("alpha Needle one"),
        reply("needle two, NEEDLE three, needle four"),
      ]),
      transcript(2, [typed("nothing here")]),
      transcript(3, [{ ...typed("needle"), isMeta: true }]),
    ];
    const search = createSearch({ files: () => Promise.resolve(files) });
    const searchId = search.start("  needle ");
    expect(searchId).toMatch(/^[0-9a-f]{32}$/);
    const result = (await finish(search, searchId ?? "")) as Extract<
      SearchStatus,
      { status: "done" }
    >;
    expect(result.status).toBe("done");
    expect(result.filesDone).toBe(3);
    expect(result.stopped).toBe(false);
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]?.count).toBe(4);
    expect(result.sessions[0]?.snippets).toHaveLength(3);
  });

  it("refuses a query under 2 or over 200 characters", () => {
    const search = createSearch({ files: () => Promise.resolve([]) });
    expect(search.start(" a ")).toBeNull();
    expect(search.start("x".repeat(MAX_QUERY + 1))).toBeNull();
    expect(search.start("ok")).not.toBeNull();
  });

  it("gives the results once, then drops them", async () => {
    const search = createSearch({
      files: () => Promise.resolve([transcript(1, [typed("needle")])]),
    });
    const searchId = search.start("needle") ?? "";
    expect((await finish(search, searchId)).status).toBe("done");
    expect(search.poll(searchId).status).toBe("gone");
  });

  it("drops unfetched results after a while, even if nothing asks again (C-16)", async () => {
    const search = createSearch({
      files: () => Promise.resolve([transcript(1, [typed("needle")])]),
      keptMs: 50,
    });
    const searchId = search.start("needle") ?? "";
    // Never polled until well after it's done and the keep time has passed.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(search.poll(searchId).status).toBe("gone");
  });

  it("cancels the old search when a new one starts, and on request", async () => {
    const files = [transcript(1, [typed("needle")])];
    const search = createSearch({ files: () => Promise.resolve(files) });
    const first = search.start("needle") ?? "";
    const second = search.start("needle") ?? "";
    expect(search.poll(first).status).toBe("gone");
    expect(search.cancel(second)).toBe(true);
    expect(search.poll(second).status).toBe("gone");
    expect(search.cancel("0".repeat(32))).toBe(false);
  });

  it("stops at its time limit with the results so far, and says so", async () => {
    const files = Array.from({ length: 40 }, (_, n) =>
      transcript(n, [typed("needle"), reply("x".repeat(70_000))]),
    );
    let time = 0;
    const search = createSearch({
      files: () => Promise.resolve(files),
      now: () => {
        time += 50;
        return time;
      },
      timeMs: 1000,
    });
    const result = (await finish(
      search,
      search.start("needle") ?? "",
    )) as Extract<SearchStatus, { status: "done" }>;
    expect(result.stopped).toBe(true);
    expect(result.filesDone).toBeLessThan(40);
    expect(result.sessions.length).toBeGreaterThan(0);
  });

  it("reports progress while it runs", async () => {
    let release: () => void = () => undefined;
    const search = createSearch({
      files: () =>
        new Promise((resolve) => {
          release = () => {
            resolve([transcript(1, [typed("needle")])]);
          };
        }),
    });
    const searchId = search.start("needle") ?? "";
    expect(search.poll(searchId)).toEqual({
      status: "running",
      filesDone: 0,
      filesTotal: 0,
    });
    release();
    expect((await finish(search, searchId)).status).toBe("done");
  });

  it("never writes the query or any text to the console or standard output", async () => {
    const written: string[] = [];
    const spies = [
      vi
        .spyOn(console, "log")
        .mockImplementation((...args) => written.push(args.join(" "))),
      vi
        .spyOn(console, "error")
        .mockImplementation((...args) => written.push(args.join(" "))),
      vi
        .spyOn(console, "warn")
        .mockImplementation((...args) => written.push(args.join(" "))),
      vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
        written.push(String(chunk));
        return true;
      }),
    ];
    try {
      const files = [transcript(1, [typed("SECRET-TEXT-4411"), "not json"])];
      const search = createSearch({ files: () => Promise.resolve(files) });
      await finish(search, search.start("SECRET-TEXT") ?? "");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(written.join("\n")).not.toContain("SECRET");
  });
});

describe("text that's easy to get wrong (review of #63)", () => {
  it("matches a character split across two 64 KB pieces", async () => {
    // A line whose "é" straddles byte 65,536 of the file.
    const prefix = JSON.stringify(typed("x")).length + 1;
    const lead = {
      type: "user",
      origin: { kind: "human" },
      message: { content: "" },
    };
    const before = JSON.stringify(lead).length - 2;
    const pad = 65_536 - prefix - before - 1 - 1;
    const line = { ...lead, message: { content: `${"a".repeat(pad)}éxyzzy` } };
    const file = join(root, `${id(1)}.jsonl`);
    writeFileSync(
      file,
      `${JSON.stringify(typed("x"))}\n${JSON.stringify(line)}\n`,
    );
    const search = createSearch({
      files: () => Promise.resolve([{ sessionId: id(1), file }]),
    });
    const result = await finish(search, search.start("éxyzzy") ?? "");
    expect(result.status === "done" ? result.sessions[0]?.count : 0).toBe(1);
    expect(
      result.status === "done" ? result.sessions[0]?.snippets[0] : "",
    ).not.toContain("\uFFFD");
  });

  it("finds matches where lowercasing changes the text's length, and keeps them in the snippet", () => {
    const text = `${"\u0130".repeat(200)} the needle here`;
    const [match] = findMatches(text, "needle");
    expect(match).toBeDefined();
    expect(
      text.slice(match?.at ?? 0, (match?.at ?? 0) + (match?.length ?? 0)),
    ).toBe("needle");
    expect(snippetAround(text, match?.at ?? 0, match?.length ?? 0)).toContain(
      "needle",
    );
    expect(findMatches("\u0130stanbul", "i\u0307stan")[0]).toEqual({
      at: 0,
      length: 5,
    });
  });

  it("never cuts an emoji in half at a snippet's edge", () => {
    const text = `${"\u{1F600}".repeat(200)}needle${"\u{1F600}".repeat(200)}`;
    const [match] = findMatches(text, "needle");
    const snippet = snippetAround(text, match?.at ?? 0, match?.length ?? 0);
    expect(snippet).toContain("needle");
    expect(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
        snippet,
      ),
    ).toBe(false);
  });

  it("skips a line too long to hold, and still reads the next one", async () => {
    const file = join(root, `${id(2)}.jsonl`);
    const huge = JSON.stringify(
      typed(`needle${"x".repeat(MAX_LINE_CHARS + 10)}`),
    );
    writeFileSync(file, `${huge}\n${JSON.stringify(typed("needle again"))}\n`);
    const search = createSearch({
      files: () => Promise.resolve([{ sessionId: id(2), file }]),
    });
    const result = await finish(search, search.start("needle") ?? "");
    expect(result.status === "done" ? result.sessions[0]?.count : 0).toBe(1);
  }, 20_000);
});

describe("query and text fold the same way (re-review of #63)", () => {
  it("finds an uppercase Greek word ending in sigma by its own text", async () => {
    const search = createSearch({
      files: () => Promise.resolve([transcript(3, [typed("ΟΔΟΣ ΚΑΙ ΑΛΛΑ")])]),
    });
    const result = await finish(search, search.start("ΟΔΟΣ") ?? "");
    expect(result.status === "done" ? result.sessions[0]?.count : 0).toBe(1);
  });

  it("gives the same matches on the plain-ASCII path as on the mapped one", () => {
    expect(findMatches("Find the NEEDLE, needle", "needle")).toEqual([
      { at: 9, length: 6 },
      { at: 17, length: 6 },
    ]);
    expect(findMatches("é NEEDLE", "needle")).toEqual([{ at: 2, length: 6 }]);
  });
});

const listedAsBackground = () =>
  vi.fn((ids: string[]) =>
    Promise.resolve(
      new Map(
        ids.map((sessionId) => [
          sessionId,
          {
            inList: false,
            listedAs: "background" as const,
            openId: "abcd1234",
            cleared: true as const,
          },
        ]),
      ),
    ),
  );

describe("what each result's session is (0037)", () => {
  it("says so for every result, though only 100 get snippets and details", async () => {
    const files = Array.from({ length: SESSIONS_WITH_SNIPPETS + 5 }, (_, n) =>
      transcript(100 + n, [typed("needle")]),
    );
    const describe = vi.fn(() => Promise.resolve(new Map()));
    const search = createSearch({
      files: () => Promise.resolve(files),
      places: listedAsBackground(),
      describe,
    });
    const result = await finish(search, search.start("needle") ?? "");
    const sessions = result.status === "done" ? result.sessions : [];
    expect(sessions).toHaveLength(SESSIONS_WITH_SNIPPETS + 5);
    expect(sessions.filter((hit) => hit.snippets.length === 0)).toHaveLength(5);
    expect(sessions.every((hit) => hit.listedAs === "background")).toBe(true);
    expect(describe).toHaveBeenCalledWith(
      files.slice(0, SESSIONS_WITH_SNIPPETS).map((file) => file.sessionId),
    );
  });

  it("leaves it out when it can't be checked, and still gives the details", async () => {
    const search = createSearch({
      files: () => Promise.resolve([transcript(8, [typed("needle")])]),
      places: () => Promise.reject(new Error("no")),
      describe: (ids) =>
        Promise.resolve(
          new Map(
            ids.map((id) => [id, { folder: "C:\\x", lastActivityAt: 1 }]),
          ),
        ),
    });
    const result = await finish(search, search.start("needle") ?? "");
    const hit = result.status === "done" ? result.sessions[0] : undefined;
    expect(hit?.folder).toBe("C:\\x");
    expect(hit).not.toHaveProperty("inList");
  });

  it("gives up on a check that never answers, or that throws at once", async () => {
    for (const places of [
      () => new Promise<never>(() => undefined),
      () => {
        throw new Error("no");
      },
    ]) {
      // Written before the search starts, so a slow disk doesn't use up its time.
      const file = transcript(10, [typed("needle")]);
      const search = createSearch({
        files: () => Promise.resolve([file]),
        timeMs: 1_000,
        places,
      });
      const id = search.start("needle") ?? "";
      const result = await vi.waitFor(
        () => {
          const poll = search.poll(id);
          if (poll.status !== "done") throw new Error("still running");
          return poll;
        },
        { timeout: PLACES_MS + 2_000, interval: 50 },
      );
      expect(result.sessions).toHaveLength(1);
      expect(result.sessions[0]).not.toHaveProperty("inList");
    }
  });

  it("says so for a search stopped by its time limit", async () => {
    let clock = 0;
    const files = [11, 12].map((n) => transcript(n, [typed("needle")]));
    const search = createSearch({
      files: () => Promise.resolve(files),
      timeMs: 1000,
      // Time passes once the first file is being read.
      now: () => (clock += 400),
      places: listedAsBackground(),
      describe: () => new Promise(() => undefined),
    });
    const result = await finish(search, search.start("needle") ?? "");
    if (result.status !== "done") throw new Error("not done");
    expect(result.stopped).toBe(true);
    expect(result.sessions.length).toBeGreaterThan(0);
    expect(result.sessions.every((hit) => hit.listedAs === "background")).toBe(
      true,
    );
  });

  it("still says so when it takes longer than the search's whole limit", async () => {
    const slow = () =>
      new Promise<Map<string, { inList: boolean }>>((resolve) =>
        setTimeout(() => {
          resolve(new Map([[id(9), { inList: true }]]));
        }, 300),
      );
    const search = createSearch({
      files: () => Promise.resolve([transcript(9, [typed("needle")])]),
      timeMs: 200,
      places: slow,
      describe: () => new Promise(() => undefined),
    });
    const result = await finish(search, search.start("needle") ?? "");
    const hit = result.status === "done" ? result.sessions[0] : undefined;
    expect(hit?.inList).toBe(true);
    expect(hit).not.toHaveProperty("folder");
  });
});

describe("details beside the results (FR-36)", () => {
  it("adds History's details to sessions with snippets, and still answers if that fails", async () => {
    const describe = vi.fn((ids: string[]) =>
      Promise.resolve(
        new Map(
          ids.map((sessionId) => [
            sessionId,
            {
              folder: "C:\\work",
              lastActivityAt: 42,
            },
          ]),
        ),
      ),
    );
    const places = listedAsBackground();
    const search = createSearch({
      files: () => Promise.resolve([transcript(4, [typed("needle")])]),
      places,
      describe,
    });
    const result = await finish(search, search.start("needle") ?? "");
    expect(describe).toHaveBeenCalledWith([id(4)]);
    expect(result.status === "done" ? result.sessions[0] : null).toMatchObject({
      folder: "C:\\work",
      lastActivityAt: 42,
      inList: false,
      listedAs: "background",
      openId: "abcd1234",
      cleared: true,
    });

    const failing = createSearch({
      files: () => Promise.resolve([transcript(5, [typed("needle")])]),
      describe: () => Promise.reject(new Error("no")),
    });
    const plain = await finish(failing, failing.start("needle") ?? "");
    expect(plain.status === "done" ? plain.sessions[0]?.count : 0).toBe(1);
  });
});

describe("details within the time limit (NFR-15)", () => {
  it("answers without details when History takes longer than the search may", async () => {
    const search = createSearch({
      files: () => Promise.resolve([transcript(6, [typed("needle")])]),
      timeMs: 200,
      describe: () => new Promise(() => undefined),
    });
    const result = await finish(search, search.start("needle") ?? "");
    expect(result.status === "done" ? result.sessions[0]?.count : 0).toBe(1);
    expect(
      result.status === "done" ? result.sessions[0]?.folder : "x",
    ).toBeUndefined();
  });
});

describe("work per message stays bounded (security review L-1)", () => {
  it("counts every match but keeps positions only for those it needs", () => {
    const text = "é needle ".repeat(10_000);
    const { count, matches } = matchText(text, "needle", 3);
    expect(count).toBe(10_000);
    expect(matches).toHaveLength(3);
    expect(text.slice(matches[1]?.at ?? 0, (matches[1]?.at ?? 0) + 6)).toBe(
      "needle",
    );
  });

  it("maps positions only where lowercasing changes a character's length", () => {
    const text = "\u0130x needle";
    expect(matchText(text, "needle", 1).matches).toEqual([
      { at: 3, length: 6 },
    ]);
    expect(matchText("Ünïcode NEEDLE", "needle", 1).matches).toEqual([
      { at: 8, length: 6 },
    ]);
  });

  it("still gives each session at most three snippets and the full count", async () => {
    const search = createSearch({
      files: () =>
        Promise.resolve([transcript(7, [typed("needle ".repeat(50))])]),
    });
    const result = await finish(search, search.start("needle") ?? "");
    const hit = result.status === "done" ? result.sessions[0] : undefined;
    expect(hit?.count).toBe(50);
    expect(hit?.snippets).toHaveLength(3);
  });
});
