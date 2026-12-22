// test-groups: run-alone
import { assertEquals } from "@std/assert";
import { pick } from "@std/collections/pick";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { withSubscriptionDb } from "#scripts/verify-models/subscriptions/environment.ts";
import { liveStatus } from "#test/shared/evidence/fixtures/subscriptions/records-facts.ts";
import {
  type Operation,
  recordOperations,
} from "#test/shared/evidence/fixtures/subscriptions/records-operations.ts";
import { projectionFacts } from "#test/shared/evidence/fixtures/subscriptions/records-projection.ts";
import { withEnv } from "#test-utils/env.ts";

const liveRefusal =
  "This order has a subscription that still charges. Cancel the subscription first.";
const operationsByStatus = [
  "edit-drop",
  "edit-preserve",
  "delete",
  "merge-drop-source",
  "merge-drop-target",
  "merge-move",
  "merge-take-source",
  "merge-preserve-target",
];
const statuses = Object.keys(liveStatus);

const ordinary = {
  recurringInterval: "",
  recurringPrice: 0,
  recurringTax: 0,
  subscriptionId: "",
  subscriptionStatus: "",
} as const;

const originalRows = ({ operation, quantity, status }: Operation) => {
  const attendeeId = operation.endsWith("target") ? 2 : 1;
  const plan = {
    ...ordinary,
    attendeeId,
    id: 1,
    ledgerEventGroup: "plan",
    listingId: 11,
    quantity,
    ...(status === ""
      ? {}
      : {
          recurringInterval: "month" as const,
          recurringPrice: 731,
          recurringTax: 113,
          subscriptionId: "sub_protected",
          subscriptionStatus: status,
        }),
  };
  const extra = {
    ...ordinary,
    attendeeId: 1,
    id: 2,
    ledgerEventGroup: "extra",
    listingId: 12,
    quantity: 2,
  };
  const target = {
    ...ordinary,
    attendeeId: 2,
    id: 3,
    ledgerEventGroup: "target",
    listingId: 13,
    quantity: 1,
  };
  const other = {
    ...ordinary,
    attendeeId: attendeeId === 1 ? 2 : 1,
    id: 4,
    ledgerEventGroup: "other",
    listingId: 11,
    quantity,
  };
  return { extra, other, plan, target };
};

/** Inspect every row, even a new copy that replaces the original at its slot. */
const storedRows = (
  rows: Operation["after"]["bookings"],
  lastOriginal: number,
) =>
  rows.map((row) => ({
    ...pick(row, [
      "attendeeId",
      "ledgerEventGroup",
      "listingId",
      "quantity",
      "recurringInterval",
      "recurringPrice",
      "recurringTax",
      "subscriptionId",
      "subscriptionStatus",
    ]),
    id: row.id > lastOriginal ? "copy" : row.id,
  }));

const assertStoredPlan = (fact: Operation, accepted: boolean) => {
  const { operation, before, after, scenario } = fact;
  const { plan, extra, target, other } = originalRows(fact);
  const conflict = operation.endsWith("source") || operation.endsWith("target");
  const originals = conflict
    ? [plan, extra, target, other]
    : [plan, extra, target];
  assertEquals(
    storedRows(before.bookings, originals.length),
    originals,
    scenario,
  );
  if (!accepted) {
    assertEquals(after, before, scenario);
    return;
  }
  const rows = storedRows(after.bookings, originals.length);
  switch (operation) {
    case "delete":
      assertEquals(rows, [target], scenario);
      break;
    case "edit-drop":
      assertEquals(rows, [extra, target], scenario);
      break;
    case "edit-preserve":
      assertEquals(
        rows,
        [{ ...plan, quantity: fact.quantity + 1 }, extra, target],
        scenario,
      );
      break;
    case "merge-drop-source":
    case "merge-drop-target":
    case "merge-move":
    case "merge-preserve-target":
    case "merge-take-source": {
      const copyToTarget = (row: typeof plan) => ({
        ...row,
        attendeeId: 2,
        id: "copy",
      });
      const kept = {
        "merge-drop-source": other,
        "merge-drop-target": copyToTarget(other),
        "merge-move": copyToTarget(plan),
        "merge-preserve-target": plan,
        "merge-take-source": copyToTarget(plan),
      };
      // Copies have fresh ids. Their insert order does not identify the kept plan.
      const byListing = rows.toSorted((a, b) => a.listingId - b.listingId);
      assertEquals(
        byListing,
        [kept[operation], copyToTarget(extra), target],
        scenario,
      );
    }
  }
};

const assertMoney = (
  { before, after, scenario }: Operation,
  merged: boolean,
) => {
  assertEquals(
    before.transfers.map((leg) => [leg.amount, leg.sourceId, leg.destId]),
    [
      [47, "world", "1"],
      [47, "1", "12"],
    ],
    scenario,
  );
  const expected = merged
    ? before.transfers.map((leg) => ({
        ...leg,
        destId: leg.destType === "attendee" ? "2" : leg.destId,
        sourceId: leg.sourceType === "attendee" ? "2" : leg.sourceId,
      }))
    : before.transfers;
  assertEquals(after.transfers, expected, scenario);
};

