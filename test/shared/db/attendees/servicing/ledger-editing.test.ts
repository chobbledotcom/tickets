import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { costAccount } from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import { transfersByAccount } from "#accounting/queries.ts";
import { getServicingCosts } from "#db/attendees/service-cost-legs.ts";
import { formatCurrency } from "#shared/currency.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createServicingHold,
  editServiceCost,
  listingCostOf,
  recordServiceCost,
  renderAdminPage,
} from "#test-utils/servicing.ts";
import {
  editBoilerCostTo,
  recordBoilerCost,
  SERVICE_DATE,
  transfersOfKind,
} from "#test-utils/servicing-ledger.ts";
import { adminFormPost } from "#test-utils/session.ts";

describeWithEnv("servicing §22 - editing costs", { db: true }, () => {
  it("editing a cost posts a correcting adjustment, never mutates a row", async () => {
    const { afterRows, beforeRows, listing } = await editBoilerCostTo(6000);
    expect(afterRows).toBe(beforeRows + 1);
    expect(await listingCostOf(listing.id)).toBe(6000);
    const legs = await transfersByAccount(costAccount(listing.id));
    expect(legs.length).toBeGreaterThanOrEqual(2);
  });

  it("editing a cost to the same amount is a no-op", async () => {
    const { afterRows, beforeRows, listing } = await editBoilerCostTo(9000);
    expect(afterRows).toBe(beforeRows);
    expect(await listingCostOf(listing.id)).toBe(9000);
  });

  it("raising a cost posts a positive cost adjustment", async () => {
    const { id, listing } = await editBoilerCostTo(12000);
    expect(await listingCostOf(listing.id)).toBe(12000);
    const legs = await transfersByAccount(costAccount(listing.id));
    expect(legs.map((leg) => leg.amount).toSorted()).toEqual([3000, 9000]);
    const costs = await getServicingCosts(id);
    expect(costs[0]!.amount).toBe(12000);
  });

  it("editing a prior cost-reduction leg resolves the listing from the destination account", async () => {
    const { listing } = await editBoilerCostTo(6000);
    const reduction = (await transfersOfKind(KIND.serviceCost)).find(
      (leg) => leg.destination.type === "cost",
    );
    if (!reduction) throw new Error("missing cost reduction leg");

    await editServiceCost(reduction.id, { amount: 1000 });

    expect(await listingCostOf(listing.id)).toBe(4000);
  });

  it("the service-cost edit route posts a correcting delta for that event", async () => {
    const { id, listing } = await createServicingHold();
    const costId = await recordBoilerCost(id, listing.id);
    const { response } = await adminFormPost(
      `/admin/servicing/${id}/cost/${costId}`,
      {
        amount: "60.00",
      },
    );
    assertStringIncludes(
      response.headers.get("location") ?? "",
      `/admin/servicing/${id}`,
    );
    expect(await listingCostOf(listing.id)).toBe(6000);
  });

  it("editing a recorded cost updates the listed amount", async () => {
    const { id, listing } = await createServicingHold();
    const costId = await recordServiceCost({
      amount: 9000,
      listingId: listing.id,
      memo: "Boiler part",
      occurredAt: SERVICE_DATE,
      servicingId: id,
    });
    await editServiceCost(costId, { amount: 6000 }, id);
    const costs = await getServicingCosts(id);
    expect(costs).toHaveLength(1);
    expect(costs[0]!.amount).toBe(6000);
    expect(costs[0]!.id).toBe(costId);
    expect(costs[0]!.memo).toBe("Boiler part");
    const body = await renderAdminPage(`/admin/servicing/${id}`);
    assertStringIncludes(body, formatCurrency(6000));
    assert(!body.includes(formatCurrency(9000)));
  });

  it("a second sequential edit uses the current adjusted amount, not the original", async () => {
    const { listing } = await editBoilerCostTo(6000, 5000);
    expect(await listingCostOf(listing.id)).toBe(5000);
  });

  it("a sequential edit after an increase accumulates the positive adjustment leg correctly", async () => {
    const { listing } = await editBoilerCostTo(12000, 10000);
    expect(await listingCostOf(listing.id)).toBe(10000);
  });

  it("editing back to a previously-used target amount after an intermediate edit applies the correct delta", async () => {
    const { listing } = await editBoilerCostTo(6000, 7000, 6000);
    expect(await listingCostOf(listing.id)).toBe(6000);
  });

  it("an operator memo matching the old internal adjustment pattern is not misidentified as an adjustment", async () => {
    const { id, listing } = await createServicingHold();
    const costId = await recordServiceCost({
      amount: 9000,
      listingId: listing.id,
      memo: `edit service cost ${id}`,
      occurredAt: SERVICE_DATE,
      servicingId: id,
    });
    await editServiceCost(costId, { amount: 6000 });
    expect(await listingCostOf(listing.id)).toBe(6000);
    const costs = await getServicingCosts(id);
    expect(costs[0]!.amount).toBe(6000);
  });

  it("recording an other business cost for a missing servicing event rejects", async () => {
    await expect(
      recordServiceCost({
        amount: 2500,
        listingId: null,
        memo: "Ghost cost",
        occurredAt: SERVICE_DATE,
        servicingId: 999_999,
      }),
    ).rejects.toThrow("servicing event not found");
  });

  it("editing another service event's other business cost rejects", async () => {
    const first = await createServicingHold({ name: "First Service" });
    const second = await createServicingHold({ name: "Second Service" });
    const costId = await recordServiceCost({
      amount: 2500,
      listingId: null,
      memo: "Van MOT",
      occurredAt: SERVICE_DATE,
      servicingId: first.id,
    });
    await expect(
      editServiceCost(costId, { amount: 3000 }, second.id),
    ).rejects.toThrow("service cost does not belong to this service event");
  });
});
