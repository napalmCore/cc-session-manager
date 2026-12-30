/// <reference lib="dom" />
import { expect, test, type Page } from "@playwright/test";
import { resolve } from "node:path";
import { startServer, type RunningServer } from "../../src/server/server.js";

let server: RunningServer;

test.beforeEach(async ({ page }) => {
  server = await startServer({ preferredPort: 0, webDir: resolve("dist/web") });
  // A slow computer: what the page puts off until "right after" comes 400 ms later.
  await page.addInitScript(() => {
    const real = window.setTimeout.bind(window);
    window.setTimeout = ((work: () => void, ms = 0) =>
      real(work, ms === 0 ? 400 : ms)) as typeof window.setTimeout;
  });
  server.publish({ sessions: [], error: null, warnings: [] });
  await page.goto(server.loginUrl);
  await expect(page.getByText("No sessions to show.")).toBeVisible();
});

test.afterEach(async () => {
  await server.close();
});

const link = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Views" }).getByRole("link", { name });

test.describe("focus after changing view (0025)", () => {
  test("goes to the new view's heading", async ({ page }) => {
    await link(page, "Search").click();
    await expect(
      page.getByRole("heading", { name: "Search", exact: true }),
    ).toBeFocused();
  });

  test("goes to the last view's heading after two quick changes", async ({
    page,
  }) => {
    // From a link, since starting on the main heading would hide a wrong result.
    await link(page, "Sessions").focus();
    await page.evaluate(async () => {
      window.location.hash = "#search";
      await new Promise((done) => requestAnimationFrame(done));
      window.location.hash = "#history";
    });
    const heading = page.locator("#history-title");
    await expect(heading).toBeFocused();
    await page.waitForTimeout(600);
    await expect(heading).toBeFocused();
  });

  test("stays where the user has already moved it", async ({ page }) => {
    await link(page, "Search").click();
    const box = page.getByRole("searchbox");
    await box.fill("needle");
    await expect(box).toBeFocused();
    await page.waitForTimeout(600);
    await expect(box).toBeFocused();
  });
});
