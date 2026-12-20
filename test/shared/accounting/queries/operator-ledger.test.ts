import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  MANUAL_LISTING_COST,
  MANUAL_LISTING_INCOME,
} from "#accounting/manual-entries.ts";
import {
  businessCostTotalsPart,
  ledgerTotalsPart,
  transferActivityBoundsPart,
  visibleTransfersPart,
} from "#accounting/queries.ts";
import { emptyRange, type LedgerRange } from "#accounting/range.ts";
import { postTransfers } from "#accounting/store.ts";
import { enableQueryLog } from "#db/query-log.ts";
import { getQueryLog } from "#db/query-log-read.ts";
import { account } from "#shared/ledger/account.ts";
import { tx, useTransactionalDb } from "#test-utils/ledger.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

const visibleTransfers = (...args: Parameters<typeof visibleTransfersPart>) =>
  readTestPart(visibleTransfersPart(...args));

const ledgerTotals = (range: LedgerRange) =>
  readTestPart(ledgerTotalsPart(range));

const world = account("external", "world");
const feeIncome = account("fee_income", "booking");
const writeoff = account("writeoff", "default");
const epochMs = (iso: string): number => new Date(iso).getTime();

/** A representative booking spread of legs: a sale, the matching cash
 * payment (external), a booking fee, a write-up adjustment, and an unrelated
 * attendee's cash refund (external). */
const seedLedger = (): Promise<unknown> =>
  postTransfers([
    tx({
      amount: 5000,
      destination: account("revenue", 1),
      kind: "sale",
      reference: "sale-1",
      source: account("attendee", 1),
    }),
    tx({
      amount: 5000,
      destination: account("attendee", 1),
      kind: "payment",
      reference: "pay-1",
      source: world,
    }),
    tx({
      amount: 200,
      destination: feeIncome,
      kind: "fee",
      reference: "fee-1",
      source: account("attendee", 1),
    }),
    tx({
      amount: 300,
      destination: account("revenue", 1),
      kind: "adjustment",
      reference: "adj-1",
      source: writeoff,
    }),
    tx({
      amount: 1000,
      destination: world,
      kind: "refund_cash",
      reference: "refund-1",
      source: account("attendee", 2),
    }),
  ]);

const ALL_SCOPE = { kind: "all" } as const;
const BUSINESS_SCOPE = { kind: "business_cost" } as const;
const listingsScope = (ids: readonly number[]) => ({
  ids,
  kind: "listings" as const,
});

