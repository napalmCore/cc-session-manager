import { describe, expect, it, vi } from "vitest";
import { createFolderChecks, FOLDER_CHECKS_AT_ONCE } from "./folder-checks.js";

const key = (folder: string) => folder.toLowerCase();
const never = () => new Promise<boolean>(() => undefined);

describe("checking folders (NFR-15, NFR-21)", () => {
  it("checks each folder once, whatever its spelling, first ones first", async () => {
    const check = vi.fn((folder: string) => Promise.resolve(folder !== "b"));
    const found = await createFolderChecks({ key })(
      ["A", "a", "b", "c"],
      check,
    );
    expect(check.mock.calls.map(([folder]) => folder)).toEqual(["A", "b", "c"]);
    expect([...found]).toEqual([
      ["a", true],
      ["b", false],
      ["c", true],
    ]);
  });

  it("runs only a few at once", async () => {
    let now = 0;
    let most = 0;
    const check = async () => {
      now += 1;
      most = Math.max(most, now);
      await new Promise((resolve) => setTimeout(resolve, 1));
      now -= 1;
      return true;
    };
    const folders = Array.from({ length: 10 }, (_, i) => String(i));
    const found = await createFolderChecks({ key })(folders, check);
    expect(found.size).toBe(10);
    expect(most).toBe(FOLDER_CHECKS_AT_ONCE);
  });

  it("leaves out a check that fails or can't tell", async () => {
    const found = await createFolderChecks({ key })(
      ["a", "b", "c"],
      (folder) =>
        folder === "a"
          ? Promise.reject(new Error("no"))
          : Promise.resolve(folder === "b" ? undefined : true),
    );
    expect([...found]).toEqual([["c", true]]);
  });

  it("answers in time with what it has, and starts nothing more", async () => {
    const check = vi.fn((folder: string) =>
      folder === "fast" ? Promise.resolve(true) : never(),
    );
    const run = createFolderChecks({ key, limitMs: 30 });
    const found = await run(["fast", "stuck1", "stuck2", "later"], check);
    expect([...found]).toEqual([["fast", true]]);
    expect(check).toHaveBeenCalledTimes(3);
  });

  it("counts stuck checks from past requests, so they never take more threads", async () => {
    const check = vi.fn(never);
    const run = createFolderChecks({ key, limitMs: 20 });
    expect((await run(["a", "b", "c"], check)).size).toBe(0);
    expect((await run(["d", "e"], check)).size).toBe(0);
    expect((await run(["a"], check)).size).toBe(0);
    expect(check).toHaveBeenCalledTimes(FOLDER_CHECKS_AT_ONCE);
  });

  it("starts nothing for a request that gave up, once a place is free", async () => {
    const finish: (() => void)[] = [];
    const check = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish.push(() => {
            resolve(true);
          });
        }),
    );
    const run = createFolderChecks({ key, limitMs: 20 });
    await run(["a", "b", "c"], check);
    finish.forEach((done) => {
      done();
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("shares a check still running with a later request", async () => {
    let finish: (usable: boolean) => void = () => undefined;
    const check = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    const run = createFolderChecks({ key, limitMs: 50 });
    const first = run(["a"], check);
    const second = run(["A"], check);
    await new Promise((resolve) => setTimeout(resolve, 1));
    finish(false);
    expect([...(await first)]).toEqual([["a", false]]);
    expect([...(await second)]).toEqual([["a", false]]);
    expect(check).toHaveBeenCalledTimes(1);
  });
});
