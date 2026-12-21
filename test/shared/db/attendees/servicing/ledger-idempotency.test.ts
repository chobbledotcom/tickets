import { assertExists } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { BUSINESS_COST } from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import { eventGroup, legReference } from "#accounting/refs.ts";
import { getServicingCosts } from "#db/attendees/service-cost-legs.ts";
import {
  COST_REPLAY_MISMATCH,
  CostReplayMismatchError,
  type RecordServiceCostInput,
  ServiceCostInputError,
  type ServiceCostReceipt,
} from "#db/attendees/service-cost-rules.ts";
import { sql } from "#db/sql.ts";
import { makeCounter } from "#shared/counter.ts";
import {
  expectFlashSuccess,
  expectFormError,
  parseFlashCookie,
} from "#test-utils/assertions/redirect.ts";
import { expectSeeOther } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  aroundDbRead,
  failDbTransactions,
} from "#test-utils/db-helpers/row-check.ts";
import { rawDbClient, runWrite } from "#test-utils/raw-db.ts";
import {
  createServicingHold,
  deleteServicingEvent,
  editServiceCost,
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

const expectReplay = async (
  cost: RecordServiceCostInput,
  receipt: ServiceCostReceipt,
) => {
  expect(await recordServiceCost(cost)).toEqual({
    ...receipt,
    kind: "replayed",
  });
};

const recordLegacyCost = async (cost: RecordServiceCostInput) => {
  const receipt = await recordServiceCost(cost);
  const parts = [
    KIND.serviceCost,
    cost.reference ?? cost.servicingId,
    cost.listingId ?? BUSINESS_COST,
    cost.occurredAt,
    cost.amount,
  ];
  const reference = cost.reference ?? (await legReference(parts));
  await runWrite(
    sql`UPDATE transfers SET reference = ${reference}, event_group = ${await eventGroup(parts)}
        WHERE id = ${receipt.id}`,
  );
  return receipt;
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
  it("stores an opaque global request key and replays it without a second leg", async () => {
    const cost = await costForHold();
    const first = await recordServiceCost(cost);
    expect(first.kind).toBe("recorded");
    await expectReplay(cost, first);
    const [stored] = await transfersOfKind(KIND.serviceCost);
    assertExists(stored);
    const parts = ["service_cost_request", cost.reference];
    expect(stored.reference).toBe(await legReference(parts));
    expect(stored.eventGroup).toBe(await eventGroup(parts));
    expect(await listingCostOf(cost.listingId)).toBe(9000);
  });

  it("rejects blank explicit keys without a transfer", async () => {
    const cost = await costForHold();
    for (const reference of ["", " \t"]) {
      await expect(recordServiceCost({ ...cost, reference })).rejects.toThrow(
        ServiceCostInputError,
      );
    }
    const { response } = await adminFormPost(
      `/admin/servicing/${cost.servicingId}`,
      {
        amount: "25",
        costIdempotencyKey: "",
        targetListingId: "business_cost",
      },
    );
    await expectFormError(
      response,
      "Reload the page and enter the cost again.",
    );
    expect(await transfersOfKind(KIND.serviceCost)).toEqual([]);
  });

  it("uses the note to distinguish costs without a request key", async () => {
    const cost = { ...(await costForHold()), reference: undefined };
    const labour = { ...cost, memo: "Labour" };
    for (const input of [cost, labour]) {
      const receipt = await recordServiceCost(input);
      expect(receipt.kind).toBe("recorded");
      await expectReplay(input, receipt);
    }
    expect(await listingCostOf(cost.listingId)).toBe(18000);
  });

  it("replays an old implicit cost while allowing a second note on the same day", async () => {
    const cost = { ...(await costForHold()), reference: undefined };
    const first = await recordLegacyCost(cost);
    const labour = { ...cost, memo: "Labour" };
    const second = await recordServiceCost(labour);
    expect(second.kind).toBe("recorded");
    await expectReplay(cost, first);
    await expectReplay(labour, second);
    expect(await listingCostOf(cost.listingId)).toBe(18000);
  });

  it("replays a raw key at its original date and current amount until deletion", async () => {
    const cost = { ...(await costForHold()), listingId: null };
    const first = await recordLegacyCost(cost);
    const time = new Date("2026-10-10T13:45:00.000Z");
    using _clock = new FakeTime(time);
    await editServiceCost(
      first.id,
      { amount: 8000, revision: first.id },
      cost.servicingId,
    );
    const retry = { ...cost, occurredAt: time.toISOString() };
    await expectReplay(retry, { ...first, amount: 8000 });
    const audit = await rawDbClient().execute(
      sql`SELECT occurred_at, recorded_at FROM transfers WHERE id > ${first.id} AND kind = ${KIND.serviceCost}`,
    );
    expect(audit.rows).toEqual([
      {
        occurred_at: Date.parse(SERVICE_DATE),
        recorded_at: time.getTime(),
      },
    ]);
    await expectRejects(
      recordServiceCost({ ...retry, memo: "Other" }),
      COST_REPLAY_MISMATCH,
    );
    await deleteServicingEvent(cost.servicingId);
    await expectRejects(recordServiceCost(retry), COST_REPLAY_MISMATCH);
  });

  it("never treats a stored digest as a raw replay key", async () => {
    const cost = await costForHold();
    const first = await recordServiceCost(cost);
    const [leg] = await transfersOfKind(KIND.serviceCost);
    assertExists(leg);
    const second = { ...cost, reference: leg.reference };
    const receipt = await recordServiceCost(second);
    expect(receipt.kind).toBe("recorded");
    await expectReplay(second, receipt);
    await expectReplay(cost, first);
    expect(await listingCostOf(cost.listingId)).toBe(18000);
  });

  it("refuses to replay a legacy raw key that occupies the new digest", async () => {
    const cost = await costForHold();
    const reference = await legReference([
      "service_cost_request",
      cost.reference,
    ]);
    const legacy = { ...cost, reference };
    const receipt = await recordLegacyCost(legacy);
    await expectRejects(recordServiceCost(cost), COST_REPLAY_MISMATCH);
    await expectReplay(legacy, receipt);
    expect(await listingCostOf(cost.listingId)).toBe(cost.amount);
  });

  it("replays both old raw keys when one equals the digest of the other", async () => {
    const cost = await costForHold();
    const first = await recordLegacyCost(cost);
    const second = {
      ...cost,
      reference: await legReference(["service_cost_request", cost.reference]),
    };
    const other = await recordLegacyCost(second);
    await expectReplay(cost, first);
    await expectReplay(second, other);
    expect(await listingCostOf(cost.listingId)).toBe(18000);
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
    expectSeeOther(retried, `/admin/servicing/${id}`);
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
    const html = await expectFormError(changed, COST_REPLAY_MISMATCH, 409);
    expect(html).not.toContain("Replace the saved event");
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
    await expectFormError(changed, COST_REPLAY_MISMATCH, 409);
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
