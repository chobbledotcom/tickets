import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { costAccount } from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import { transfersByAccount } from "#accounting/queries.ts";
import { queryAll } from "#db/client.ts";
import { deleteListing } from "#db/listings/delete.ts";
import { sql, sqlLiteral } from "#db/sql.ts";
import { getServicingCosts } from "#features/servicing/cost-legs.ts";
import { formatCurrency } from "#shared/currency/index.ts";
import { checkAdminPage } from "#test/blackbox/admin-reads/shop.ts";
import { loggedIn } from "#test/blackbox/settings.ts";
import { awaitTestRequest } from "#test-utils/app-request.ts";
import {
  expectIncludesAll,
  tableRowContaining,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { queryPlanOfSent } from "#test-utils/db-helpers/subscriptions.ts";
import {
  createServicingHold,
  deleteServicingEvent,
  listingCostOf,
  recordServiceCost,
  renderAdminPage,
} from "#test-utils/servicing.ts";
import {
  recordBoilerCost,
  SERVICE_DATE,
} from "#test-utils/servicing-ledger.ts";
import {
  adminFormPost,
  createTestManagerSession,
} from "#test-utils/session.ts";

describeWithEnv("servicing §22 - cost history and pages", { db: true }, () => {
  it("the servicing edit route records a cost from the cost form", async () => {
    const { id, listing } = await createServicingHold();
    const { response } = await adminFormPost(`/admin/servicing/${id}`, {
      amount: "90.00",
      memo: "Boiler part",
      targetListingId: String(listing.id),
    });
    assertStringIncludes(
      response.headers.get("location") ?? "",
      `/admin/servicing/${id}`,
    );
    expect(await listingCostOf(listing.id)).toBe(9000);
  });

  it("deleting a servicing event leaves its cost legs as append-only history", async () => {
    const { id, listing } = await createServicingHold();
    await recordBoilerCost(id, listing.id);
    expect(await listingCostOf(listing.id)).toBe(9000);
    await deleteServicingEvent(id);
    const legs = await transfersByAccount(costAccount(listing.id));
    expect(legs.length).toBe(1);
    expect(legs[0]!.amount).toBe(9000);
  });

  it("the servicing edit page lists recorded costs with amount, listing, memo, and edit controls", async () => {
    const { id, listing } = await createServicingHold();
    await recordServiceCost({
      amount: 9000,
      listingId: listing.id,
      memo: "Boiler part",
      occurredAt: SERVICE_DATE,
      servicingId: id,
    });
    const body = await renderAdminPage(`/admin/servicing/${id}`);
    expectIncludesAll(body, [
      "Service event costs",
      formatCurrency(9000),
      "Boiler part",
      listing.name,
      "Money out",
      `href="/admin/ledger?listing=${listing.id}"`,
      "View money changes",
      `/admin/servicing/${id}/cost/`,
    ]);
  });

  it("keeps listing costs separate from the event's other business costs", async () => {
    const { id, listing } = await createServicingHold();
    const check = checkAdminPage(await loggedIn());
    const path = `/admin/servicing/${id}`;
    const empty = await check(path, 2, listing.name);
    expect(empty).not.toContain(`${path}/cost/`);
    const part = await recordBoilerCost(id, listing.id);
    const travel = await recordServiceCost({
      amount: 1234,
      listingId: null,
      memo: "Return train",
      occurredAt: SERVICE_DATE,
      servicingId: id,
    });
    const page = await check(path, 2, "Service event costs");
    expectIncludesAll(tableRowContaining(page, `${path}/cost/${part}"`), [
      "Boiler part",
      listing.name,
      formatCurrency(9000),
    ]);
    expectIncludesAll(tableRowContaining(page, `${path}/cost/${travel.id}"`), [
      "Return train",
      "Other business cost",
      formatCurrency(1234),
    ]);
  });

  it("looks up both sides of cost transfers by account even for an empty event", async () => {
    const { id } = await createServicingHold();
    const plan = await queryPlanOfSent("cost_account", () =>
      getServicingCosts(id),
    );
    expectIncludesAll(plan, ["idx_transfers_source", "idx_transfers_dest"]);
    expect(plan).not.toMatch(/SCAN transfers\b/);
  });

  it("shows managers the outgoing without a forbidden ledger link", async () => {
    const { id, listing } = await createServicingHold();
    await recordBoilerCost(id, listing.id);
    const response = await awaitTestRequest(`/admin/servicing/${id}`, {
      cookie: await createTestManagerSession(),
    });
    const body = await response.text();
    assertStringIncludes(body, listing.name);
    assert(!body.includes(`/admin/ledger?listing=${listing.id}`));
    assert(!body.includes("View money changes"));
  });

  it("links a deleted listing to its cost statement for the owner only", async () => {
    const { id, listing } = await createServicingHold();
    await recordBoilerCost(id, listing.id);
    await deleteListing(listing.id);

    const body = await renderAdminPage(`/admin/servicing/${id}`);

    const path = `/admin/ledger/cost/${listing.id}`;
    assertStringIncludes(body, `href="${path}">View money changes</a>`);
    assert(!body.includes(`/admin/ledger?listing=${listing.id}`));
    expectIncludesAll(await renderAdminPage(path), [
      `Listing #${listing.id}`,
      formatCurrency(9000),
    ]);
    const manager = await awaitTestRequest(`/admin/servicing/${id}`, {
      cookie: await createTestManagerSession(),
    });
    const text = await manager.text();
    assertStringIncludes(text, "Deleted listing");
    assert(!text.includes(path));
  });

  it("getServicingCosts returns records in (occurred_at, transfer_id) order with each memo on its own row", async () => {
    const { id, listing } = await createServicingHold();
    for (const { amount, day, memo } of [
      { amount: 1200, day: "2026-07-02", memo: "later" },
      { amount: 1000, day: "2026-07-01", memo: "first" },
      { amount: 1100, day: "2026-07-01", memo: "second" },
    ]) {
      await recordServiceCost({
        amount,
        listingId: listing.id,
        memo,
        occurredAt: `${day}T00:00:00.000Z`,
        servicingId: id,
      });
    }
    const costs = await getServicingCosts(id);
    expect(costs.map((cost) => cost.date.slice(0, 10))).toEqual([
      "2026-07-01",
      "2026-07-01",
      "2026-07-02",
    ]);
    expect(costs.map((cost) => cost.memo)).toEqual([
      "first",
      "second",
      "later",
    ]);
  });

  it("cost memos are stored encrypted, never plaintext PII in transfers", async () => {
    const { id, listing } = await createServicingHold();
    await recordServiceCost({
      amount: 9000,
      listingId: listing.id,
      memo: "Plumber Dave 07700 900000",
      occurredAt: SERVICE_DATE,
      servicingId: id,
    });
    const rows = await queryAll<{ memo: string | null }>(
      sql`SELECT memo FROM transfers WHERE kind = ${sqlLiteral(KIND.serviceCost)}`,
    );
    expect(rows).toHaveLength(1);
    const memo = rows[0]?.memo;
    if (memo === null || memo === undefined)
      throw new Error("Missing stored memo");
    assert(!memo.includes("Plumber Dave"));
    assert(!memo.includes("07700 900000"));
    assert(!memo.includes("Plumber Dave 07700 900000"));
  });
});
