import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { revenueAccount } from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import { listingMoneyTotalsPart } from "#accounting/listing-money-totals.ts";
import { allTransfers, visibleTransfersPart } from "#accounting/queries.ts";
import { emptyRange } from "#accounting/range.ts";
import { formatCurrency } from "#shared/currency/index.ts";
import { account } from "#shared/ledger/account.ts";
import { accountBalance } from "#test-utils/account-balance.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendeeDirect } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import {
  createDatedServicingScenario,
  createServicingHold,
  expectCostAfterRecording,
  listingCostOf,
  renderAdminPage,
} from "#test-utils/servicing.ts";
import {
  listingProfitOf,
  postCustomerSale,
  recordBoilerCost,
  SERVICE_DATE,
  transfersOfKind,
} from "#test-utils/servicing-ledger.ts";
import { adminFormPost } from "#test-utils/session.ts";
import { withSetting } from "#test-utils/settings.ts";

describeWithEnv(
  "servicing §22 - cost recording and listing profit",
  { db: true },
  () => {
    /** The listing's money after its costs: gross income, the revenue balance,
     *  the cost total, and the profit left once costs are subtracted. */
    const expectListingMoney = async (
      listingId: number,
      money: { cost: number; income: number; net: number; profit: number },
    ): Promise<void> => {
      const breakdown = await readTestPart(
        listingMoneyTotalsPart(emptyRange, [listingId]),
      );
      expect(breakdown.recognisedIncome).toBe(money.income);
      expect(breakdown.netBalance).toBe(money.net);
      expect(await listingCostOf(listingId)).toBe(money.cost);
      expect(await listingProfitOf(listingId)).toBe(money.profit);
    };

    it("creating a servicing event posts no sale, payment, or fee legs (never a sale)", async () => {
      const { listing } = await createServicingHold();
      const kinds = (await allTransfers()).map((transfer) => transfer.kind);
      assert(!kinds.includes("sale"));
      assert(!kinds.includes("payment"));
      assert(!kinds.includes("fee"));
      expect(await accountBalance(revenueAccount(listing.id))).toBe(0);
    });

    it("recording a cost posts one cost:L -> world leg, kind='service_cost', dated at the service date", async () => {
      const { id, listing } = await createServicingHold();
      await recordBoilerCost(id, listing.id);
      const costLegs = await transfersOfKind(KIND.serviceCost);
      expect(costLegs.length).toBe(1);
      const leg = costLegs[0]!;
      expect(leg.source).toEqual(account("cost", listing.id));
      expect(leg.destination).toEqual(account("external", "world"));
      expect(leg.amount).toBe(9000);
      expect(leg.occurredAt).toBe(SERVICE_DATE);
    });

    it("cost(L) sums cost legs and is zero when there are none", async () => {
      const { id, listing } = await createServicingHold();
      expect(await listingCostOf(listing.id)).toBe(0);
      await expectCostAfterRecording(id, listing.id, 9000, 9000);
    });

    it("profit(L) = income(L) - cost(L) (gross income preserved)", async () => {
      const { listing } = await createServicingHold();
      await postCustomerSale(listing.id);
      const { id } = await createServicingHold({ listing: { name: "L" } });
      await expectCostAfterRecording(id, listing.id, 9000, 9000);
      expect(await accountBalance(revenueAccount(listing.id))).toBe(20000);
      await expectListingMoney(listing.id, {
        cost: 9000,
        income: 20000,
        net: 20000,
        profit: 11000,
      });
    });

    it("listing row profit stays gross after a refund", async () => {
      const { postAttendeeRefund } = await import("#test-utils/ledger.ts");
      const listing = await createTestListing({ maxAttendees: 10, name: "L" });
      const { attendee } = await createTestAttendeeDirect(
        listing.id,
        "Customer",
        "c@example.com",
      );
      await postAttendeeRefund({
        attendeeId: attendee.id,
        gross: 20000,
        listingId: listing.id,
      });
      const { id } = await createServicingHold({ listing: { name: "L" } });
      await recordBoilerCost(id, listing.id);

      const { getListingWithCount, invalidateListingsCache } = await import(
        "#db/listings/records.ts"
      );
      invalidateListingsCache();
      const row = await getListingWithCount(listing.id);

      await expectListingMoney(listing.id, {
        cost: 9000,
        income: 20000,
        net: 0,
        profit: 11000,
      });
      expect(row?.profit).toBe(11000);
    });

    it("listing detail surfaces service costs and profit", async () => {
      const { listing } = await createServicingHold();
      await postCustomerSale(listing.id);
      const { id } = await createServicingHold({ listing: { name: "L" } });
      await recordBoilerCost(id, listing.id);

      const html = await renderAdminPage(`/admin/listing/${listing.id}`);

      expectIncludesAll(html, [
        "Service event costs",
        formatCurrency(9000),
        "Profit before refunds",
        formatCurrency(11000),
      ]);
    });

    it("the cost route dates the cost leg to the service event date, not the submit time", async () => {
      const { id, listing } = await createDatedServicingScenario();
      await withSetting({ timezone: "Europe/London" }, () =>
        adminFormPost(`/admin/servicing/${id}`, {
          amount: "90.00",
          memo: "Boiler part",
          targetListingId: String(listing.id),
        }),
      );
      const legs = await transfersOfKind(KIND.serviceCost);
      expect(legs.length).toBe(1);
      // Midnight in London falls on the previous UTC day in July.
      expect(legs[0]?.occurredAt).toBe("2026-06-30T23:00:00.000Z");
    });

    it("service_cost legs appear in the listing-filtered visible ledger", async () => {
      const { id, listing } = await createServicingHold();
      await recordBoilerCost(id, listing.id);
      await createTestListing({ maxAttendees: 10, name: "Other listing" });
      const other = await createServicingHold({
        listing: { name: "Other listing" },
        name: "Other service",
      });
      await recordBoilerCost(other.id, other.listing.id);

      const legs = await readTestPart(
        visibleTransfersPart(
          emptyRange,
          { ids: [listing.id], kind: "listings" },
          100,
        ),
      );
      expect(legs).toHaveLength(1);
      expect(legs[0]?.kind).toBe(KIND.serviceCost);
      expect(legs[0]?.source).toEqual(account("cost", listing.id));
    });
  },
);
