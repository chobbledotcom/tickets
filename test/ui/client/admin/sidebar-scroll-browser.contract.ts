import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import type { Page } from "playwright";
import { describeWithBrowser } from "#test-utils/browser-contract.ts";

const desktop = { height: 180, width: 1024 };
const sidebar = (page: Page) => page.locator(".admin-nav-group");
const sidebarLink = (page: Page, name: string) =>
  page.locator("#main-nav").getByRole("link", { exact: true, name });
const sidebarTop = (page: Page) =>
  sidebar(page).evaluate((node) => node.scrollTop);

const showLink = async (page: Page, name: string): Promise<number> => {
  await sidebarLink(page, name).scrollIntoViewIfNeeded();
  return await sidebarTop(page);
};

describeWithBrowser("admin sidebar scroll", { db: true }, (contract) => {
  it("keeps the desktop sidebar position and clamps it to a shorter menu", async () => {
    await contract.withPage(async (page) => {
      await page.setViewportSize(desktop);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.goto("/admin/settings");
      expect(await sidebarTop(page)).toBe(0);

      const beforeHolidays = await showLink(page, "Holidays");
      expect(beforeHolidays).toBeGreaterThan(0);
      await sidebarLink(page, "Holidays").click();
      await page.waitForURL("**/admin/holidays", { waitUntil: "load" });
      expect(await sidebarTop(page)).toBe(beforeHolidays);
      expect(await page.evaluate(() => scrollY)).toBe(0);

      const beforeGuide = await showLink(page, "Guide");
      await sidebarLink(page, "Guide").click();
      await page.waitForURL("**/admin/guide", { waitUntil: "load" });
      const maxScroll = await sidebar(page).evaluate(
        (node) => node.scrollHeight - node.clientHeight,
      );
      expect(maxScroll).toBeGreaterThan(0);
      expect(beforeGuide).toBeGreaterThan(maxScroll);
      expect(await sidebarTop(page)).toBe(maxScroll);
    });
  });

  it("keeps Settings links in the mobile bars", async () => {
    await contract.withPage(async (page) => {
      await page.setViewportSize({ height: 640, width: 375 });
      await page.goto("/admin/settings");
      const holidays = page.getByRole("link", {
        exact: true,
        name: "Holidays",
      });
      await holidays.click();
      await page.waitForURL("**/admin/holidays", { waitUntil: "load" });
      expect(await holidays.getAttribute("class")).toBe("active");
      expect(await sidebarTop(page)).toBe(0);
      expect(await page.evaluate(() => scrollY)).toBe(0);
    });
  });

  it("opens the next admin page when the browser blocks storage", async () => {
    await contract.withPage(async (page) => {
      await page.setViewportSize(desktop);
      await page.addInitScript(() => {
        Object.defineProperty(window, "sessionStorage", {
          get() {
            throw new DOMException(
              "Browser storage is blocked",
              "SecurityError",
            );
          },
        });
      });
      const errors: string[] = [];
      page.on("pageerror", (error) => {
        // single-assignment-ignore: Record uncaught browser errors.
        errors.push(error.message);
      });

      await page.goto("/admin/settings");
      await sidebarLink(page, "Holidays").click();
      await page.waitForURL("**/admin/holidays", { waitUntil: "load" });
      expect(await sidebarTop(page)).toBe(0);
      expect(errors).toEqual([]);
    });
  });
});
