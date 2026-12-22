import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { costAccount } from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import { transfersByAccount } from "#accounting/queries.ts";
import { getServicingCosts } from "#db/attendees/service-cost-legs.ts";
import { sortedNumbers } from "#fp";
import { formatCurrency } from "#shared/currency.ts";
import { checkAdminPage } from "#test/blackbox/admin-reads/shop.ts";
import { loggedIn } from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createServicingHold,
  editServiceCost,
  listingCostOf,
  recordServiceCost,
} from "#test-utils/servicing.ts";
import {
  recordBoilerCost,
  SERVICE_DATE,
  transfersOfKind,
} from "#test-utils/servicing-ledger.ts";
import { adminFormPost } from "#test-utils/session.ts";

const editBoilerCostTo = async (...amounts: number[]) => {
  const fixture = await createServicingHold();
  const costId = await recordBoilerCost(fixture.id, fixture.listing.id);
  const beforeRows = (await transfersOfKind(KIND.serviceCost)).length;
  for (const amount of amounts) {
    const [cost] = await getServicingCosts(fixture.id);
    if (!cost) throw new Error("Missing boiler cost");
    await editServiceCost(
      costId,
      { amount, revision: cost.revision },
      fixture.id,
    );
  }
  const afterRows = (await transfersOfKind(KIND.serviceCost)).length;
  return { ...fixture, afterRows, beforeRows, costId };
};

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
    const { id, listing } = await editBoilerCostTo(19000);
    expect(await listingCostOf(listing.id)).toBe(19000);
    const legs = await transfersByAccount(costAccount(listing.id));
    expect(legs).toHaveLength(2);
    expect(sortedNumbers(legs.map((leg) => leg.amount))).toEqual([9000, 10000]);
    const costs = await getServicingCosts(id);
    expect(costs[0]!.amount).toBe(19000);
  });

  it("a correction cannot be edited as an original cost", async () => {
    const { id, listing } = await editBoilerCostTo(6000);
    const reduction = (await transfersOfKind(KIND.serviceCost)).find(
      (leg) => leg.destination.type === "cost",
    );
    if (!reduction) throw new Error("missing cost reduction leg");

    expect(
      await editServiceCost(
        reduction.id,
        { amount: 1000, revision: reduction.id },
        id,
      ),
    ).toEqual({ kind: "not_found" });
    expect(await listingCostOf(listing.id)).toBe(6000);
  });

  it("the service-cost edit route posts a correcting delta for that event", async () => {
    const { id, listing } = await createServicingHold();
    const costId = await recordBoilerCost(id, listing.id);
    const { response } = await adminFormPost(
      `/admin/servicing/${id}/cost/${costId}`,
      {
        amount: "60.00",
        costRevision: String(costId),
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
    const { id: costId } = await recordServiceCost({
      amount: 9000,
      listingId: listing.id,
      memo: "Boiler part",
      occurredAt: SERVICE_DATE,
      servicingId: id,
    });
    await editServiceCost(costId, { amount: 6000, revision: costId }, id);
    const costs = await getServicingCosts(id);
    expect(costs).toHaveLength(1);
    expect(costs[0]!.amount).toBe(6000);
    expect(costs[0]!.id).toBe(costId);
    expect(costs[0]!.memo).toBe("Boiler part");
    const body = await checkAdminPage(await loggedIn())(
      `/admin/servicing/${id}`,
      2,
      listing.name,
      "Boiler part",
      formatCurrency(6000),
      `/admin/servicing/${id}/cost/${costId}`,
    );
    expect(body).not.toContain(formatCurrency(9000));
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
    const { id: costId } = await recordServiceCost({
      amount: 9000,
      listingId: listing.id,
      memo: `edit service cost ${id}`,
      occurredAt: SERVICE_DATE,
      servicingId: id,
    });
    await editServiceCost(costId, { amount: 6000, revision: costId }, id);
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
    const { id: costId } = await recordServiceCost({
      amount: 2500,
      listingId: null,
      memo: "Van MOT",
      occurredAt: SERVICE_DATE,
      servicingId: first.id,
    });
    expect(
      await editServiceCost(
        costId,
        { amount: 3000, revision: costId },
        second.id,
      ),
    ).toEqual({ kind: "not_found" });
  });

  it("keeps the newest revision after the amount returns and replays the reversed cost at zero", async () => {
    const { id } = await createServicingHold();
    const input = {
      amount: 25,
      listingId: null,
      memo: "Travel",
      occurredAt: SERVICE_DATE,
      reference: `travel-${id}`,
      servicingId: id,
    };
    const first = await recordServiceCost(input);
    const change = (revision: number, amount: number) =>
      editServiceCost(first.id, { amount, revision }, id);
    const save = async (revision: number, amount: number) => {
      expect(await change(revision, amount)).toEqual({ kind: "saved" });
      const [cost] = await getServicingCosts(id);
      if (!cost) throw new Error("The travel cost is absent.");
      expect(cost.amount).toBe(amount);
      expect(cost.revision).toBeGreaterThan(revision);
      return cost.revision;
    };
    const increased = await save(first.id, 40);
    const restored = await save(increased, 25);
    expect(await change(first.id, 40)).toEqual({ amount: 25, kind: "stale" });
    expect(await change(first.id, 25)).toEqual({ kind: "saved" });
    const { response } = await adminFormPost(
      `/admin/servicing/${id}/cost/${first.id}/reverse`,
      { costRevision: String(restored) },
    );
    expect(response.status).toBe(302);
    response.body?.cancel();
    const closed = await transfersOfKind(KIND.serviceCost);
    expect(closed).toHaveLength(4);
    const reversed = Math.max(...closed.map((leg) => leg.id));
    expect(reversed).toBeGreaterThan(restored);
    expect(await getServicingCosts(id)).toMatchObject([
      { amount: 0, id: first.id, revision: reversed },
    ]);
    for (const revision of [restored, reversed]) {
      expect(await change(revision, 25)).toEqual({ kind: "reversed" });
    }
    const retry = { ...input, occurredAt: "2027-01-01T00:00:00.000Z" };
    expect(await recordServiceCost(retry)).toEqual({
      amount: 0,
      id: first.id,
      kind: "replayed",
      occurredAt: SERVICE_DATE,
    });
    expect(await transfersOfKind(KIND.serviceCost)).toEqual(closed);
  });

  it("serialises two different corrections from one revision", async () => {
    const { id, listing } = await createServicingHold();
    const costId = await recordBoilerCost(id, listing.id);
    const results = await Promise.all(
      [4000, 5000].map((amount) =>
        editServiceCost(costId, { amount, revision: costId }, id),
      ),
    );
    const total = await listingCostOf(listing.id);
    expect([4000, 5000]).toContain(total);
    expect(results).toEqual([
      total === 4000 ? { kind: "saved" } : { amount: 5000, kind: "stale" },
      total === 5000 ? { kind: "saved" } : { amount: 4000, kind: "stale" },
    ]);
    expect(await transfersOfKind(KIND.serviceCost)).toHaveLength(2);
  });

  it("reverse route 404s for a missing cost and refuses a stale revision", async () => {
    const { id, listing } = await createServicingHold();
    const costId = await recordBoilerCost(id, listing.id);
    const missing = await adminFormPost(
      `/admin/servicing/${id}/cost/999999/reverse`,
      { costRevision: "1" },
    );
    expect(missing.response.status).toBe(404);
    missing.response.body?.cancel();

    await editServiceCost(costId, { amount: 6000, revision: costId }, id);
    const stale = await adminFormPost(
      `/admin/servicing/${id}/cost/${costId}/reverse`,
      { costRevision: String(costId) },
    );
    expect(stale.response.status).toBe(302);
    expect(stale.response.headers.get("location")).toContain(`#cost-${costId}`);
    stale.response.body?.cancel();
    expect(await listingCostOf(listing.id)).toBe(6000);
  });
});