describe("db > accounting > operator ledger stats and visible list", () => {
  useTransactionalDb();

  it("ledgerTotals derives the four headline figures over the whole ledger", async () => {
    await seedLedger();
    // income = sale 5000 + write-up 300; due = (sale 5000 + fee 200 +
    // refund_cash 1000) - payment 5000; refunded = 1000; fees = 200.
    expect(await ledgerTotals(emptyRange)).toEqual({
      due: 1200,
      fees: 200,
      income: 5300,
      refunded: 1000,
      servicingCosts: 0,
    });
  });

  it("ledgerTotals counts owner-entered outside listing income", async () => {
    await postTransfers([
      tx({
        amount: 700,
        destination: account("revenue", 1),
        kind: MANUAL_LISTING_INCOME,
        reference: "manual-income",
        source: world,
      }),
      tx({
        amount: 200,
        destination: world,
        kind: MANUAL_LISTING_COST,
        reference: "manual-cost",
        source: account("revenue", 1),
      }),
    ]);
    expect(await ledgerTotals(emptyRange)).toEqual({
      due: 0,
      fees: 0,
      income: 700,
      refunded: 0,
      servicingCosts: 0,
    });
  });

  it("ledgerTotals is empty (all zero) for a ledger with no rows", async () => {
    expect(await ledgerTotals(emptyRange)).toEqual({
      due: 0,
      fees: 0,
      income: 0,
      refunded: 0,
      servicingCosts: 0,
    });
  });

  it("visibleTransfers hides every external cash leg, newest first", async () => {
    await seedLedger();
    const rows = await visibleTransfers(emptyRange, ALL_SCOPE, 100);
    // The payment and refund_cash legs are gone. Only internal legs remain.
    expect(rows.map((row) => row.reference)).toEqual([
      "adj-1",
      "fee-1",
      "sale-1",
    ]);
    expect(rows.every((r) => r.source.type !== "external")).toBe(true);
    expect(rows.every((r) => r.destination.type !== "external")).toBe(true);
  });

  it("visibleTransfers keeps owner-entered manual rows with external accounts", async () => {
    await postTransfers([
      tx({
        destination: account("attendee", 1),
        kind: "payment",
        reference: "ordinary-payment",
        source: world,
      }),
      tx({
        destination: account("revenue", 1),
        kind: MANUAL_LISTING_INCOME,
        reference: "manual-income",
        source: world,
      }),
    ]);
    const rows = await visibleTransfers(emptyRange, ALL_SCOPE, 100);
    expect(rows.map((r) => r.reference)).toEqual(["manual-income"]);
    expect(rows[0]?.source).toEqual(world);
  });

  it("visibleTransfers does not treat manual wildcard prefixes as manual rows", async () => {
    await postTransfers([
      tx({
        destination: account("attendee", 1),
        kind: "manualXpayment",
        reference: "manual-wildcard",
        source: world,
      }),
    ]);
    expect(await visibleTransfers(emptyRange, ALL_SCOPE, 100)).toEqual([]);
  });

  it("visibleTransfers scoped to a listing keeps only that revenue account's legs", async () => {
    await seedLedger();
    const rows = await visibleTransfers(emptyRange, listingsScope([1]), 100);
    expect(rows.map((r) => r.kind).toSorted()).toEqual(["adjustment", "sale"]);
  });

  it("visibleTransfers uses one path for several listing accounts", async () => {
    await postTransfers([
      tx({
        destination: account("revenue", 1),
        reference: "listing-1",
        source: account("attendee", 1),
      }),
      tx({
        destination: account("revenue", 2),
        reference: "listing-2",
        source: account("attendee", 2),
      }),
      tx({
        destination: account("revenue", 3),
        reference: "listing-3",
        source: account("attendee", 3),
      }),
    ]);
    const rows = await visibleTransfers(emptyRange, listingsScope([1, 2]), 100);
    expect(rows.map((row) => row.reference).toSorted()).toEqual([
      "listing-1",
      "listing-2",
    ]);
  });

  it("visibleTransfers asks the database nothing when no listing is chosen", async () => {
    await seedLedger();
    await withRequestContext(async () => {
      enableQueryLog();
      expect(
        await visibleTransfers(emptyRange, listingsScope([]), 100),
      ).toEqual([]);
      expect(getQueryLog()).toEqual([]);
    });
  });

  it("visibleTransfers scoped to business_cost keeps only business_cost legs and sums them in totals", async () => {
    await postTransfers([
      tx({
        amount: 2500,
        destination: world,
        kind: "service_cost",
        reference: "biz-cost-1",
        source: account("business_cost", 9),
      }),
      tx({
        amount: 500,
        destination: account("business_cost", 9),
        kind: "service_cost",
        reference: "biz-cost-reduce",
        source: world,
      }),
      tx({
        amount: 1000,
        destination: world,
        kind: "service_cost",
        reference: "listing-cost-1",
        source: account("cost", 1),
      }),
    ]);
    const rows = await visibleTransfers(emptyRange, BUSINESS_SCOPE, 100);
    expect(rows.map((row) => row.reference).toSorted()).toEqual([
      "biz-cost-1",
      "biz-cost-reduce",
    ]);
    expect(await readTestPart(businessCostTotalsPart(emptyRange))).toEqual({
      servicingCosts: 2000,
    });
    expect((await ledgerTotals(emptyRange)).servicingCosts).toBe(3000);
  });

  it("visibleTransfers caps to the limit", async () => {
    await seedLedger();
    expect(await visibleTransfers(emptyRange, ALL_SCOPE, 2)).toHaveLength(2);
  });

  it("a date range bounds the totals and the list to [start, end)", async () => {
    await postTransfers([
      tx({
        amount: 1000,
        destination: account("revenue", 1),
        kind: "sale",
        occurredAt: "2026-06-21T00:00:00.000Z",
        reference: "at-start",
        source: account("attendee", 1),
      }),
      tx({
        amount: 2000,
        destination: account("revenue", 1),
        kind: "sale",
        occurredAt: "2026-06-22T12:00:00.000Z",
        reference: "inside",
        source: account("attendee", 1),
      }),
      tx({
        amount: 4000,
        destination: account("revenue", 1),
        kind: "sale",
        occurredAt: "2026-06-23T00:00:00.000Z",
        reference: "at-end",
        source: account("attendee", 1),
      }),
    ]);
    const range: LedgerRange = {
      endMs: epochMs("2026-06-23T00:00:00.000Z"),
      startMs: epochMs("2026-06-21T00:00:00.000Z"),
    };
    expect(await ledgerTotals(range)).toEqual({
      due: 3000,
      fees: 0,
      income: 3000,
      refunded: 0,
      servicingCosts: 0,
    });
    const rows = await visibleTransfers(range, ALL_SCOPE, 100);
    expect(rows.map((r) => r.reference)).toEqual(["inside", "at-start"]);
  });

  it("transferActivityBounds spans the earliest and latest occurred_at", async () => {
    await postTransfers([
      tx({ occurredAt: "2026-06-20T12:00:00.000Z", reference: "a" }),
    ]);
    await postTransfers([
      tx({
        eventGroup: "evt-2",
        occurredAt: "2026-06-24T12:00:00.000Z",
        reference: "b",
      }),
    ]);
    expect(await readTestPart(transferActivityBoundsPart())).toEqual({
      maxMs: epochMs("2026-06-24T12:00:00.000Z"),
      minMs: epochMs("2026-06-20T12:00:00.000Z"),
    });
  });

  it("transferActivityBounds is null for an empty ledger", async () => {
    expect(await readTestPart(transferActivityBoundsPart())).toBeNull();
  });
});
