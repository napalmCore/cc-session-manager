import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHistory, HISTORY_PAGE_SIZE } from "./history.js";
import { createTranscriptReader } from "./transcripts.js";

const T0 = Date.now() - 30_000;
const MINUTE = 60_000;
const id = (n: number) =>
  `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
const FOLDER = "C:\\work\\alpha";

let root = "";
let time = 0;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ccsm-totals-"));
  time = Date.now();
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

let message = 0;
/** One response of 100 input tokens, padded to a size. */
const reply = (at: number, options: { model?: string; pad?: number } = {}) => {
  message += 1;
  return `${JSON.stringify({
    type: "assistant",
    cwd: FOLDER,
    timestamp: new Date(at).toISOString(),
    message: {
      id: `msg_${String(message)}`,
      model: options.model ?? "claude-opus-5-5",
      usage: { input_tokens: 100, output_tokens: 1 },
    },
    pad: "x".repeat(options.pad ?? 0),
  })}\n`;
};
const start = (at: number, cwd: string | undefined = FOLDER) =>
  `${JSON.stringify({ type: "user", cwd, timestamp: new Date(at).toISOString() })}\n`;

function write(n: number, text: string, project = "p"): string {
  mkdirSync(join(root, project), { recursive: true });
  const file = join(root, project, `${id(n)}.jsonl`);
  writeFileSync(file, text);
  return file;
}

function subagent(n: number, text: string, name = "a"): string {
  const folder = join(root, "p", id(n), "subagents");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `agent-${name}.jsonl`);
  writeFileSync(file, text);
  return file;
}

function make(
  options: NonNullable<Parameters<typeof createTranscriptReader>[1]> = {},
) {
  const reader = createTranscriptReader(root, {
    now: () => time,
    // A slow disk doesn't change what these tests read; the ones about time set their own.
    budgetMs: 60_000,
    ...options,
  });
  const history = createHistory({
    root,
    read: (sessions, extras) => reader.enrich(sessions, extras),
    now: () => time,
    platform: "win32",
  });
  /** One request, a minute or so after the last if asked, so the file list is read again. */
  const ask = async (
    later = 6_000,
    page = 0,
    folder: string | null = FOLDER,
  ) => {
    time += later;
    const answer = await history.page(page, [], [], folder);
    if (answer.totals === undefined) throw new Error("no totals");
    return { ...answer, totals: answer.totals };
  };
  return { reader, history, ask };
}

describe("a folder's totals (FR-53)", () => {
  it("adds up every session of the folder, on all its pages, and no other", async () => {
    const count = HISTORY_PAGE_SIZE + 3;
    for (let n = 0; n < count; n += 1)
      write(n, start(T0 + n) + reply(T0 + n + 1));
    write(900, start(T0, "C:\\other") + reply(T0));
    const { ask, history } = make();
    const first = await ask();
    expect(first.totals).toMatchObject({
      sessions: count,
      counted: count,
      state: "done",
      firstStartedAt: T0,
      lastActivityAt: T0 + count,
      usage: { input: count * 100, output: count, noUsage: 0, partial: 0 },
    });
    // It's the sum of what each session shows.
    const second = await ask(0, 1);
    const shown = [...first.sessions, ...second.sessions];
    expect(shown).toHaveLength(count);
    expect(
      shown.reduce((sum, { usage }) => sum + (usage?.cost ?? 0), 0),
    ).toBeCloseTo(second.totals.usage.cost, 8);
    expect(await history.page(0, [])).not.toHaveProperty("totals");
  });

  it("gives Folder unknown its totals, and none to a folder that isn't listed", async () => {
    write(
      1,
      `${JSON.stringify({ type: "user", timestamp: new Date(T0).toISOString() })}\n`,
    );
    const { ask, history } = make();
    expect((await ask(0, 0, null)).totals.sessions).toBe(1);
    expect(await history.page(0, [], [], "C:\\none")).not.toHaveProperty(
      "totals",
    );
  });

  it("names a model it can't price, and leaves that session out of the cost", async () => {
    write(1, start(T0) + reply(T0));
    write(2, start(T0) + reply(T0, { model: "claude-unknown-9" }));
    const { totals } = await make().ask();
    expect(totals.usage).toMatchObject({ input: 200, leftOutOfCost: 1 });
  });

  it("counts the page first, then the rest, over several requests within one budget", async () => {
    const size = Buffer.byteLength(start(T0) + reply(T0, { pad: 1000 }));
    const count = HISTORY_PAGE_SIZE + 6;
    for (let n = 0; n < count; n += 1)
      write(n, start(T0 + n) + reply(T0 + n, { pad: 1000 }));
    // Room for the page and about two more in each request.
    const { ask } = make({ budgetBytes: size * (HISTORY_PAGE_SIZE + 2) });
    const first = await ask();
    expect(first.sessions.every(({ usage }) => usage?.counting === false)).toBe(
      true,
    );
    expect(first.totals.state).toBe("counting");
    expect(first.totals.counted).toBeGreaterThanOrEqual(HISTORY_PAGE_SIZE);
    expect(first.totals.counted).toBeLessThan(count);
    // Sessions not read yet aren't said to have no usage.
    expect(first.totals.usage.noUsage).toBe(0);
    const second = await ask();
    expect(second.totals).toMatchObject({ state: "done", counted: count });
  });

  it("moves on by one transcript a request when the page uses all the time", async () => {
    const count = HISTORY_PAGE_SIZE + 3;
    for (let n = 0; n < count; n += 1) write(n, start(T0 + n) + reply(T0 + n));
    // With no time at all, only the one piece that's always read is.
    const { ask } = make({ budgetMs: 0 });
    const counted: number[] = [];
    for (let i = 0; i < 4; i += 1) counted.push((await ask()).totals.counted);
    expect(counted).toEqual([1, 2, 3, 3]);
  });

  it("doesn't open a counted session off the page again, and reads only what's new in a changed one", async () => {
    const count = HISTORY_PAGE_SIZE + 2;
    for (let n = 0; n < count; n += 1) write(n, start(T0 + n) + reply(T0 + n));
    const { reader, ask } = make();
    await ask();
    const read = vi.spyOn(reader.internals, "readBytes");
    const reads = (n: number) =>
      read.mock.calls.filter(([file]) => file.includes(id(n)));
    await ask();
    expect(reads(0)).toEqual([]);
    const before = start(T0) + reply(T0);
    appendFileSync(join(root, "p", `${id(0)}.jsonl`), reply(T0));
    const { totals } = await ask();
    expect(totals.usage.input).toBe((count + 1) * 100);
    // The start is compared, to notice a replaced file, and then only the new part is read.
    expect(reads(0).filter(([, from]) => from > 0)).toHaveLength(1);
    expect(reads(0).at(-1)?.[1]).toBeGreaterThan(before.length / 2);
  });

  it("drops a session whose transcript has gone", async () => {
    write(1, start(T0) + reply(T0));
    const gone = write(2, start(T0) + reply(T0));
    const { ask } = make();
    expect((await ask()).totals.usage.input).toBe(200);
    rmSync(gone);
    expect((await ask()).totals).toMatchObject({
      sessions: 1,
      usage: { input: 100 },
    });
  });

  it("keeps the total and the row when the reader has forgotten a session, after 10 minutes", async () => {
    const big = start(T0) + reply(T0, { pad: 3000 }) + reply(T0, { pad: 3000 });
    write(1, big);
    const { reader, ask } = make({ budgetBytes: 4000 });
    await ask();
    expect((await ask()).totals.state).toBe("done");
    time += 11 * MINUTE;
    await reader.enrich([]);
    const again = await ask();
    expect(again.totals).toMatchObject({
      state: "done",
      usage: { input: 200 },
    });
    expect(again.sessions[0]?.usage).toMatchObject({ counting: false });
  });

  it("says a changed session is being counted while it shows the old figures, under All folders too", async () => {
    write(1, start(T0) + reply(T0, { pad: 3000 }) + reply(T0, { pad: 3000 }));
    const { reader, history, ask } = make({ budgetBytes: 4000 });
    await ask();
    await ask();
    time += 11 * MINUTE;
    await reader.enrich([]);
    appendFileSync(join(root, "p", `${id(1)}.jsonl`), reply(T0));
    const row = async () => (await history.page(0, [])).sessions[0]?.usage;
    const first = await row();
    expect(first?.counting).toBe(true);
    expect(first?.groups[0]?.input).toBe(200);
    time += 6_000;
    const second = await row();
    expect(second?.counting).toBe(false);
    expect(second?.groups[0]?.input).toBe(300);
  });

  it("reads a session in two project folders from the newer file, for its row and the total", async () => {
    write(1, start(T0) + reply(T0), "a");
    const { ask } = make();
    expect((await ask()).totals.usage.input).toBe(100);
    const newer = write(1, start(T0) + reply(T0) + reply(T0) + reply(T0), "z");
    // Both can be written within the clock's smallest step.
    utimesSync(newer, new Date(), new Date(Date.now() + 10_000));
    const { totals, sessions } = await ask();
    expect(totals).toMatchObject({ sessions: 1, usage: { input: 300 } });
    expect(sessions[0]?.usage?.groups[0]?.input).toBe(300);
  });

  it("keeps the last totals when usage can't be read, and says so", async () => {
    write(1, start(T0) + reply(T0));
    const { reader, ask } = make();
    await ask();
    vi.spyOn(reader, "enrich").mockRejectedValueOnce(new Error("x"));
    const failed = await ask();
    expect(failed.totals).toMatchObject({
      state: "failed",
      usage: { input: 100 },
    });
    expect(failed.sessions[0]?.usage?.groups[0]?.input).toBe(100);
    expect((await ask()).totals.state).toBe("done");
  });
});

describe("a session that can't be read to its end (FR-53)", () => {
  /** Makes reading one file fail, as when another program has it locked. */
  const lock = (reader: ReturnType<typeof make>["reader"], part: string) => {
    const real = reader.internals.readBytes;
    let locked = true;
    reader.internals.readBytes = (file, from, length) =>
      locked && file.includes(part)
        ? Promise.reject(new Error("EBUSY"))
        : real(file, from, length);
    return () => {
      locked = false;
    };
  };

  it("is given up on only after 3 tries and 30 seconds, and completed on a later try", async () => {
    write(1, start(T0) + reply(T0));
    subagent(1, reply(T0));
    const { reader, ask } = make();
    const unlock = lock(reader, "agent-a");
    // Many quick requests aren't enough on their own.
    for (let i = 0; i < 5; i += 1)
      expect((await ask(1_000)).totals.state).toBe("counting");
    const gaveUp = await ask(30_000);
    expect(gaveUp.totals).toMatchObject({
      state: "done",
      counted: 0,
      usage: { input: 100, partial: 1 },
    });
    expect(gaveUp.sessions[0]?.usage).toMatchObject({
      counting: false,
      partial: true,
    });
    unlock();
    expect((await ask(2 * MINUTE)).totals).toMatchObject({
      state: "done",
      counted: 1,
      usage: { input: 200, partial: 0 },
    });
  });

  it("isn't given up on while its other files are still being read", async () => {
    // The locked file is tried first in each request, and the other takes many.
    write(1, start(T0) + reply(T0));
    subagent(1, reply(T0));
    subagent(
      1,
      Array.from({ length: 11 }, () => reply(T0, { pad: 1000 })).join(""),
      "b",
    );
    const { reader, ask } = make({ budgetBytes: 2_000 });
    const unlock = lock(reader, "agent-a");
    const seen: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const { totals } = await ask(20_000);
      expect(totals.state).toBe("counting");
      seen.push(totals.usage.input);
    }
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(seen.at(-1)).toBeGreaterThan(seen[0] ?? 0);
    // With the rest read, the locked file alone is what's given up on.
    for (let i = 0; i < 6; i += 1) await ask(20_000);
    expect((await ask(1_000)).totals).toMatchObject({
      state: "done",
      counted: 0,
      usage: { input: 1200, partial: 1 },
    });
    unlock();
    await ask(2 * MINUTE);
    expect((await ask()).totals).toMatchObject({
      state: "done",
      counted: 1,
      usage: { input: 1300, partial: 0 },
    });
  });

  it("is read before the page's whole sessions, which may have to be read again", async () => {
    write(1, start(T0) + reply(T0, { pad: 1000 }));
    write(2, start(T0 + 1) + reply(T0 + 1, { pad: 1000 }));
    const { reader, ask } = make({ budgetBytes: 1_500 });
    for (let i = 0; i < 3; i += 1) await ask();
    expect((await ask()).totals.state).toBe("done");
    // Both are forgotten, and only the older one changes.
    time += 11 * MINUTE;
    await reader.enrich([]);
    appendFileSync(join(root, "p", `${id(1)}.jsonl`), reply(T0));
    const read = vi.spyOn(reader.internals, "readBytes");
    const { sessions } = await ask();
    expect(read.mock.calls[0]?.[0]).toContain(id(1));
    // Each session still gets its own details.
    expect(sessions.map((entry) => entry.sessionId)).toEqual([id(2), id(1)]);
  });

  it("has no usage if its transcript can't be opened", async () => {
    write(1, start(T0) + reply(T0));
    write(2, start(T0) + reply(T0));
    const { reader, ask } = make();
    lock(reader, id(2));
    expect((await ask()).totals).toMatchObject({
      state: "counting",
      usage: { noUsage: 0 },
    });
    await ask(20_000);
    expect((await ask(20_000)).totals).toMatchObject({
      state: "done",
      counted: 1,
      usage: { input: 100, noUsage: 1 },
    });
  });

  it("keeps its last whole count, as partly counted, if it changes and then can't be read", async () => {
    write(1, start(T0) + reply(T0));
    const { reader, ask } = make();
    await ask();
    const unlock = lock(reader, id(1));
    // Unchanged, so a lock doesn't matter however long it lasts.
    for (let i = 0; i < 4; i += 1)
      expect((await ask(20_000)).totals).toMatchObject({
        state: "done",
        counted: 1,
      });
    unlock();
    appendFileSync(join(root, "p", `${id(1)}.jsonl`), reply(T0));
    lock(reader, id(1));
    // The earlier lock doesn't count towards giving up now.
    expect((await ask()).totals).toMatchObject({
      state: "counting",
      usage: { input: 100 },
    });
    await ask(20_000);
    expect((await ask(20_000)).totals).toMatchObject({
      state: "done",
      counted: 0,
      usage: { input: 100, partial: 1, noUsage: 0 },
    });
  });

  it("goes back to counting when a later try gets further, until a large one is whole", async () => {
    // Off the first page, so it's read only while it's wanted.
    write(0, start(T0) + reply(T0));
    subagent(
      0,
      Array.from({ length: 6 }, () => reply(T0, { pad: 1000 })).join(""),
    );
    const others = Array.from(
      { length: HISTORY_PAGE_SIZE },
      (_, i) => start(T0 + i + 1) + reply(T0 + i + 1),
    );
    others.forEach((text, i) => write(i + 1, text));
    // Counting the others takes a few requests, and the large one more than one.
    const { reader, ask } = make({ budgetBytes: 2_500 });
    const unlock = lock(reader, "agent-a");
    let answer = await ask();
    for (let i = 0; i < 40 && answer.totals.state !== "done"; i += 1)
      answer = await ask(20_000);
    expect(answer.totals).toMatchObject({
      state: "done",
      usage: { partial: 1 },
    });
    unlock();
    expect((await ask(2 * MINUTE)).totals.state).toBe("counting");
    for (let i = 0; i < 3; i += 1) await ask();
    expect((await ask()).totals).toMatchObject({
      state: "done",
      usage: { partial: 0, input: (HISTORY_PAGE_SIZE + 7) * 100 },
    });
    // Many requests over 51 real files, which is slow when the computer is busy.
  }, 20_000);

  it("doesn't hold up the others when the page uses all the time", async () => {
    const count = HISTORY_PAGE_SIZE + 3;
    for (let n = 0; n < count; n += 1) write(n, start(T0 + n) + reply(T0 + n));
    const { reader, ask } = make({ budgetMs: 0 });
    // The newest of the three off the page is the first in line.
    lock(reader, id(2));
    const counted: number[] = [];
    for (let i = 0; i < 4; i += 1) counted.push((await ask()).totals.counted);
    expect(counted[3]).toBe(2);
  });

  it("reads a transcript that was moved to another project folder from its new place", async () => {
    const old = write(1, start(T0) + reply(T0));
    const { ask } = make();
    await ask();
    mkdirSync(join(root, "q"));
    renameSync(old, join(root, "q", `${id(1)}.jsonl`));
    expect((await ask()).totals).toMatchObject({
      state: "done",
      usage: { input: 100 },
    });
  });
});
