import { assertExists } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { KIND } from "#accounting/kinds.ts";
import { getServicingCosts } from "#db/attendees/service-cost-legs.ts";
import {
  COST_REPLAY_MISMATCH,
  CostReplayMismatchError,
  costReferenceParts,
} from "#db/attendees/servicing-rules.ts";
import { makeCounter } from "#shared/counter.ts";
import {
  expectFlashSuccess,
  parseFlashCookie,
} from "#test-utils/assertions/redirect.ts";
import { expectFormErrorPage } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  aroundDbRead,
  failDbTransactions,
} from "#test-utils/db-helpers/row-check.ts";
import {
  createServicingHold,
  deleteServicingEvent,
  expectRejects,
  listingCostOf,
  recordServiceCost,
} from "#test-utils/servicing.ts";
import { SERVICE_DATE, transfersOfKind } from "#test-utils/servicing-ledger.ts";
import { adminFormPost } from "#test-utils/session.ts";

const costForHold = async () => {
  const { id, listing } = await createServicingHold();
  return {
    amount: 9000,
    listingId: listing.id,
    memo: "Boiler part",
    occurredAt: SERVICE_DATE,
    reference: `cost-${id}-${listing.id}`,
    servicingId: id,
  };
};

const withConcurrentCostReads = async <T>(submit: () => Promise<T>) => {
  // Let both requests finish any read outside the write lock before either posts.
  const reads = makeCounter(1);
  const bothRead = Promise.withResolvers<void>();
  using _overlap = aroundDbRead(
    (sql) => sql.includes("service_costs"),
    async (read) => {
      const result = await read();
      if (reads.next() === 2) bothRead.resolve();
      await bothRead.promise;
      return result;
    },
  );
  return await submit();
};

const submitTogether = async (
  retry: { memo: string } | { occurredAt: string },
) => {
  const cost = await costForHold();
  const results = await withConcurrentCostReads(() =>
    Promise.allSettled([
      recordServiceCost(cost),
      recordServiceCost({ ...cost, ...retry }),
    ]),
  );
  const costs = await getServicingCosts(cost.servicingId);
  expect(costs).toHaveLength(1);
  const [saved] = costs;
  assertExists(saved);
  expect(await listingCostOf(cost.listingId)).toBe(cost.amount);
  return { cost, results, saved };
};

