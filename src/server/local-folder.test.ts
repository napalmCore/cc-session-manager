import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { localFolderChecker } from "./local-folder.js";

describe("one request's folder checks (0038, FR-51)", () => {
  it("can't tell when the drive can't be read, and says no for a network drive", async () => {
    const unread = localFolderChecker(() => Promise.resolve(null), "win32");
    expect(await unread("C:\\work")).toBeUndefined();
    const network = localFolderChecker(
      () => Promise.resolve("Network"),
      "win32",
    );
    expect(await network("Z:\\work")).toBe(false);
  });

  it("can't tell when the mount table can't be read, and reads it once", async () => {
    const readTable = vi.fn(() => Promise.resolve(null));
    const check = localFolderChecker(
      () => Promise.resolve(null),
      "linux",
      readTable,
    );
    expect(await Promise.all([check("/a"), check("/b")])).toEqual([
      undefined,
      undefined,
    ]);
    expect(await check("/c")).toBeUndefined();
    expect(readTable).toHaveBeenCalledTimes(1);
  });

  it("says yes for a real local folder", async () => {
    const check = localFolderChecker(() => Promise.resolve("Fixed"));
    expect(await check(tmpdir())).toBe(true);
  });
});
