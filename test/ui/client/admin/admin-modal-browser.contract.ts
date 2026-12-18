/**
 * The admin modal shell at its real surface: markdown previews opened from a
 * served admin page in Chromium. The direct tests in `modal.test.ts` cover the
 * rules without a layout; this file proves what only a browser shows — the
 * window stays non-modal, its stack, its drag and clamp, its minimise and
 * restore, its full-screen phone shape, and its leave warning.
 *
 * Runs under `deno task test:screenshot-contract`. The harness builds the
 * static assets before the served page loads them.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { ensureMessageGroups, t } from "#i18n";
import { MESSAGE_GROUPS } from "#locales/message-groups.generated.ts";
import type { Locator, Page } from "#scripts/playwright.ts";
import {
  type BrowserContract,
  describeWithBrowser,
  settled,
  withSignedInPage,
} from "#test-utils/browser-contract.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { useFeatures } from "#test-utils/settings.ts";

// The served page renders catalog copy, so the contract needs the full
// message catalog whether or not the shared preload ran first.
await ensureMessageGroups(MESSAGE_GROUPS);

const MODAL = "dialog.admin-modal";
const PREVIEW_BUTTON = t("modal.preview.open");
const PREVIEW_TITLE = t("modal.preview.heading");
const DESKTOP = { height: 900, width: 1200 };
const PHONE = { height: 667, width: 375 };
const SITE_PAGE = "/admin/site/pages/new";
const CONTENT_KEY = "markdown-preview:0";
const DESCRIPTION_KEY = "markdown-preview:0";
const TERMS_KEY = "markdown-preview:1";

/** An element's page box. */
type Box = { height: number; width: number; x: number; y: number };

/** A page as the admin entry point loads it, at a known viewport. */
const openAdminPage = async (
  page: Page,
  path: string,
  viewport = DESKTOP,
): Promise<void> => {
  await page.setViewportSize(viewport);
  await page.goto(path);
  await page.getByRole("button", { name: PREVIEW_BUTTON }).first().waitFor();
};

/** Opens the preview for one field and waits for its window to settle. */
const openPreview = async (
  page: Page,
  index: number,
  key: string,
): Promise<Locator> => {
  await page.getByRole("button", { name: PREVIEW_BUTTON }).nth(index).click();
  const dialog = page.locator(`dialog[data-modal-key="${key}"]`);
  await dialog.waitFor();
  await settled(dialog);
  return dialog;
};

/** The element's page box, failing loudly when it has none. */
const boxOf = async (locator: Locator): Promise<Box> => {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("the element has no page box");
  return box;
};

/** The page's viewport, which the browser always reports. */
const viewportOf = (page: Page): { height: number; width: number } => {
  const size = page.viewportSize();
  if (size === null) throw new Error("the page has no viewport");
  return size;
};

/** The z-index the browser paints a window with. */
const zIndexOf = async (page: Page, key: string): Promise<number> =>
  Number(
    await page
      .locator(`dialog[data-modal-key="${key}"]`)
      .evaluate((dialog) => getComputedStyle(dialog).zIndex),
  );

/** Every open window, lowest first, with the key it was opened under. */
const stackOf = async (
  page: Page,
): Promise<{ key: string | null; z: number }[]> =>
  await page.evaluate(() =>
    [...document.querySelectorAll("dialog.admin-modal")]
      .map((dialog) => ({
        key: dialog.getAttribute("data-modal-key"),
        z: Number(getComputedStyle(dialog).zIndex),
      }))
      .toSorted((left, right) => left.z - right.z),
  );

/** Whether the box stays inside the viewport. */
const expectInside = (
  box: Box,
  viewport: { height: number; width: number },
): void => {
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 0.5);
};

/** Waits for the open shells to re-clamp inside a viewport. The clamp runs
 * on the window's resize event, which can land after the viewport change
 * resolves. */
const waitForShellInside = async (
  page: Page,
  viewport: { height: number; width: number },
): Promise<void> => {
  await page.waitForFunction(
    (size) =>
      [...document.querySelectorAll("dialog.admin-modal")].every((dialog) => {
        const box = dialog.getBoundingClientRect();
        return (
          box.x >= 0 &&
          box.x + box.width <= size.width + 0.5 &&
          box.y >= 0 &&
          box.y + box.height <= size.height + 0.5
        );
      }),
    viewport,
  );
};

