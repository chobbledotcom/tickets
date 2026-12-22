// test-groups: run-alone
import { pick } from "@std/collections/pick";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { eventGroup } from "#accounting/refs.ts";
import { once } from "#fp";
import { withSubscriptionDb } from "#scripts/verify-models/subscriptions/environment.ts";
import { requireValue } from "#shared/required-value.ts";
import { SubscriptionStatusSchema } from "#shared/subscriptions/plan.ts";
import {
  guardedWriteFacts,
  ownerFacts,
} from "#test/shared/evidence/fixtures/subscriptions/cancellation-owner.ts";
import { liveStatus } from "#test/shared/evidence/fixtures/subscriptions/records-facts.ts";

const statuses = SubscriptionStatusSchema.options;
const fields = ["attendee", "listing", "subscription", "id"];
const refusals = ["refused", "missing", "unavailable"];
const subscription = "sub_owner";
const clean = once(async () => {
  const owners = await ownerFacts();
  const owner = (scenario: string) =>
    requireValue(
      owners.find((fact) => fact.scenario === scenario),
      `Missing owner evidence: ${scenario}`,
    );
  return { owner, owners };
});

/** The ledger stores only the keyed group, not the provider invoice id. */
const finalTransfers = () =>
  withSubscriptionDb(async () => {
    const groups = await Promise.all([
      eventGroup(["renewal", "in_final_a"]),
      eventGroup(["renewal", "in_final_b"]),
    ]);
    expect(new Set(groups).size).toBe(2);
    return groups.toSorted().flatMap((group) => [
      { amount: 600, eventGroup: group, kind: "payment" },
      { amount: 600, eventGroup: group, kind: "sale" },
    ]);
  });

const identity = ["id", "attendeeId", "listingId", "subscriptionId"] as const;

type Owner = Awaited<ReturnType<typeof ownerFacts>>[number];

const expectedAnswer = ({ observed, invoicesRead }: Owner, failed: boolean) => {
  if (failed) return "threw";
  if (observed === "unread" || liveStatus[observed]) return "not_cancelled";
  return invoicesRead ? "cancelled" : "behind";
};

const checkOwner = (
  row: Owner,
  paid: Awaited<ReturnType<typeof finalTransfers>>,
) => {
  const { before, scenario, observed, invoicesRead, snapshot } = row;
  const replaced = scenario.includes("replaced-");
  const failed = replaced || scenario === "owner-ledger-fault";
  const committed = invoicesRead && !failed;
  const answer = expectedAnswer(row, failed);
  expect(snapshot.subscriptionId).toBe(subscription);
  expect(row.cancellations).toEqual([subscription]);
  expect(row.reads).toEqual(
    /^owner-(read|both)-/.test(scenario) ? [subscription] : [],
  );
  expect(row.invoiceTargets).toEqual(
    observed === "unread" ? [] : [subscription],
  );
  const original = pick(snapshot, identity);
  if (replaced) expect(pick(before, identity)).not.toEqual(original);
  else expect(pick(before, identity)).toEqual(original);
  expect(row.answer).toBe(answer);
  expect(row.after).toEqual({
    ...before,
    quantity: 1,
    subscriptionStatus:
      committed && liveStatus[before.subscriptionStatus]
        ? observed
        : before.subscriptionStatus,
  });
  if (answer === "cancelled")
    expect(liveStatus[row.after.subscriptionStatus]).toBe(false);
  expect([0, 2]).toContain(row.finalInvoices);
  expect(row.transfers).toEqual(
    committed && row.finalInvoices === 2 ? paid : [],
  );
};

