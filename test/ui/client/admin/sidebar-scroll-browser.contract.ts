import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import type { Page } from "playwright";
import { describeWithBrowser } from "#test-utils/browser-contract.ts";

const desktop = { height: 180, width: 1024 };
const DEEP_LINK = "Account and Site Care";
const THEME_URL = /\/admin\/settings\?theme=care$/;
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

      const beforeCare = await showLink(page, DEEP_LINK);
      expect(beforeCare).toBeGreaterThan(0);
      await sidebarLink(page, DEEP_LINK).click();
      await page.waitForURL(THEME_URL, { waitUntil: "load" });
      expect(await sidebarTop(page)).toBe(beforeCare);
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
      const care = page
        .locator('nav.admin-nav--mobile[aria-label="Settings"]')
        .getByRole("link", { exact: true, name: DEEP_LINK });
      await care.click();
      await page.waitForURL(THEME_URL, { waitUntil: "load" });
      expect(await care.getAttribute("class")).toBe("active");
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
      await sidebarLink(page, DEEP_LINK).click();
      await page.waitForURL(THEME_URL, { waitUntil: "load" });
      expect(await sidebarTop(page)).toBe(0);
      expect(errors).toEqual([]);
    });
  });
});
