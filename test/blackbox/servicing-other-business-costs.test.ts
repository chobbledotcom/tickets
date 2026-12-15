/**
 * Unlinked service events for other business costs: operators create service
 * events without linking a listing, record and edit "Other business cost"
 * entries, see them in the ledger and its dedicated filter and statement,
 * transition between linked and unlinked holds, and never lose them to orphan
 * cleanup.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { formatDateLabel } from "#shared/date-labels.ts";
import {
  type App,
  createApp,
  type Fields,
  inProcess,
  type Page,
} from "#test/blackbox/driver.ts";
import { listRows } from "#test/blackbox/record-pages.ts";
import {
  addBooking,
  addListing,
  loggedInWithFeatures,
  openApi,
} from "#test/blackbox/seed.ts";
import { followed, redirectOf } from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestManagerSession } from "#test-utils/session.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import { selectForm } from "#test-utils/test-browser/pressing.ts";

const SERVICING_PATH = "/admin/servicing";
const SERVICING_NEW_PATH = "/admin/servicing/new";
const LEDGER_PATH = "/admin/ledger";

const eventIdFromLocation = (location: string): number => {
  const match = location.match(/^\/admin\/servicing\/(\d+)/);
  if (match?.[1] === undefined) {
    throw new Error(`Expected redirect to a service event, got ${location}`);
  }
  return Number(match[1]);
};

const submitFormByButton = (
  app: App,
  page: Page,
  buttonText: string,
  fields: Fields = {},
): Promise<Page> => {
  const selected = selectForm(page, buttonText);
  return app.submitPage(
    { ...page, html: selected.form.outerHTML },
    selected.action,
    fields,
  );
};

const createServiceEvent = async (
  app: App,
  fields: Fields,
): Promise<{ id: number; page: Page }> => {
  const sent = await app.submit(SERVICING_NEW_PATH, fields);
  const location = redirectOf(sent);
  return { id: eventIdFromLocation(location), page: await app.get(location) };
};

const recordCost = async (
  app: App,
  eventId: number,
  fields: Fields,
): Promise<Page> => {
  const page = await app.get(`${SERVICING_PATH}/${eventId}`);
  return followed(
    app,
    await submitFormByButton(app, page, "Record service event cost", fields),
  );
};

const costEditAction = (page: Page, eventId: number): string => {
  const form = pageRoot(page).querySelector(
    `form[action^="${SERVICING_PATH}/${eventId}/cost/"]`,
  );
  const action = form?.getAttribute("action");
  if (!action) {
    throw new Error(`No cost edit form found on service event ${eventId}`);
  }
  return action;
};

describeWithEnv(
  "unlinked service events and other business costs",
  { db: true },
  () => {
    describe("creating unlinked service events", () => {
      it("creates an unlinked service event with no active listings and shows upcoming versus past dates", async () => {
        const app = await loggedInWithFeatures();
        const future = await createServiceEvent(app, {
          name: "Van MOT",
          startDate: "2099-06-15",
        });
        expect(future.page.html).toContain('value="2099-06-15"');
        expect(future.page.html).toContain("Other business cost");

        await createServiceEvent(app, {
          name: "Annual insurance",
          startDate: "2020-01-10",
        });

        const list = await listRows(app, SERVICING_PATH);
        expect(list).toContainEqual([
          "Van MOT",
          formatDateLabel("2099-06-15"),
          "Other business cost",
          "0",
        ]);
        expect(list).toContainEqual([
          "Annual insurance",
          formatDateLabel("2020-01-10"),
          "Other business cost",
          "0",
        ]);

        const dashboard = (await app.get("/admin/")).html;
        expect(dashboard).toContain("Van MOT");
        expect(dashboard).toContain("Other business cost");
        expect(dashboard).not.toContain("Annual insurance");

        const invalidDate = await followed(
          app,
          await app.submit(SERVICING_NEW_PATH, {
            name: "Bad date",
            startDate: "not-a-date",
          }),
        );
        expect(invalidDate.html).toContain("Enter a valid start date.");
      });
    });

    describe("recording and editing other business costs in the ledger", () => {
      it("records, displays, filters, and edits an other business cost end to end", async () => {
        const app = await loggedInWithFeatures();
        const { id } = await createServiceEvent(app, {
          name: "Van repair",
          startDate: "2099-07-01",
        });

        const afterRecord = await recordCost(app, id, {
          amount: "25.00",
          memo: "Brake pads",
          targetListingId: "business_cost",
        });
        const statementHref = `${LEDGER_PATH}/business_cost/${id}`;
        expectIncludesAll(afterRecord.html, [
          "Service event cost of 25.00 recorded.",
          "Other business cost",
          `href="${statementHref}"`,
          "Brake pads",
        ]);

        const ledgerSimple = (await app.get(LEDGER_PATH)).html;
        expectIncludesAll(ledgerSimple, [
          "Service event cost added for",
          `href="${SERVICING_PATH}/${id}"`,
          "Van repair",
          "Service event costs",
          "−£25",
          "Net after service costs",
          `value="${LEDGER_PATH}?scope=business_cost"`,
          "Other business costs",
        ]);

        const ledgerDetailed = (await app.get(`${LEDGER_PATH}?view=dual`)).html;
        expectIncludesAll(ledgerDetailed, [
          `href="${SERVICING_PATH}/${id}"`,
          "Van repair",
          "£25",
        ]);

        const scopedLedger = (
          await app.get(`${LEDGER_PATH}?scope=business_cost`)
        ).html;
        expectIncludesAll(scopedLedger, [
          "Other business costs",
          "Van repair",
          "Service event costs",
          "−£25",
        ]);

        const statement = (await app.get(statementHref)).html;
        expectIncludesAll(statement, [
          "Van repair",
          "Total service event costs: £25",
          "£25",
        ]);

        const editAction = costEditAction(afterRecord, id);
        const afterIncrease = await followed(
          app,
          await app.submitPage(afterRecord, editAction, { amount: "40.00" }),
        );
        expect(afterIncrease.html).toContain("£40");

        const afterDecrease = await followed(
          app,
          await app.submitPage(afterIncrease, editAction, { amount: "15.00" }),
        );
        expect(afterDecrease.html).toContain("£15");

        const updatedLedger = (await app.get(LEDGER_PATH)).html;
        expectIncludesAll(updatedLedger, [
          "Service event cost reduced for",
          "−£15",
        ]);
        const updatedStatement = (await app.get(statementHref)).html;
        expect(updatedStatement).toContain("Total service event costs: £15");
      });

      it("keeps listing costs and other business costs separate on mixed events and allows linked transitions", async () => {
        const app = await loggedInWithFeatures();
        const api = await openApi(app);
        const listing = await addListing(api, {
          max_attendees: 3,
          max_quantity: 3,
          name: "Big Tent",
        });

        const { id } = await createServiceEvent(app, {
          name: "Site prep",
          [`quantity${listing.id}`]: "2",
          startDate: "2099-08-01",
        });

        await recordCost(app, id, {
          amount: "20.00",
          memo: "Tent patches",
          targetListingId: String(listing.id),
        });
        await recordCost(app, id, {
          amount: "10.00",
          memo: "Fuel",
          targetListingId: "business_cost",
        });

        const listingLedger = await app.get(
          `${LEDGER_PATH}?listing=${listing.id}`,
        );
        expect(listingLedger.html).toContain("−£20");
        expect(listingLedger.html).not.toContain("Site prep");

        const businessLedger = await app.get(
          `${LEDGER_PATH}?scope=business_cost`,
        );
        const businessTables =
          pageRoot(businessLedger).querySelectorAll("table");
        const transferTableText = businessTables[1]?.textContent ?? "";
        expect(businessLedger.html).toContain("−£10");
        expect(transferTableText).toContain("Site prep");
        expect(transferTableText).not.toContain("Big Tent");

        const allLedger = (await app.get(LEDGER_PATH)).html;
        expect(allLedger).toContain("−£30");

        const editPage = await app.get(`${SERVICING_PATH}/${id}`);
        const unlinked = await followed(
          app,
          await submitFormByButton(app, editPage, "Save service event", {
            name: "Site prep",
            [`quantity${listing.id}`]: "0",
            startDate: "2099-08-01",
          }),
        );
        expect(unlinked.html).toContain("Updated Site prep.");
        expect(await listRows(app, SERVICING_PATH)).toContainEqual([
          "Site prep",
          formatDateLabel("2099-08-01"),
          "Other business cost",
          "0",
        ]);

        await addBooking(api, listing, { name: "Alex", quantity: 2 });

        const relinked = await followed(
          app,
          await submitFormByButton(app, unlinked, "Save service event", {
            name: "Site prep",
            [`quantity${listing.id}`]: "1",
            startDate: "2099-08-01",
          }),
        );
        expect(relinked.html).toContain("Updated Site prep.");
        expect(await listRows(app, SERVICING_PATH)).toContainEqual([
          "Site prep",
          "",
          "Big Tent",
          "1",
        ]);
      });
    });

    describe("lifecycle, permissions, validation, and orphan protection", () => {
      it("duplicates an unlinked service event with its date and keeps ledger history after deletion", async () => {
        const app = await loggedInWithFeatures();
        const { id } = await createServiceEvent(app, {
          name: "Accountant fee",
          startDate: "2099-09-01",
        });
        await recordCost(app, id, {
          amount: "35.00",
          memo: "Quarterly return",
          targetListingId: "business_cost",
        });

        const duplicated = await app.submit(
          `${SERVICING_PATH}/${id}`,
          {},
          `${SERVICING_PATH}/${id}/duplicate`,
        );
        const copyId = eventIdFromLocation(redirectOf(duplicated));
        expect(copyId).not.toBe(id);
        expect((await app.get(`${SERVICING_PATH}/${copyId}`)).html).toContain(
          'value="2099-09-01"',
        );

        await followed(
          app,
          await app.submit(
            `${SERVICING_PATH}/${id}`,
            {},
            `${SERVICING_PATH}/${id}/delete`,
          ),
        );
        expect((await app.get(`${SERVICING_PATH}/${id}`)).status).toBe(404);

        const ledger = (await app.get(LEDGER_PATH)).html;
        expectIncludesAll(ledger, [`Service event #${id}`, "−£35"]);
        expect(ledger).not.toContain(`href="${SERVICING_PATH}/${id}"`);
      });

      it("hides ledger links from managers, rejects blank targets, and never purges unlinked service events as orphans", async () => {
        const app = await loggedInWithFeatures();
        const { id } = await createServiceEvent(app, {
          name: "Public liability",
          startDate: "2099-10-01",
        });
        await recordCost(app, id, {
          amount: "50.00",
          memo: "Policy",
          targetListingId: "business_cost",
        });

        const manager = createApp(inProcess, await createTestManagerSession());
        const managerView = (await manager.get(`${SERVICING_PATH}/${id}`)).html;
        expect(managerView).toContain("Other business cost");
        expect(managerView).not.toContain(`${LEDGER_PATH}/business_cost/${id}`);

        const costsTextOf = (page: Page): string =>
          pageRoot(page).querySelector("#servicing-costs")?.textContent ?? "";

        const blankTarget = await recordCost(app, id, {
          amount: "12.00",
          memo: "Missing target",
          targetListingId: "",
        });
        expect(blankTarget.html).toContain(
          "Enter a valid positive cost amount. Choose a listing or Other business cost.",
        );
        expect(costsTextOf(blankTarget)).not.toContain("Missing target");

        const invalidTarget = await recordCost(app, id, {
          amount: "12.00",
          memo: "Bad target",
          targetListingId: "not_a_target",
        });
        expect(costsTextOf(invalidTarget)).not.toContain("Bad target");

        const afterPurge = await followed(
          app,
          await app.submit(
            "/admin/privacy",
            { action: "purge", retention: "0" },
            "/admin/privacy/orphans",
          ),
        );
        expect(afterPurge.html).toContain("0");
        expect((await app.get(`${SERVICING_PATH}/${id}`)).status).toBe(200);
      });
    });
  },
);
