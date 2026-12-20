import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { describeWithBrowser } from "#test-utils/browser-contract.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import {
  createAnnualInspectionEvent,
  createDailyListingPair,
  getServicingEvent,
} from "#test-utils/servicing.ts";
import { useFeatures } from "#test-utils/settings.ts";

describeWithBrowser("ticket quantities", { db: true }, (contract) => {
  useFeatures("servicing");
  it("creates and renames an unlinked service event and removes its last hold", async () => {
    const listing = await createTestListing({ name: "Studio" });
    await contract.withPage(async (page) => {
      await page.goto("/admin/servicing/new");
      const form = page.locator("#servicing-form");
      const name = form.locator('[name="name"]');
      const quantity = form.locator(`[name="quantity${listing.id}"]`);
      expect(await quantity.inputValue()).toBe("0");
      // single-assignment-ignore: Playwright fills a text box.
      await name.fill("Inspection");
      await form.getByRole("button", { name: "Create service event" }).click();
      const editPath = /^\/admin\/servicing\/\d+$/;
      await page.waitForURL((url) => editPath.test(url.pathname));
      expect(await page.locator("h1").innerText()).toBe("Inspection");

      const save = form.getByRole("button", { name: "Save service event" });
      // single-assignment-ignore: Playwright fills a text box.
      await name.fill("Annual inspection");
      await save.click();
      expect(await page.locator("h1").innerText()).toBe("Annual inspection");

      for (const count of ["1", "0"]) {
        // single-assignment-ignore: Playwright fills a number box.
        await quantity.fill(count);
        await save.click();
        await page.reload();
        expect(await quantity.inputValue()).toBe(count);
      }

      await page.goto("/admin/servicing");
      const row = page.getByRole("row", { name: /Annual inspection/ });
      expect(await row.innerText()).toContain("No places held");
      await page.goto("/admin/");
      const job = page.locator("li").filter({ hasText: "Annual inspection" });
      expect(await job.innerText()).toContain("No places held");
    });
  });

  it("previews individual days and keeps both bookings on a rename", async () => {
    const [first, second] = await createDailyListingPair("Hall", "Studio");
    const event = await createAnnualInspectionEvent(first, second);
    await contract.withPage(async (page) => {
      await page.goto(`/admin/servicing/${event.id}`);
      const form = page.locator("#servicing-form");
      const preview = form.getByRole("status");
      const before = await preview.innerText();
      expect(before).toBe(
        "Places per day: Studio (1) · Thursday 2 July 2026, Hall (2) · Wednesday 1 July 2026. Customers cannot book these places after you save.",
      );
      const days = form.locator('[name="dayCount"]');
      // single-assignment-ignore: Playwright edits the shared duration.
      await days.fill("2");
      const shared = await preview.innerText();
      expect(shared).toBe(
        "Places per day: Studio (1), Hall (2). Days: 2 (1–2 July 2026). Customers cannot book these places after you save.",
      );
      // single-assignment-ignore: Playwright restores the original duration.
      await days.fill("1");
      expect(await preview.innerText()).toBe(before);
      // single-assignment-ignore: Playwright fills the service name.
      await form.locator('[name="name"]').fill("Roof inspection");
      const saveButton = form.getByRole("button", {
        name: "Save service event",
      });
      await Promise.all([page.waitForNavigation(), saveButton.click()]);
      expect(await page.locator("h1").innerText()).toBe("Roof inspection");
      expect((await getServicingEvent(event.id))?.bookings).toEqual(
        event.bookings,
      );
      // single-assignment-ignore: Playwright clears the shared duration.
      await days.fill("");
      expect(await preview.innerText()).toBe(before);
      // single-assignment-ignore: Playwright changes only the duration.
      await days.fill("2");
      await Promise.all([page.waitForNavigation(), saveButton.click()]);
      expect(
        await form.getByText("different start dates or lengths").count(),
      ).toBe(0);
      expect(await preview.innerText()).toBe(shared);
      expect((await getServicingEvent(event.id))?.bookings).toEqual([
        {
          date: "2026-07-01",
          durationDays: 2,
          listingId: first.id,
          quantity: 2,
        },
        {
          date: "2026-07-01",
          durationDays: 2,
          listingId: second.id,
          quantity: 1,
        },
      ]);
    });
  });

  it("distinguishes a partial date from an empty optional date", async () => {
    await contract.withPage(async (page) => {
      await page.goto("/admin/servicing/new");
      const date = page.locator('#servicing-form [name="startDate"]');
      await date.press("ArrowUp");
      expect(await date.inputValue()).toBe("");
      expect(
        await date.evaluate(
          (input) =>
            input instanceof HTMLInputElement && input.validity.badInput,
        ),
      ).toBe(true);
      expect(await page.locator("#servicing-form output").innerText()).toBe(
        "Enter a valid start date.",
      );
    });
  });

  it("keeps the replacement choice after a stale draft fails validation", async () => {
    const room = await createDailyTestListing({ name: "Studio" });
    await contract.withPage(async (page) => {
      await page.goto("/admin/servicing/new");
      const form = page.locator("#servicing-form");
      // single-assignment-ignore: Playwright fills the service name.
      await form.locator('[name="name"]').fill("Inspection");
      await form.getByRole("button", { name: "Create service event" }).click();
      await page.waitForURL((url) => /\/servicing\/\d+$/.test(url.pathname));
      const current = await page.context().newPage();
      await current.goto(page.url());
      // single-assignment-ignore: Playwright fills the newer name.
      await current.locator('#servicing-form [name="name"]').fill("Newer job");
      await current.getByRole("button", { name: "Save service event" }).click();
      await current.getByRole("heading", { name: "Newer job" }).waitFor();
      await current.close();
      const places = form.locator(`[name="quantity${room.id}"]`);
      // single-assignment-ignore: Playwright requests a daily hold without a date.
      await places.fill("1");
      const response = page.waitForNavigation();
      await form.getByRole("button", { name: "Save service event" }).click();
      expect((await response)?.status()).toBe(422);
      expect(await places.inputValue()).toBe("1");
      const replace = form.getByRole("checkbox", {
        name: /Replace the saved event/,
      });
      expect(await replace.isChecked()).toBe(false);
      expect(await replace.getAttribute("required")).toBe("");
      await page.goto(page.url());
      expect(await page.locator("h1").innerText()).toBe("Newer job");
    });
  });

  it("previews the daily dates separately from standard holds before save", async () => {
    await createDailyTestListing({ name: "Workshop" });
    await createTestListing({ name: "Main hall" });
    await contract.withPage(async (page) => {
      await page.goto("/admin/servicing/new");
      const form = page.locator("#servicing-form");
      const preview = form.getByRole("status");
      const places = (listing: string) =>
        form.getByRole("spinbutton", { name: `Places held for ${listing}` });
      const days = form.getByRole("spinbutton", { name: "Days" });
      expect(await preview.innerText()).toBe("You will hold no places.");
      // single-assignment-ignore: Playwright fills the selected listing.
      await places("Main hall").fill("1");
      // single-assignment-ignore: Playwright fills the selected listing.
      await places("Workshop").fill("2");
      expect(await preview.innerText()).toContain(
        "Choose a start date for daily listings.",
      );
      // single-assignment-ignore: Playwright fills the daily start date.
      await form.locator('[name="startDate"]').fill("2028-02-28");
      // single-assignment-ignore: Playwright fills the daily duration.
      await days.fill("3");
      const standard = "Standard places: Main hall (1).";
      const effect = "Customers cannot book these places after you save.";
      expect(await preview.innerText()).toBe(
        `Places per day: Workshop (2). Days: 3 (28 February – 1 March 2028). ${standard} ${effect}`,
      );
      // single-assignment-ignore: Playwright fills the daily duration.
      await days.fill("91");
      expect(await preview.innerText()).toContain(
        "Enter a whole number from 1 to 90 for Days.",
      );
      // single-assignment-ignore: Playwright fills the daily duration.
      await days.fill("1");
      // single-assignment-ignore: Playwright clears the daily hold.
      await places("Workshop").fill("0");
      expect(await preview.innerText()).toBe(
        `Start date: Monday 28 February 2028. ${standard} ${effect}`,
      );
      // single-assignment-ignore: Playwright clears the standard hold.
      await places("Main hall").fill("0");
      expect(await preview.innerText()).toBe(
        "Start date: Monday 28 February 2028. You will hold no places.",
      );
    });
  });

  it("refuses an empty public order and lets the buyer correct it", async () => {
    const first = await createTestListing({ fields: "email", name: "Studio" });
    const second = await createTestListing({ fields: "email", name: "Hall" });
    await contract.withPage(async (page) => {
      const path = `/ticket/${first.slug}+${second.slug}`;
      await page.goto(path);
      const form = page.locator(`form[action="${path}"]`);
      // single-assignment-ignore: Playwright fills a text box.
      await form.locator('[name="name"]').fill("Sam");
      // single-assignment-ignore: Playwright fills a text box.
      await form.locator('[name="email"]').fill("sam@example.com");
      const submit = form.getByRole("button", { name: "Continue" });
      await submit.click();
      expect(page.url()).toBe(new URL(path, contract.baseUrl).href);
      const error = form.getByRole("alert");
      expect(await error.innerText()).toBe("Please select at least one ticket");
      await form.locator(`[name="quantity${first.id}"]`).selectOption("1");
      expect(await error.count()).toBe(0);
      expect(await submit.isEnabled()).toBe(true);
    });
  });
});