/** Press on `locator`'s centre and move the pointer by a step. The button
 *  stays down, so the caller can look at the drag in progress. */
const pressAndMove = async (
  page: Page,
  locator: Locator,
  by: { x: number; y: number },
): Promise<void> => {
  const box = await boxOf(locator);
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + by.x, startY + by.y, { steps: 5 });
};

/** What is dim now: the page's mark, and the key of each dim window. */
const dimOf = async (
  page: Page,
): Promise<{ page: string | null; windows: (string | null)[] }> =>
  await page.evaluate(() => ({
    page: document.documentElement.getAttribute("data-admin-modal-page-dim"),
    windows: [...document.querySelectorAll("dialog.admin-modal.is-dim")].map(
      (dialog) => dialog.getAttribute("data-modal-key"),
    ),
  }));

/** Waits for the page's dim to settle at the opacity. The dim fades. */
const waitForPageDimOpacity = async (
  page: Page,
  opacity: "0" | "1",
): Promise<void> => {
  await page.waitForFunction(
    (expected) =>
      getComputedStyle(document.documentElement, "::before").opacity ===
      expected,
    opacity,
  );
};

/** Whether the page stops itself from unloading. */
const leaveIsWarned = async (page: Page): Promise<boolean> =>
  await page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    globalThis.dispatchEvent(event);
    return event.defaultPrevented;
  });

/** Run `check` on the site page with its preview open. */
const withPreview = async (
  contract: BrowserContract,
  check: (page: Page, dialog: Locator) => Promise<void>,
): Promise<void> =>
  await withSignedInPage(contract.browser, contract.baseUrl, async (page) => {
    await openAdminPage(page, SITE_PAGE);
    await check(page, await openPreview(page, 0, CONTENT_KEY));
  });

