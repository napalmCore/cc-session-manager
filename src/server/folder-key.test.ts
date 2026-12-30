import { describe, expect, it } from "vitest";
import { folderKey } from "./folder-key.js";

describe("comparing folders (C-24)", () => {
  it("ignores case on Windows and macOS, but not on Linux", () => {
    expect(folderKey("C:\\Work", "win32")).toBe(folderKey("c:\\work", "win32"));
    expect(folderKey("/Work", "darwin")).toBe(folderKey("/work", "darwin"));
    expect(folderKey("/Work", "linux")).not.toBe(folderKey("/work", "linux"));
  });

  it("ignores Unicode form on macOS only", () => {
    const [composed, split] = ["/caf\u00e9", "/cafe\u0301"];
    expect(folderKey(composed, "darwin")).toBe(folderKey(split, "darwin"));
    expect(folderKey(composed, "linux")).not.toBe(folderKey(split, "linux"));
  });
});
