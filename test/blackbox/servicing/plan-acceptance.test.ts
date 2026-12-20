/**
 * Acceptance tests for service event draft recovery, optimistic concurrency,
 * standard-hold job dates, deliberate cost destinations, explicit reversals,
 * accessible labels, rich confirmations, and duration bounds.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { formatDateLabel } from "#shared/date-labels.ts";
import { addDays } from "#shared/dates.ts";
import { requireValue } from "#shared/required-value.ts";
import { parseDateStringOrThrow } from "#shared/validation/date-string.ts";
import type { Page } from "#test/blackbox/driver.ts";
import { listRows } from "#test/blackbox/record-pages.ts";
import { addBooking, addListing, openShop } from "#test/blackbox/seed.ts";
import {
  followed,
  idFromRedirect,
  refusedPage,
} from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withSetting } from "#test-utils/settings.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import {
  costEditAction,
  createServiceEvent,
  LEDGER_PATH,
  recordCost,
  SERVICING_NEW_PATH,
  SERVICING_PATH,
  submitFormByButton,
} from "./cost-forms.ts";

const inputValue = (page: Page, name: string): string =>
  requireValue(
    requireValue(
      pageRoot(page).querySelector(`input[name="${name}"]`),
      `Missing input ${name}`,
    ).getAttribute("value"),
    `Missing value attribute on ${name}`,
  );

const createDaily = (
  api: Awaited<ReturnType<typeof openShop>>["api"],
  name: string,
  maxAttendees: number,
) =>
  addListing(api, {
    listing_type: "daily",
    max_attendees: maxAttendees,
    maximum_days_after: 50_000,
    minimum_days_before: 0,
    name,
  });

const tryHoldOnDay = (
  app: Awaited<ReturnType<typeof openShop>>["app"],
  listingId: number,
  date: string,
  quantity: number,
) =>
  app.submit(SERVICING_NEW_PATH, {
    dayCount: "1",
    name: `Capacity check ${date}`,
    [`quantity${listingId}`]: String(quantity),
    startDate: date,
  });

describeWithEnv("servicing plan acceptance", { db: true }, () => {
  describe("validation error draft recovery and duration cap", () => {
    it("preserves name, duration, and quantities after a missing daily start date and holds all three days", async () => {
      const { app, api } = await openShop();
      const studio = await createDaily(api, "Studio", 4);
      const hall = await addListing(api, { max_attendees: 6, name: "Hall" });

      const newPage = await app.get(SERVICING_NEW_PATH);
      expect(newPage.html).toContain("(Daily — needs a start date)");

      const rejected = await app.submitPage(newPage, SERVICING_NEW_PATH, {
        dayCount: "3",
        name: "Deep clean",
        [`quantity${studio.id}`]: "2",
        [`quantity${hall.id}`]: "0",
        startDate: "",
      });
      expect(rejected.status).toBe(422);
      expect(rejected.location).toBeNull();
      expect(rejected.html).toContain(
        "Choose a start date for daily listings.",
      );
      expect(inputValue(rejected, "name")).toBe("Deep clean");
      expect(inputValue(rejected, "dayCount")).toBe("3");
      expect(inputValue(rejected, `quantity${studio.id}`)).toBe("2");
      expect(inputValue(rejected, `quantity${hall.id}`)).toBe("0");

      // Fix only the missing start date and submit the restored form as-is.
      const saved = await app.submitPage(rejected, SERVICING_NEW_PATH, {
        startDate: "2099-07-10",
      });
      const eventId = idFromRedirect(saved, SERVICING_PATH);
      const editPage = await app.get(`${SERVICING_PATH}/${eventId}`);
      expect(inputValue(editPage, "dayCount")).toBe("3");
      expect(inputValue(editPage, `quantity${studio.id}`)).toBe("2");
      expect(inputValue(editPage, `quantity${hall.id}`)).toBe("0");

      // Check remaining capacity on the 3 held days (2 spots left) vs day 4 (4 spots left).
      for (const day of ["2099-07-10", "2099-07-11", "2099-07-12"]) {
        const refused = await tryHoldOnDay(app, studio.id, day, 3);
        expect(refused.status).toBe(422);
        expect(refused.html).toContain(
          "Not enough spots available for: Studio",
        );
        idFromRedirect(
          await tryHoldOnDay(app, studio.id, day, 2),
          SERVICING_PATH,
        );
      }
      idFromRedirect(
        await tryHoldOnDay(app, studio.id, "2099-07-13", 4),
        SERVICING_PATH,
      );
    });

    it("accepts 1 and 90 days, rejects 91 days with draft intact, and isolates cost errors from the event form", async () => {
      const { app, api } = await openShop();
      const studio = await createDaily(api, "Long Studio", 3);

      const overLimit = await app.submit(SERVICING_NEW_PATH, {
        dayCount: "91",
        name: "Quarter refit",
        [`quantity${studio.id}`]: "2",
        startDate: "2099-01-01",
      });
      expect(overLimit.status).toBe(422);
      expect(overLimit.html).toContain(
        "Enter a whole number from 1 to 90 for Days.",
      );
      expect(inputValue(overLimit, "name")).toBe("Quarter refit");
      expect(inputValue(overLimit, "dayCount")).toBe("91");
      expect(inputValue(overLimit, `quantity${studio.id}`)).toBe("2");

      const validMax = await app.submitPage(overLimit, SERVICING_NEW_PATH, {
        dayCount: "90",
      });
      const eventId = idFromRedirect(validMax, SERVICING_PATH);
      const start = parseDateStringOrThrow("2099-01-01", "start");
      const day90 = addDays(start, 89);
      const day91 = addDays(start, 90);
      const overDay90 = await tryHoldOnDay(app, studio.id, day90, 2);
      expect(overDay90.status).toBe(422);
      expect(overDay90.html).toContain(
        "Not enough spots available for: Long Studio",
      );
      idFromRedirect(
        await tryHoldOnDay(app, studio.id, day90, 1),
        SERVICING_PATH,
      );
      idFromRedirect(
        await tryHoldOnDay(app, studio.id, day91, 3),
        SERVICING_PATH,
      );

      // A failed Money out submission keeps its own draft and never alters event inputs.
      const eventPage = await app.get(`${SERVICING_PATH}/${eventId}`);
      const costError = await submitFormByButton(
        app,
        eventPage,
        "Record service event cost",
        { amount: "50.00", memo: "Paint", targetListingId: "" },
      );
      expect(costError.status).toBe(422);
      expect(costError.html).toContain(
        "Choose a listing or Other business cost.",
      );
      expect(inputValue(costError, "name")).toBe("Quarter refit");
      expect(inputValue(costError, `quantity${studio.id}`)).toBe("2");
      expect(inputValue(costError, "amount")).toBe("50.00");
      expect(inputValue(costError, "memo")).toBe("Paint");
    });
  });

  describe("stale save protection across two open tabs", () => {
    it("refuses a stale edit that would erase a newer hold while allowing a fresh form to release it", async () => {
      const { app, api } = await openShop();
      const studio = await addListing(api, {
        max_attendees: 5,
        name: "Studio",
      });
      const { id } = await createServiceEvent(app, { name: "Inspection" });
      const path = `${SERVICING_PATH}/${id}`;

      const tabA = await app.get(path);
      const tabB = await app.get(path);

      const savedB = await followed(
        app,
        await submitFormByButton(app, tabB, "Save service event", {
          name: "Inspection",
          [`quantity${studio.id}`]: "2",
        }),
      );
      expect(savedB.html).toContain("Updated Inspection.");

      const staleA = await submitFormByButton(app, tabA, "Save service event", {
        name: "Renamed inspection",
      });
      expect(staleA.status).toBe(409);
      expectIncludesAll(staleA.html, [
        "This service event changed while you were editing it.",
        "Studio (2)",
        "Saved holds right now: Studio (2).",
      ]);
      expect(inputValue(staleA, "name")).toBe("Renamed inspection");
      expect(inputValue(staleA, `quantity${studio.id}`)).toBe("0");

      // Tab B's hold is untouched in storage.
      expect(await listRows(app, SERVICING_PATH)).toContainEqual([
        "Inspection",
        "",
        "Studio",
        "2",
      ]);

      // A fresh form can still release the last hold deliberately.
      const fresh = await app.get(path);
      const released = await followed(
        app,
        await submitFormByButton(app, fresh, "Save service event", {
          name: "Renamed inspection",
          [`quantity${studio.id}`]: "0",
        }),
      );
      expect(released.html).toContain("Updated Renamed inspection.");
      expect(await listRows(app, SERVICING_PATH)).toContainEqual([
        "Renamed inspection",
        "",
        "No places held",
        "0",
      ]);
    });
  });

  describe("job date preservation with standard holds", () => {
    it("keeps the job date when adding and removing a standard hold across month boundaries in site time zone", () =>
      withSetting({ timezone: "America/New_York" }, async () => {
        const { app, api } = await openShop();
        const hall = await addListing(api, { max_attendees: 5, name: "Hall" });
        const { id, page } = await createServiceEvent(app, {
          name: "Fire safety",
          startDate: "2099-08-01",
        });

        const withHold = await followed(
          app,
          await submitFormByButton(app, page, "Save service event", {
            name: "Fire safety",
            [`quantity${hall.id}`]: "1",
            startDate: "2099-08-01",
          }),
        );
        expect(inputValue(withHold, "startDate")).toBe("2099-08-01");
        const aug1 = formatDateLabel("2099-08-01");
        expect(await listRows(app, SERVICING_PATH)).toContainEqual([
          "Fire safety",
          aug1,
          "Hall",
          "1",
        ]);
        expectIncludesAll((await app.get("/admin/")).html, [
          "Fire safety",
          aug1,
        ]);

        // Cost uses 1 August 2099 in New York, not July and not today's entry date.
        const afterCost = await recordCost(app, id, {
          amount: "60.00",
          memo: "Extinguishers",
          targetListingId: String(hall.id),
        });
        expect(afterCost.html).toContain(
          `Recorded £60 against Hall for ${aug1}.`,
        );
        const august = (
          await app.get(
            `${LEDGER_PATH}?listing=${hall.id}&from=2099-08-01&to=2099-08-01`,
          )
        ).html;
        expectIncludesAll(august, ["Hall", "−£60"]);
        const july = (
          await app.get(`${LEDGER_PATH}?listing=${hall.id}&to=2099-07-31`)
        ).html;
        expect(july).not.toContain("−£60");

        const copySent = await app.submitPage(
          withHold,
          `${SERVICING_PATH}/${id}/duplicate`,
        );
        const copyId = idFromRedirect(copySent, SERVICING_PATH);
        const copy = await app.get(`${SERVICING_PATH}/${copyId}`);
        expect(inputValue(copy, "startDate")).toBe("2099-08-01");
        expect(inputValue(copy, `quantity${hall.id}`)).toBe("1");
        const full = await tryHoldOnDay(app, hall.id, "2099-07-01", 4);
        expect(full.html).toContain("Not enough spots available for: Hall");

        // Releasing the hold keeps the job date without moving the recorded cost.
        const released = await followed(
          app,
          await submitFormByButton(app, afterCost, "Save service event", {
            name: "Fire safety",
            [`quantity${hall.id}`]: "0",
            startDate: "2099-08-01",
          }),
        );
        expect(inputValue(released, "startDate")).toBe("2099-08-01");

        idFromRedirect(
          await tryHoldOnDay(app, hall.id, "2099-07-01", 4),
          SERVICING_PATH,
        );
      }));
  });

  describe("deliberate cost destination, reversal, replacement, and accessibility", () => {
    it("blocks untouched destination, supports inactive held listings, reverses wrong charges idempotently, and names every control", async () => {
      const { app, api } = await openShop();
      const active = await addListing(api, {
        max_attendees: 5,
        name: "Main Stage",
        unit_price: 10000,
      });
      const inactive = await addListing(api, {
        max_attendees: 5,
        name: "Old Barn",
      });
      await addBooking(api, active, { name: "Buyer" });

      const { id } = await createServiceEvent(app, {
        name: "Annual prep",
        [`quantity${active.id}`]: "1",
        [`quantity${inactive.id}`]: "1",
        startDate: "2099-07-12",
      });
      await api.put(`/api/admin/listings/${inactive.id}`, { active: false });

      const path = `${SERVICING_PATH}/${id}`;
      const editPage = await app.get(path);
      const root = pageRoot(editPage);
      const attrOf = (selector: string, attr: string): string =>
        requireValue(
          requireValue(
            root.querySelector(selector),
            `Missing ${selector}`,
          ).getAttribute(attr),
          `Missing ${attr} on ${selector}`,
        );
      expect(attrOf(`input[name="quantity${active.id}"]`, "aria-label")).toBe(
        "Places held for Main Stage",
      );
      expect(attrOf(`input[name="quantity${inactive.id}"]`, "aria-label")).toBe(
        "Places held for Old Barn",
      );
      expect(attrOf('select[name="targetListingId"] option', "value")).toBe("");
      expect(editPage.html).toContain("Old Barn (inactive)");

      // Leaving Charge to untouched cannot charge the first listing.
      const untouched = await submitFormByButton(
        app,
        editPage,
        "Record service event cost",
        { amount: "50.00", memo: "Accidental insurance" },
      );
      expect(untouched.status).toBe(422);
      expect(untouched.html).toContain(
        "Choose a listing or Other business cost.",
      );
      expect(untouched.html).not.toContain("Recorded £50");

      // Deliberately charge the inactive held listing, then charge Main Stage by mistake.
      const inactiveCharged = await recordCost(app, id, {
        amount: "20.00",
        memo: "Barn lock",
        targetListingId: String(inactive.id),
      });
      expect(inactiveCharged.html).toContain(
        `Recorded £20 against Old Barn for ${formatDateLabel("2099-07-12")}.`,
      );

      const wrongCharge = await recordCost(app, id, {
        amount: "50.00",
        memo: "Venue insurance",
        targetListingId: String(active.id),
      });
      const wrongCostId = requireValue(
        costEditAction(wrongCharge, id).split("/").at(-1),
        "Missing cost id",
      );
      const row = requireValue(
        pageRoot(wrongCharge).querySelector(`#cost-${wrongCostId}`),
        "Missing first cost row",
      );
      expect(
        requireValue(
          row.querySelector('input[name="amount"]'),
          "Missing first cost amount input",
        ).getAttribute("aria-label"),
      ).toBe(`Amount for Old Barn (Barn lock), cost ${wrongCostId}`);

      // Find the Main Stage cost row specifically and reverse it.
      const stageRow = requireValue(
        [
          ...pageRoot(wrongCharge).querySelectorAll(
            "#servicing-costs tbody tr",
          ),
        ].find((tr) => tr.textContent.includes("Venue insurance")),
        "Missing Main Stage cost row",
      );
      const stageCostId = requireValue(
        stageRow.getAttribute("id"),
        "Missing stage cost row id",
      ).slice("cost-".length);
      expect(
        requireValue(
          stageRow.querySelector('input[name="amount"]'),
          "Missing stage cost amount input",
        ).getAttribute("aria-label"),
      ).toBe(`Amount for Main Stage (Venue insurance), cost ${stageCostId}`);

      const reverseAction = `${path}/cost/${stageCostId}/reverse`;
      const reversedRedirect = await app.submitPage(wrongCharge, reverseAction);
      expect(reversedRedirect.location).toContain(`#cost-${stageCostId}`);
      const reversedPage = await followed(app, reversedRedirect);
      expectIncludesAll(reversedPage.html, [
        "Service event cost reversed.",
        "Reversed",
      ]);

      // Repeating the same reversal request is idempotent (no double reversal).
      const repeatReverse = await followed(
        app,
        await app.submitPage(wrongCharge, reverseAction),
      );
      expect(repeatReverse.html).toContain("Service event cost reversed.");

      // Editing a reversed cost is refused rather than reviving it.
      const editReversed = refusedPage(
        await app.submitPage(wrongCharge, `${path}/cost/${stageCostId}`, {
          amount: "30.00",
        }),
        409,
      );
      expect(editReversed.html).toContain(
        "This cost was reversed. Record a new cost instead.",
      );

      // Record the replacement charge against Other business cost.
      const replacement = await recordCost(app, id, {
        amount: "50.00",
        memo: "Venue insurance replacement",
        targetListingId: "business_cost",
      });
      expect(replacement.html).toContain(
        `Recorded £50 against Other business cost for ${formatDateLabel("2099-07-12")}.`,
      );

      // Check listing profit (Main Stage net cost = £0), general costs (£50), and combined total (£70).
      const activeLedger = (
        await app.get(`${LEDGER_PATH}?listing=${active.id}`)
      ).html;
      expectIncludesAll(activeLedger, [
        "Service event cost added for",
        "Service event cost reduced for",
      ]);
      const activeCostStatement = (
        await app.get(`${LEDGER_PATH}/cost/${active.id}`)
      ).html;
      expect(activeCostStatement).toContain("Total service event costs: £0");
      const generalLedger = (
        await app.get(`${LEDGER_PATH}?scope=business_cost`)
      ).html;
      expect(generalLedger).toContain("−£50");
      const allLedger = (await app.get(LEDGER_PATH)).html;
      expectIncludesAll(allLedger, ["−£70", 'href="/admin/servicing/new"']);
    });
  });
});