describeWithBrowser(
  "the admin modal shell at the served admin pages",
  { db: true },
  (contract) => {
    useFeatures("site");
    /** The group edit form, which carries two markdown fields. */
    const groupEditPath = async (): Promise<string> => {
      const group = await createTestGroup({
        description: "The group's own words.",
        termsAndConditions: "The group's terms.",
      });
      return `/admin/groups/${group.id}/edit`;
    };

    /** Run `check` on the group edit page with both previews open. */
    const withTwoPreviews = async (
      check: (page: Page, first: Locator, second: Locator) => Promise<void>,
    ): Promise<void> => {
      const path = await groupEditPath();
      await withSignedInPage(
        contract.browser,
        contract.baseUrl,
        async (page) => {
          await openAdminPage(page, path);
          const first = await openPreview(page, 0, DESCRIPTION_KEY);
          const second = await openPreview(page, 1, TERMS_KEY);
          await check(page, first, second);
        },
      );
    };

    it("dims everything except the one thing that has the focus", async () => {
      await withTwoPreviews(async (page, first) => {
        // The newest window has the focus: the page and the older window
        // are dim.
        expect(await dimOf(page)).toEqual({
          page: "true",
          windows: [DESCRIPTION_KEY],
        });

        // The page takes the focus. Both windows stay open and turn dim,
        // and the page dim goes.
        await page.locator('input[name="name"]').focus();
        expect(await dimOf(page)).toEqual({
          page: "false",
          windows: [DESCRIPTION_KEY, TERMS_KEY],
        });
        expect(await page.locator(MODAL).count()).toBe(2);
        await waitForPageDimOpacity(page, "0");

        // A window takes the focus back: it is bright, and the page is dim
        // again.
        await first.locator(".admin-modal-close").focus();
        expect(await dimOf(page)).toEqual({
          page: "true",
          windows: [TERMS_KEY],
        });
        await waitForPageDimOpacity(page, "1");
        await settled(first);
        expect(
          await first.evaluate((dialog) => getComputedStyle(dialog).filter),
        ).toBe("none");
      });
    });

    it("refocuses a window when a press lands on its iframe", async () => {
      await withPreview(contract, async (page, dialog) => {
        await dialog.locator(".admin-modal-body").evaluate((body) => {
          const frame = document.createElement("iframe");
          frame.id = "focus-frame";
          frame.src = "/ticket/focus-test";
          body.append(frame);
        });
        await page.locator('input[name="name"]').focus();
        expect(await dimOf(page)).toEqual({
          page: "false",
          windows: [CONTENT_KEY],
        });
        const frame = page.locator("#focus-frame");
        expect(
          await frame.evaluate(
            (element) => getComputedStyle(element).pointerEvents,
          ),
        ).toBe("none");
        await frame.scrollIntoViewIfNeeded();
        const box = await boxOf(frame);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        expect(await dimOf(page)).toEqual({ page: "true", windows: [] });
      });
    });

    it("keeps the page usable and stacks the windows in use order", async () => {
      await withTwoPreviews(async (page, first, second) => {
        // Two windows are open, and neither is modal: the page behind stays
        // out of the top layer, so its controls still take input.
        expect(await page.locator(MODAL).count()).toBe(2);
        const modalStates = await page.evaluate(() =>
          [...document.querySelectorAll("dialog.admin-modal")].map((dialog) =>
            dialog.matches(":modal"),
          ),
        );
        expect(modalStates).toEqual([false, false]);

        await page.locator('input[name="name"]').focus();
        expect(
          await page.evaluate(() =>
            document.activeElement?.getAttribute("name"),
          ),
        ).toBe("name");

        // The window opened last sits on top, and the words its bar shows
        // come from the catalog.
        expect(await stackOf(page)).toEqual([
          { key: DESCRIPTION_KEY, z: 1000 },
          { key: TERMS_KEY, z: 1001 },
        ]);
        expect(await first.locator(".admin-modal-title").textContent()).toBe(
          PREVIEW_TITLE,
        );
        expect(await second.locator(".admin-modal-title").textContent()).toBe(
          PREVIEW_TITLE,
        );

        // A press on the window behind brings it forward.
        await first.locator(".admin-modal-close").focus();
        expect(await zIndexOf(page, DESCRIPTION_KEY)).toBe(1001);
        expect(await zIndexOf(page, TERMS_KEY)).toBe(1000);
      });
    });

    it("drags the window by its title bar and keeps it on the screen", async () => {
      await withPreview(contract, async (page, dialog) => {
        const bar = dialog.locator(".admin-modal-bar");
        const cursor = async (): Promise<string> =>
          await bar.evaluate((element) => getComputedStyle(element).cursor);
        const before = await boxOf(dialog);

        expect(await cursor()).toBe("grab");
        await pressAndMove(page, bar, { x: 40, y: 30 });
        expect(await cursor()).toBe("grabbing");
        await page.mouse.up();

        const after = await boxOf(dialog);
        expect(after.x - before.x).toBeCloseTo(40, 0);
        expect(after.y - before.y).toBeCloseTo(30, 0);
        expect(await cursor()).toBe("grab");

        // A drag that runs past the screen stops at the edge, and a smaller
        // viewport clamps the window again.
        const viewport = viewportOf(page);
        await pressAndMove(page, bar, {
          x: viewport.width,
          y: viewport.height,
        });
        await page.mouse.up();
        expectInside(await boxOf(dialog), viewport);

        const smaller = { height: 700, width: 900 };
        await page.setViewportSize(smaller);
        await waitForShellInside(page, smaller);
        expectInside(await boxOf(dialog), smaller);
      });
    });

    it("minimises to its title bar and opens again from that bar", async () => {
      await withPreview(contract, async (page, dialog) => {
        const before = await boxOf(dialog);
        await dialog.locator(".admin-modal-minimise").click();
        const body = dialog.locator(".admin-modal-body");
        expect(
          await body.evaluate((element) => getComputedStyle(element).display),
        ).toBe("none");
        const collapsed = await boxOf(dialog);
        expect(collapsed.height).toBeLessThan(before.height);
        // Both controls stay on the bar when it shows only its title.
        expect(await dialog.locator(".admin-modal-close").isVisible()).toBe(
          true,
        );
        expect(await dialog.locator(".admin-modal-minimise").isVisible()).toBe(
          true,
        );
        await pressAndMove(page, dialog.locator(".admin-modal-bar"), {
          x: 40,
          y: 30,
        });
        await page.mouse.up();
        expect(await dialog.getAttribute("class")).toBe(
          "admin-modal is-collapsed",
        );

        await dialog.locator(".admin-modal-title").click();
        expect(
          await body.evaluate((element) => getComputedStyle(element).display),
        ).not.toBe("none");
        const restored = await boxOf(dialog);
        expect(restored.height).toBeCloseTo(before.height, 0);
        expect(restored.x).toBeCloseTo(before.x, 0);
        expect(restored.y).toBeCloseTo(before.y, 0);
      });
    });

    it("opens full screen on a phone, where dragging is off", async () => {
      await withSignedInPage(
        contract.browser,
        contract.baseUrl,
        async (page) => {
          await openAdminPage(page, SITE_PAGE, PHONE);
          const dialog = await openPreview(page, 0, CONTENT_KEY);
          const box = await boxOf(dialog);
          expect(box).toEqual({
            height: PHONE.height,
            width: PHONE.width,
            x: 0,
            y: 0,
          });

          await pressAndMove(page, dialog.locator(".admin-modal-bar"), {
            x: 120,
            y: 120,
          });
          await page.mouse.up();
          expect(await boxOf(dialog)).toEqual(box);
          expect(await dialog.locator(".admin-modal-close").isVisible()).toBe(
            true,
          );
          expect(
            await dialog.locator(".admin-modal-minimise").isVisible(),
          ).toBe(true);
          await dialog.locator(".admin-modal-minimise").click();
          const collapsed = await boxOf(dialog);
          expect(collapsed.height).toBeLessThan(PHONE.height / 2);
          await page.locator('input[name="name"]').click();
          await dialog.locator(".admin-modal-title").click();
          expect(await boxOf(dialog)).toEqual(box);
        },
      );
    });

    it("keeps the window on screen after its preview grows", async () => {
      await withPreview(contract, async (page, dialog) => {
        await dialog
          .getByText(t("modal.preview.empty"), { exact: true })
          .waitFor();
        await pressAndMove(page, dialog.locator(".admin-modal-bar"), {
          x: DESKTOP.width,
          y: DESKTOP.height,
        });
        await page.mouse.up();
        await dialog.locator(".md-preview-content").evaluate((content) => {
          content.innerHTML = '<div style="height: 2000px">Long preview</div>';
        });
        await page.waitForFunction(() => {
          const dialog = document.querySelector("dialog.admin-modal");
          if (dialog === null) throw new Error("The preview is absent");
          const box = dialog.getBoundingClientRect();
          return box.bottom <= innerHeight && box.top >= 0;
        });
        expectInside(await boxOf(dialog), DESKTOP);
      });
    });

    it("reopens a key immediately after its close control", async () => {
      await withPreview(contract, async (page) => {
        const states = await page.evaluate(() => {
          const close =
            document.querySelector<HTMLButtonElement>(".admin-modal-close");
          const preview = document.querySelector<HTMLButtonElement>(
            ".md-preview-link:not(.md-editor-toggle)",
          );
          if (close === null || preview === null) {
            throw new Error("The preview controls are absent");
          }
          close.click();
          preview.click();
          return [
            ...document.querySelectorAll<HTMLDialogElement>(
              "dialog.admin-modal",
            ),
          ].map((dialog) => dialog.open);
        });
        expect(states).toEqual([true]);
        await page.evaluate(() => {
          const { promise, resolve } = Promise.withResolvers<void>();
          requestAnimationFrame(() => resolve());
          return promise;
        });
        expect(await page.locator(`${MODAL}[open]`).count()).toBe(1);
      });
    });

    it("warns before the page unloads while a window is open", async () => {
      await withPreview(contract, async (page, dialog) => {
        expect(await leaveIsWarned(page)).toBe(true);

        await dialog.locator(".admin-modal-close").click();
        await dialog.waitFor({ state: "detached" });
        expect(await leaveIsWarned(page)).toBe(false);
      });
    });
  },
);
