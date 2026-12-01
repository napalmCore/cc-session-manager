import { describe, expect, it } from "vitest";
import { sessionName } from "./session-name.js";

describe("sessionName (FR-3, 0033)", () => {
  it("uses the title, then the listed name", () => {
    expect(sessionName({ title: "Fix CI", name: "pnpm build" })).toBe("Fix CI");
    expect(sessionName({ name: "pnpm build" })).toBe("pnpm build");
  });

  it("skips empty values, and is undefined with neither", () => {
    expect(sessionName({ title: "", name: "demo" })).toBe("demo");
    expect(sessionName({ name: "" })).toBeUndefined();
    expect(sessionName({})).toBeUndefined();
  });
});
