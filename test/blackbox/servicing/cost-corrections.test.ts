import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { formatDateLabel } from "#shared/date-labels.ts";
import type { Page } from "#test/blackbox/driver.ts";
import { listRows } from "#test/blackbox/record-pages.ts";
import {
  addBooking,
  addListing,
  loggedInWithFeatures,
  openShop,
} from "#test/blackbox/seed.ts";
import { followed } from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withSetting } from "#test-utils/settings.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import {
  costEditAction,
  createServiceEvent,
  LEDGER_PATH,
  recordCost,
  SERVICING_PATH,
  submitFormByButton,
} from "./cost-forms.ts";

const insurance = async () => {
  const app = await loggedInWithFeatures();
  const { id } = await createServiceEvent(app, {
    name: "Fleet insurance",
    startDate: "2026-07-01",
  });
  const page = await recordCost(app, id, {
    amount: "25.00",
    targetListingId: "business_cost",
  });
  return { app, id, page };
};

describeWithEnv("service cost corrections", { db: true }, () => {
  it("keeps the first save and accepts a repeat transition from a fresh form", async () => {
    const { app, id, page } = await insurance();
    const action = costEditAction(page, id);
    const edit = async (form: Page, amount: string) =>
      followed(app, await app.submitPage(form, action, { amount }));
    const saved = await edit(page, "40");
    expectIncludesAll(saved.html, ["Service event cost updated.", "£40"]);
    const repeat = await edit(page, "40");
    expect(repeat.html).toContain("Service event cost updated.");
    const stale = await edit(page, "50");
    expect(stale.html).toContain(
      "The cost is now £40. Review it before you save again.",
    );
    const newCharge = pageRoot(stale).querySelector(
      '#servicing-cost-form input[name="amount"]',
    );
    expect(newCharge?.getAttribute("value")).toBeNull();
    const restored = await edit(stale, "25");
    expect(restored.html).toContain("£25");
    const oldForm = await edit(page, "40");
    expect(oldForm.html).toContain(
      "The cost is now £25. Review it before you save again.",
    );
    const latest = await edit(oldForm, "40");
    expect(latest.html).toContain("Service event cost updated.");
    const statement = await app.get(`${LEDGER_PATH}/business_cost/${id}`);
    expect(statement.html).toContain("Total service event costs: £40");
    expect(pageRoot(statement).querySelectorAll("tbody tr")).toHaveLength(4);
  });

  it("puts a New York cost in July, not June", () =>
    withSetting({ timezone: "America/New_York" }, async () => {
      const { app, page } = await insurance();
      expect(page.html).toContain(formatDateLabel("2026-07-01"));
      const ledger = `${LEDGER_PATH}?scope=business_cost`;
      const july = await app.get(`${ledger}&from=2026-07-01&to=2026-07-01`);
      expectIncludesAll(july.html, ["Fleet insurance", "−£25"]);
      const june = await app.get(`${ledger}&to=2026-06-30`);
      expect(june.status).toBe(200);
      expect(june.html).not.toContain("Fleet insurance");
      expect(june.html).not.toContain("−£25");
    }));

  for (const destination of ["listing", "Other business cost"]) {
    it(`keeps corrections and reversals in the original period for ${destination}`, async () => {
      const { app, api } = await openShop();
      const listing = await addListing(api, { max_attendees: 5, name: "Hall" });
      const { id } = await createServiceEvent(app, {
        name: "Annual inspection",
        [`quantity${listing.id}`]: "1",
        startDate: "2099-08-01",
      });
      const onListing = destination === "listing";
      const recorded = await recordCost(app, id, {
        amount: "50",
        targetListingId: onListing ? String(listing.id) : "business_cost",
      });
      const action = costEditAction(recorded, id);
      const scope = onListing ? `listing=${listing.id}` : "scope=business_cost";
      const ledger = `${LEDGER_PATH}?${scope}`;
      const expectTotal = async (period: string, total: string) => {
        const report = await app.get(`${ledger}&${period}`);
        expect(report.status).toBe(200);
        expect(report.html).toContain(
          `<th>Service event costs</th><td>${total}</td>`,
        );
        return report.html;
      };
      const originalDay = "from=2099-08-01&to=2099-08-01";
      const corrected = await followed(
        app,
        await app.submitPage(recorded, action, { amount: "35" }),
      );
      await expectTotal(originalDay, "−£35");
      await followed(app, await app.submitPage(corrected, `${action}/reverse`));
      const reversed = await expectTotal(originalDay, "£0");
      expectIncludesAll(reversed, ["£50", "£15", "£35"]);
      const earlier = await expectTotal("to=2099-07-31", "£0");
      expect(earlier).toContain("No money changes yet.");
    });
  }

  it("keeps the daily date for lists, dashboard, and cost dating on a mixed standard and daily event", async () => {
    const { app, api } = await openShop();
    const standard = await addListing(api, {
      max_attendees: 5,
      name: "Sound System",
    });
    const daily = await addListing(api, {
      listing_type: "daily",
      max_attendees: 5,
      name: "Main Tent",
    });
    const { id } = await createServiceEvent(app, {
      name: "Festival prep",
      [`quantity${standard.id}`]: "1",
      [`quantity${daily.id}`]: "1",
      startDate: "2099-07-01",
    });
    const expectedDate = formatDateLabel("2099-07-01");
    expect(await listRows(app, SERVICING_PATH)).toContainEqual([
      "Festival prep",
      expectedDate,
      "Sound System, Main Tent",
      "2",
    ]);
    const dashboard = (await app.get("/admin/")).html;
    expectIncludesAll(dashboard, ["Festival prep", expectedDate]);

    const afterCost = await recordCost(app, id, {
      amount: "30.00",
      memo: "Rigging",
      targetListingId: "business_cost",
    });
    expect(afterCost.html).toContain(expectedDate);
    const ledgerOnDate = await app.get(
      `${LEDGER_PATH}?scope=business_cost&from=2099-07-01&to=2099-07-01`,
    );
    expectIncludesAll(ledgerOnDate.html, ["Festival prep", "−£30"]);
  });

  it("rejects a cost note containing a NUL byte without corrupting earlier costs", async () => {
    const { app, id, page } = await insurance();
    const costId = costEditAction(page, id).split("/").at(-1);
    const rejected = await recordCost(app, id, {
      amount: "10.00",
      memo: `\x00svc_adj:${costId}`,
      targetListingId: "business_cost",
    });
    expect(rejected.status).toBe(422);
    expect(rejected.html).toContain(
      "service cost note cannot contain NUL characters",
    );
    const reloaded = await app.get(`${SERVICING_PATH}/${id}`);
    expect(reloaded.status).toBe(200);
    expect(reloaded.html).toContain("£25");
    expect(reloaded.html).not.toContain("£35");
    const statement = await app.get(`${LEDGER_PATH}/business_cost/${id}`);
    expect(statement.html).toContain("Total service event costs: £25");
  });

  it("does not label a business_cost statement with a regular customer name", async () => {
    const { app, api } = await openShop();
    const listing = await addListing(api, { max_attendees: 5, name: "Gala" });
    const customerId = await addBooking(api, listing, { name: "Ada Lovelace" });
    const statement = await app.get(
      `${LEDGER_PATH}/business_cost/${customerId}`,
    );
    expect(statement.status).toBe(200);
    expect(statement.html).toContain(`Service event #${customerId}`);
    expect(statement.html).not.toContain("Ada Lovelace");
  });

  it("reports the saved day and net amount on a retry after a date change, correction and reversal", async () => {
    const app = await loggedInWithFeatures();
    const { id, page } = await createServiceEvent(app, {
      name: "Van",
      startDate: "2099-07-01",
    });
    const submit = async () =>
      followed(
        app,
        await submitFormByButton(app, page, "Record service event cost", {
          amount: "40",
        }),
      );
    const original = await submit();
    const path = `${SERVICING_PATH}/${id}`;
    const action = costEditAction(original, id);
    const moved = await followed(
      app,
      await submitFormByButton(app, original, "Save service event", {
        startDate: "2099-08-01",
      }),
    );
    const july = formatDateLabel("2099-07-01");
    const message = `Already recorded against Other business cost for ${july}.`;
    const retry = await submit();
    expect(retry.html).toContain(`${message} Current amount: £40.`);
    const corrected = await followed(
      app,
      await app.submitPage(moved, action, { amount: "30" }),
    );
    expect((await submit()).html).toContain(`${message} Current amount: £30.`);
    await followed(app, await app.submitPage(corrected, `${action}/reverse`));
    expect((await submit()).html).toContain(
      `${message} This cost was reversed.`,
    );
    const statement = await app.get(`${LEDGER_PATH}/business_cost/${id}`);
    expect(statement.html).toContain("Total service event costs: £0");
    expect(pageRoot(statement).querySelectorAll("tbody tr")).toHaveLength(3);
    expect((await app.get(path)).html).toContain('value="2099-08-01"');
  });

  it("accepts an idempotent cost retry after unlinking the listing while refusing new costs for it", async () => {
    const { app, api } = await openShop();
    const listing = await addListing(api, { max_attendees: 5, name: "Stage" });
    const { id } = await createServiceEvent(app, {
      name: "Stage check",
      [`quantity${listing.id}`]: "1",
    });
    const path = `${SERVICING_PATH}/${id}`;
    const originalPage = await app.get(path);
    const fields = {
      amount: "40.00",
      memo: "Cable swap",
      targetListingId: String(listing.id),
    };
    const recorded = await followed(
      app,
      await submitFormByButton(
        app,
        originalPage,
        "Record service event cost",
        fields,
      ),
    );
    expect(recorded.html).toContain("£40");

    const unlinked = await followed(
      app,
      await app.submitPage(recorded, path, {
        name: "Stage check",
        [`quantity${listing.id}`]: "0",
      }),
    );
    expect(unlinked.status).toBe(200);

    const retried = await followed(
      app,
      await submitFormByButton(
        app,
        originalPage,
        "Record service event cost",
        fields,
      ),
    );
    expect(retried.html).not.toContain(
      "This service event does not hold that listing.",
    );
    expect(retried.html).toContain("Already recorded against Stage for ");

    const freshAttempt = await submitFormByButton(
      app,
      unlinked,
      "Record service event cost",
      fields,
    );
    expect(freshAttempt.status).toBe(422);
    expect(freshAttempt.html).toContain(
      "This service event does not hold that listing.",
    );

    const statement = await app.get(`${LEDGER_PATH}/cost/${listing.id}`);
    expect(statement.html).toContain("Total service event costs: £40");
    await followed(
      app,
      await app.submit(`/admin/listing/${listing.id}/delete`, {
        confirmIdentifier: "Stage",
      }),
    );
    const afterDelete = await submitFormByButton(
      app,
      originalPage,
      "Record service event cost",
      fields,
    );
    expect((await followed(app, afterDelete)).html).toContain(
      "Already recorded against Deleted listing for ",
    );
  });

  it("shows the saved state with No start date when a dateless edit fails", async () => {
    const { app, api } = await openShop();
    const listing = await addListing(api, { max_attendees: 5, name: "Stage" });
    const { id } = await createServiceEvent(app, {
      name: "Stage check",
      [`quantity${listing.id}`]: "1",
    });
    const path = `${SERVICING_PATH}/${id}`;
    const page = await app.get(path);
    const failed = await followed(
      app,
      await app.submitPage(page, path, {
        dayCount: "0",
        name: "Renamed draft",
        [`quantity${listing.id}`]: "1",
      }),
    );
    expectIncludesAll(failed.html, [
      "Saved holds right now: Stage (1). Saved start date: No start date. Review your draft below.",
      "Discard my draft and load the saved event",
      'value="Renamed draft"',
    ]);
  });
});