const mergeResult = (refused: boolean, accepted: boolean) =>
  refused ? "skipped" : accepted ? "committed" : "fault";

const assertStage = (fact: Operation, refused: boolean, accepted: boolean) => {
  const { operation, scenario, stage } = fact;
  if (operation.startsWith("merge")) {
    assertEquals(
      stage,
      {
        afterValidation: fact.before,
        apply: mergeResult(refused, accepted),
        validation: refused
          ? { errors: [`Listing #11: ${liveRefusal}`], valid: false }
          : { valid: true },
      },
      scenario,
    );
  } else if (operation.startsWith("delete")) {
    assertEquals(stage, { deleted: refused ? liveRefusal : true }, scenario);
  } else {
    assertEquals(
      stage,
      refused
        ? { listingIds: [11], reason: "subscription_live", success: false }
        : { success: true },
      scenario,
    );
  }
};

const assertScenario = (fact: Operation) => {
  const { operation, status, scenario } = fact;
  const live = status !== "" && liveStatus[status];
  const drop = operation.includes("drop") || operation.startsWith("delete");
  const refused = drop && live;
  const accepted = !refused && operation !== "merge-fault";
  const merged = accepted && operation.startsWith("merge");
  assertEquals(fact.liveRead, live, scenario);
  assertEquals(fact.listingRefusal, live ? liveRefusal : null, scenario);
  assertEquals(
    fact.deletePreview,
    operation === "delete-race" ? "available" : null,
    scenario,
  );
  assertStage(fact, refused, accepted);
  assertEquals(
    fact.after.attendees.map((person) => person.id),
    merged || (accepted && operation === "delete") ? [2] : [1, 2],
    scenario,
  );
  assertStoredPlan(fact, accepted);
  assertMoney(fact, merged);
};

const invalidWord = (choices: string[], input: string) => {
  const options = choices.map((word) => `"${word}"`).join(" | ");
  return `Invalid type: Expected (${options}) but received "${input}"`;
};

describe("subscription records", () => {
  it("checks every edit, delete and merge, including the stale preview and the late merge fault", async () => {
    const scenarios = await recordOperations(assertScenario);
    const expected = [...statuses, "ordinary"].flatMap((status) =>
      [0, 1, 3].flatMap((quantity) =>
        operationsByStatus.map((name) => `${name}:${status}:${quantity}`),
      ),
    );
    expect(scenarios).toEqual([
      ...expected,
      "delete-race:active:0",
      "merge-fault:active:1",
    ]);
  });

  it("lists every booking, even for equal plans on different dates, and validates both reads", async () => {
    const facts = await withSubscriptionDb(projectionFacts);
    const expected = facts.seeds.map(
      ({ attendeeId, id, listingId, plan, quantity }) => ({
        attendeeId,
        id,
        listingId,
        quantity,
        recurringInterval: plan.interval,
        recurringPrice: plan.amount,
        recurringTax: plan.tax,
        subscriptionId: plan.id,
        subscriptionStatus: plan.status,
      }),
    );
    expect(facts.list).toEqual(expected.toReversed());
    expect(facts.singles).toEqual(expected);
    expect(
      facts.list.map((row) => [
        row.subscriptionStatus,
        row.quantity,
        row.recurringInterval,
      ]),
    ).toEqual([
      ["active", 0, "week"],
      ...statuses.toReversed().flatMap((status) => [
        [status, 3, "year"],
        [status, 1, "month"],
        [status, 0, "week"],
      ]),
    ]);
    expect(
      facts.list
        .filter((row) => row.subscriptionId === "sub_shared")
        .map((row) => row.id),
    ).toEqual([201, 2, 1]);
    expect(
      facts.list.filter((row) => row.quantity === 0).map((row) => row.id),
    ).toEqual([201, 22, 19, 16, 13, 10, 7, 4, 1]);
    expect(facts.ordinaryAndMissing).toEqual([null, null, null]);
    const intervals = ["week", "month", "year"];
    expect(facts.invalid).toEqual(
      [
        invalidWord(intervals, ""),
        invalidWord(intervals, "fortnight"),
        invalidWord(statuses, ""),
        invalidWord(statuses, "unknown"),
      ].map((message) => ({ list: message, single: message })),
    );
  });

  it("propagates unexpected faults and keeps the process database URL", async () => {
    using _env = withEnv({ DB_URL: "file:/tmp/models-keep-db-url.db" });
    const fault = new Error("Unexpected boundary fault");
    await expect(withSubscriptionDb(() => Promise.reject(fault))).rejects.toBe(
      fault,
    );
    await withSubscriptionDb(async () => {
      expect(Deno.env.get("DB_URL")).toBe("file:/tmp/models-keep-db-url.db");
    });
  });
});
