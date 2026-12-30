import { expect, it } from "vitest";
import { folderTitle } from "./folder-title.js";

it.each([
  ["C:\\work\\alpha", "alpha"],
  ["C:\\work\\alpha\\", "alpha"],
  ["/home/me/alpha", "alpha"],
  ["C:\\", "C:\\"],
  ["/", "/"],
])("names %s as %s", (path, title) => {
  expect(folderTitle(path)).toBe(title);
});
