/**
 * Unlinked service events for other business costs: operators create service
 * events without linking a listing, record and edit "Other business cost"
 * entries, see them in the ledger and its dedicated filter and statement,
 * transition between linked and unlinked holds, and never lose them to orphan
 * cleanup.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { formatDateLabel } from "#shared/dates/labels.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { requireValue } from "#shared/required-value.ts";
import { createApp, inProcess, type Page } from "#test/blackbox/driver.ts";
import { listRows } from "#test/blackbox/record-pages.ts";
import {
  addBooking,
  addListing,
  loggedInWithFeatures,
  openApi,
} from "#test/blackbox/seed.ts";
import {
  followed,
  idFromRedirect,
  READ_ONLY_ENV,
} from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { createTestManagerSession } from "#test-utils/session.ts";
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
        const refused = await recordCost(app, future.id, { amount: "0" });
        expect(refused.status).toBe(422);
        expect(refused.html).toContain("Enter a valid positive cost amount.");
        expect(refused.html).not.toContain(
          "Choose a listing or Other business cost.",
        );

        await createServiceEvent(app, {
          name: "Annual insurance",
          startDate: "2020-01-10",
        });

        const list = await listRows(app, SERVICING_PATH);
        expect(list).toContainEqual([
          "Van MOT",
          formatDateLabel("2099-06-15"),
          "No places held",
          "0",
        ]);
        expect(list).toContainEqual([
          "Annual insurance",
          formatDateLabel("2020-01-10"),
          "No places held",
          "0",
        ]);

        const dashboard = (await app.get("/admin/")).html;
        expect(dashboard).toContain("Van MOT");
        expect(dashboard).toContain("No places held");
        expect(dashboard).not.toContain("Annual insurance");

        const invalidDate = await app.submit(SERVICING_NEW_PATH, {
          name: "Bad date",
          startDate: "not-a-date",
        });
        expect(invalidDate.status).toBe(422);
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
          "Recorded £25 against Other business cost for Wednesday 1 July 2099.",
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

        using _env = withEnv(READ_ONLY_ENV);
        const locked = (await app.get(LEDGER_PATH)).html;
        expect(locked).toContain("Van repair");
        expect(locked).not.toContain(`href="${SERVICING_PATH}/${id}"`);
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
          "No places held",
          "0",
        ]);

        const corrected = await followed(
          app,
          await app.submitPage(unlinked, costEditAction(unlinked, id), {
            amount: "17",
          }),
        );
        expect(corrected.html).toContain("Service event cost updated.");
        expect(
          (await app.get(`${LEDGER_PATH}?listing=${listing.id}`)).html,
        ).toContain("−£17");
        expect(
          (await app.get(`${LEDGER_PATH}?scope=business_cost`)).html,
        ).toContain("−£10");

        await addBooking(api, listing, { name: "Alex", quantity: 2 });

        const relinked = await followed(
          app,
          await submitFormByButton(app, corrected, "Save service event", {
            name: "Site prep",
            [`quantity${listing.id}`]: "1",
            startDate: "2099-08-01",
          }),
        );
        expect(relinked.html).toContain("Updated Site prep.");
        expect(await listRows(app, SERVICING_PATH)).toContainEqual([
          "Site prep",
          formatDateLabel("2099-08-01"),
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
        const copyId = idFromRedirect(duplicated, SERVICING_PATH);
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

        const recordedNotes = (page: Page): string[] => {
          expect(page.status).toBe(422);
          const table = requireValue(
            pageRoot(page).querySelector("#servicing-costs tbody"),
            "Missing recorded costs",
          );
          return [...table.querySelectorAll("tr td:nth-child(4)")].map((note) =>
            note.textContent.trim(),
          );
        };

        const blankTarget = await recordCost(app, id, {
          amount: "12.00",
          memo: "Missing target",
          targetListingId: "",
        });
        expect(blankTarget.html).toContain(
          "Enter a valid positive cost amount. Choose a listing or Other business cost.",
        );
        expect(recordedNotes(blankTarget)).toEqual(["Policy"]);

        const invalidTarget = await recordCost(app, id, {
          amount: "12.00",
          memo: "Bad target",
          targetListingId: "not_a_target",
        });
        expect(recordedNotes(invalidTarget)).toEqual(["Policy"]);

        const tooLongMemo = await recordCost(app, id, {
          amount: "12.00",
          memo: "a".repeat(MAX_INPUT_LENGTH + 1),
          targetListingId: "other",
        });
        expect(tooLongMemo.status).toBe(422);
        expect(tooLongMemo.html).toContain(`${MAX_INPUT_LENGTH}`);
        expect(recordedNotes(tooLongMemo)).toEqual(["Policy"]);

        const afterPurge = await followed(
          app,
          await app.submit(
            "/admin/privacy",
            { action: "purge", retention: "0" },
            "/admin/privacy/orphans",
          ),
        );
        expect(afterPurge.html).toContain(
          "No orphaned records were old enough to delete.",
        );
        const survived = await app.get(`${SERVICING_PATH}/${id}`);
        expect(survived.status).toBe(200);
        expectIncludesAll(survived.html, ["Public liability", "Policy", "£50"]);
      });
    });
  },
);