describeWithEnv("servicing §22 - cost idempotency", { db: true }, () => {
  it("posting a cost is idempotent (same deterministic reference adds no second leg)", async () => {
    const cost = await costForHold();
    const first = await recordServiceCost(cost);
    expect(first.kind).toBe("recorded");
    expect(await recordServiceCost(cost)).toEqual({
      ...first,
      kind: "replayed",
    });
    expect((await transfersOfKind(KIND.serviceCost)).length).toBe(1);
    expect(await listingCostOf(cost.listingId)).toBe(9000);
  });

  it("rejects the other note when two costs share a key, date and amount", async () => {
    const retry = { memo: "Boiler labour" };
    const { cost, results, saved } = await submitTogether(retry);
    const notes = [cost.memo, retry.memo];
    expect(notes).toContain(saved.memo);
    expect(results).toEqual(
      notes.map((memo) =>
        memo === saved.memo
          ? {
              status: "fulfilled",
              value: {
                amount: saved.amount,
                id: saved.id,
                kind: "recorded",
                occurredAt: saved.date,
              },
            }
          : {
              reason: new CostReplayMismatchError(COST_REPLAY_MISMATCH),
              status: "rejected",
            },
      ),
    );
  });

  it("returns the same cost id for concurrent retries of an undated event at different times", async () => {
    const occurredAt = "2026-07-01T00:00:01.000Z";
    const { cost, results, saved } = await submitTogether({ occurredAt });
    const receipt = {
      amount: saved.amount,
      id: saved.id,
      occurredAt: saved.date,
    };
    expect(results).toHaveLength(2);
    for (const kind of ["recorded", "replayed"]) {
      expect(results).toContainEqual({
        status: "fulfilled",
        value: { ...receipt, kind },
      });
    }
    expect([cost.occurredAt, occurredAt]).toContain(saved.date);
  });

  it("a double-submit of the cost form records once and reports a clean success (idempotency key)", async () => {
    const { id, listing } = await createServicingHold();
    const postCost = async (idempotencyKey: string) =>
      (
        await adminFormPost(`/admin/servicing/${id}`, {
          amount: "90.00",
          costIdempotencyKey: idempotencyKey,
          memo: "Boiler part",
          targetListingId: String(listing.id),
        })
      ).response;
    const key = "idem-double-submit";
    await postCost(key);
    const retried = await postCost(key);
    expect(retried.status).toBe(302);
    expect(parseFlashCookie(retried).error).toBe(undefined);
    expectFlashSuccess(retried);
    expect((await transfersOfKind(KIND.serviceCost)).length).toBe(1);
    expect(await listingCostOf(listing.id)).toBe(9000);
    await postCost("idem-double-submit-2");
    expect((await transfersOfKind(KIND.serviceCost)).length).toBe(2);
    expect(await listingCostOf(listing.id)).toBe(18000);
  });

  it("reusing an idempotency key with a changed amount errors, never a silent false success", async () => {
    const { id, listing } = await createServicingHold();
    const key = "idem-changed-amount";
    const postCost = async (amount: string) =>
      (
        await adminFormPost(`/admin/servicing/${id}`, {
          amount,
          costIdempotencyKey: key,
          memo: "Boiler part",
          targetListingId: String(listing.id),
        })
      ).response;
    await postCost("90.00");
    const changed = await postCost("50.00");
    expect((await transfersOfKind(KIND.serviceCost)).length).toBe(1);
    expect(await listingCostOf(listing.id)).toBe(9000);
    await expectFormErrorPage(changed, COST_REPLAY_MISMATCH, 422);
    const costs = await getServicingCosts(id);
    expect(costs.map((cost) => cost.amount)).toEqual([9000]);
  });

  it("reusing an idempotency key with only the memo changed does not silently keep the old memo", async () => {
    const { id, listing } = await createServicingHold();
    const key = "idem-changed-memo";
    const postCost = async (memo: string) =>
      (
        await adminFormPost(`/admin/servicing/${id}`, {
          amount: "90.00",
          costIdempotencyKey: key,
          memo,
          targetListingId: String(listing.id),
        })
      ).response;
    await postCost("Original memo");
    const changed = await postCost("Edited memo");
    await expectFormErrorPage(changed, COST_REPLAY_MISMATCH, 422);
    const costs = await getServicingCosts(id);
    expect(costs).toHaveLength(1);
    expect(costs[0]!.memo).toBe("Original memo");
  });

  it("recordServiceCost throws COST_REPLAY_MISMATCH when a stored reference's payload changed", async () => {
    const cost = await costForHold();
    await recordServiceCost(cost);
    const other = await createServicingHold();
    for (const change of [
      { amount: 5000 },
      { listingId: null },
      { servicingId: other.id },
    ]) {
      await expectRejects(
        recordServiceCost({ ...cost, ...change }),
        COST_REPLAY_MISMATCH,
      );
    }
    expect((await transfersOfKind(KIND.serviceCost)).length).toBe(1);
    expect(await listingCostOf(cost.listingId)).toBe(9000);
  });

  it("rejects reusing a cost reference after the original service event was deleted", async () => {
    const first = await costForHold();
    const businessCost = {
      ...first,
      listingId: null,
      reference: `business-${first.servicingId}`,
    };
    await recordServiceCost(businessCost);
    await deleteServicingEvent(first.servicingId);
    const second = await createServicingHold();

    for (const attempt of [
      { ...businessCost, servicingId: second.id },
      {
        amount: 2500,
        listingId: second.listing.id,
        memo: "Different cost",
        occurredAt: SERVICE_DATE,
        reference: businessCost.reference,
        servicingId: second.id,
      },
    ]) {
      await expectRejects(recordServiceCost(attempt), COST_REPLAY_MISMATCH);
    }
    expect(await getServicingCosts(second.id)).toEqual([]);
    expect((await transfersOfKind(KIND.serviceCost)).length).toBe(1);
    expect(await listingCostOf(second.listing.id)).toBe(0);
  });

  it("includes servicingId in costReferenceParts even when a reference is supplied", () => {
    const shared = {
      amount: 1000,
      listingId: null,
      memo: "Note",
      occurredAt: SERVICE_DATE,
      reference: "shared-key",
    };
    expect(costReferenceParts({ ...shared, servicingId: 1 })).not.toEqual(
      costReferenceParts({ ...shared, servicingId: 2 }),
    );
  });

  it("lets unexpected operational faults propagate instead of flashing a false cost refusal", async () => {
    const { id } = await createServicingHold();
    using _failTx = failDbTransactions("database unavailable");
    await expect(
      adminFormPost(`/admin/servicing/${id}`, {
        amount: "25.00",
        memo: "Fault test",
        targetListingId: "business_cost",
      }),
    ).rejects.toThrow("database unavailable");
  });
});