describe("owner cancellation", () => {
  it("keeps the plan and posts only the final invoices for the same booking", async () => {
    const { owners } = await clean();
    const expected = [
      "owner-final",
      "owner-no-renewals",
      "owner-read-ended",
      "owner-read-live",
      "owner-ledger-fault",
      "owner-stale-status",
      ...fields.flatMap((field) => [
        `owner-replaced-${field}`,
        `owner-no-renewals-replaced-${field}`,
      ]),
      ...refusals.flatMap((reason) => [
        `owner-both-${reason}`,
        `owner-invoice-${reason}`,
      ]),
      ...statuses.map((status) => `owner-observed-${status}`),
    ];
    expect(owners.map((row) => row.scenario).toSorted()).toEqual(
      expected.toSorted(),
    );
    const paid = await finalTransfers();
    for (const row of owners) checkOwner(row, paid);
  });

  it("runs the complete guarded status domain and preserves an ended row", async () => {
    const writes = await guardedWriteFacts();
    const lives = statuses.filter((status) => liveStatus[status]);
    const expected = lives.flatMap((snapshot) =>
      statuses.flatMap((before) =>
        statuses.map((target) => `${snapshot}/${before}/${target}`),
      ),
    );
    expect(
      writes
        .map((fact) => `${fact.snapshot}/${fact.before}/${fact.target}`)
        .toSorted(),
    ).toEqual(expected.toSorted());
    for (const write of writes) {
      const allowed = liveStatus[write.target]
        ? write.before === write.snapshot
        : liveStatus[write.before];
      expect(write).toMatchObject({
        affected: Number(allowed),
        after: allowed ? write.target : write.before,
      });
    }
  });

  it("records every observed status after the final invoice read", async () => {
    const { owner } = await clean();
    for (const status of statuses) {
      expect(owner(`owner-observed-${status}`)).toMatchObject({
        after: { subscriptionStatus: status },
        answer: liveStatus[status] ? "not_cancelled" : "cancelled",
        finalInvoices: 2,
        observed: status,
      });
    }
    for (const scenario of ["owner-final", "owner-read-ended"]) {
      expect(owner(scenario)).toMatchObject({
        after: { subscriptionStatus: "canceled" },
        answer: "cancelled",
        finalInvoices: 2,
        invoiceTargets: [subscription],
      });
    }
    expect(owner("owner-read-live")).toMatchObject({
      after: { subscriptionStatus: "past_due" },
      answer: "not_cancelled",
      finalInvoices: 2,
      invoiceTargets: [subscription],
      observed: "past_due",
    });
  });

  it("separates external end confirmation from refused local invoice work", async () => {
    const { owner } = await clean();
    for (const reason of refusals) {
      expect(owner(`owner-invoice-${reason}`)).toMatchObject({
        after: { subscriptionStatus: "active" },
        answer: "behind",
        invoicesRead: false,
        invoiceTargets: [subscription],
        observed: "canceled",
        transfers: [],
      });
      expect(owner(`owner-both-${reason}`)).toMatchObject({
        after: { subscriptionStatus: "active" },
        answer: "not_cancelled",
        invoicesRead: false,
        invoiceTargets: [],
        observed: "unread",
        transfers: [],
      });
    }
    expect(owner("owner-ledger-fault")).toMatchObject({
      after: { subscriptionStatus: "active" },
      answer: "threw",
      finalInvoices: 2,
      transfers: [],
    });
  });

  it("allows stale status money but refuses replaced identities with or without money", async () => {
    const { owner } = await clean();
    expect(owner("owner-stale-status")).toMatchObject({
      after: { subscriptionStatus: "canceled" },
      answer: "not_cancelled",
      before: { subscriptionStatus: "canceled" },
      finalInvoices: 2,
      observed: "trialing",
    });
    expect(owner("owner-no-renewals")).toMatchObject({
      after: { subscriptionStatus: "canceled" },
      answer: "cancelled",
      finalInvoices: 0,
      invoicesRead: true,
      transfers: [],
    });
    for (const field of fields) {
      for (const prefix of ["owner", "owner-no-renewals"]) {
        expect(owner(`${prefix}-replaced-${field}`)).toMatchObject({
          after: { subscriptionStatus: "active" },
          answer: "threw",
          finalInvoices: prefix === "owner" ? 2 : 0,
          invoicesRead: true,
          transfers: [],
        });
      }
    }
  });
});
