// test-groups: run-alone

import { pick } from "@std/collections/pick";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { once } from "#fp";
import { checkoutFacts } from "#scripts/verify-models/subscriptions/checkout.ts";
import { admissionFacts } from "#scripts/verify-models/subscriptions/checkout-admission.ts";

const clean = once(() => checkoutFacts());
const EDITED_ROW_FIELDS = [
  "amount",
  "attendee",
  "booking",
  "listing",
  "subscription",
] as const;

/** An ordinary booking holds no plan. */
const ordinaryRow = (attendee: number, booking: number, listing: number) => ({
  amount: 0,
  attendee,
  booking,
  listing,
  subscription: "",
});
const requestScenarios = Array.from(
  { length: 40 },
  (_, index) => `checkout-${index + 1}`,
);
const allScenarios = [...requestScenarios, "local-41", "local-42", "local-43"];
const shapes = [
  "ordinary",
  "single",
  "extra",
  "multiple",
  "package",
  "addon",
  "deposit",
  "zero",
  "quantity-two",
  "quantity-zero",
];
const providers = ["stripe", "square", "sumup", "none"];

describe("subscription checkout", () => {
  it("every provider retains each accepted and refused order shape", () => {
    const admissions = admissionFacts();
    expect(admissions.map((f) => f.scenario)).toEqual(
      providers.flatMap((provider) =>
        shapes.map((shape) => `${provider}-${shape}`),
      ),
    );
    for (const provider of providers) {
      const outcomes = admissions.filter((f) => f.provider === provider);
      expect(
        outcomes.filter((f) => f.orderAccepted).map((f) => f.shape),
      ).toEqual(
        provider === "stripe"
          ? ["ordinary", "single", "extra", "deposit", "quantity-two"]
          : ["ordinary"],
      );
      expect(
        outcomes.filter((f) => f.checkoutAccepted).map((f) => f.shape),
      ).toEqual(
        provider === "stripe"
          ? [
              "ordinary",
              "single",
              "extra",
              "deposit",
              "zero",
              "quantity-two",
              "quantity-zero",
            ]
          : ["ordinary"],
      );
      expect(
        outcomes.filter((f) => !f.orderAccepted).map((f) => f.shape),
      ).toEqual(
        provider === "stripe"
          ? ["multiple", "package", "addon", "zero", "quantity-zero"]
          : shapes.filter((shape) => shape !== "ordinary"),
      );
    }
  });

  it("each request separates first-payment lines, recurring quantity and its own invoice", async () => {
    const { requests } = await clean();
    expect(requests.map((f) => f.scenario)).toEqual(requestScenarios);
    for (const [index, f] of requests.entries()) {
      expect(f).toMatchObject({
        initialQuantity: f.expectedQuantity,
        interval: f.expectedInterval,
        invoiceRead: f.firstInvoice,
        metadataListing: f.listing,
        mode: "subscription",
        oneTimeAmount: f.expectedInitial,
        oneTimeLines: f.expectedOneTimeLines,
        ordinaryInitial: f.expectedOrdinaryInitial,
        paymentReference: f.expectedReference,
        recurringAmount: f.expectedAmount,
        recurringLines: 1,
        recurringQuantity: 1,
        session: `cs_model_${index + 1}`,
        sessionRead: `cs_model_${index + 1}`,
        subscribedInitial: f.expectedSubscribedInitial,
        subscriptionRead: f.subscription,
        trialEnd: f.expectedTrialEnd,
      });
      expect(f.firstInvoice).not.toBe(f.subscription);
    }
    expect(new Set(requests.map((f) => f.interval))).toEqual(
      new Set(["week", "month", "year"]),
    );
    expect(requests[0]).toMatchObject({
      firstInvoice: "in_first_1",
      listing: 11,
      oneTimeAmount: 2137,
      ordinaryInitial: 137,
      paymentReference: "pi_first_1",
      recurringAmount: 1002,
      session: "cs_model_1",
      subscribedInitial: 2000,
      subscription: "sub_model_1",
      trialEnd: Date.parse("2027-01-04T10:15:00Z") / 1000,
    });
    expect([...new Set(requests.map((f) => f.trialEnd))].sort()).toEqual(
      [
        "2027-01-04T10:15:00Z",
        "2026-02-28T10:15:00Z",
        "2024-02-29T10:15:00Z",
        "2025-02-28T10:15:00Z",
        "2027-01-31T10:15:00Z",
      ]
        .map((date) => Date.parse(date) / 1000)
        .sort(),
    );
    expect([...new Set(requests.map((f) => f.taxMode))].sort()).toEqual([
      "add_to_total",
      "calculate_from_total",
      "none",
    ]);
    expect([...new Set(requests.map((f) => f.status))].sort()).toEqual([
      "active",
      "canceled",
      "incomplete",
      "incomplete_expired",
      "past_due",
      "paused",
      "trialing",
      "unpaid",
    ]);
  });

  it("all six booking identities preserve their complete plans through later edits", async () => {
    const { plans: rows } = await clean();
    const expectedIdentities = allScenarios.flatMap((scenario, index) =>
      ["stored", "edited"].flatMap((stage) =>
        Array.from(
          { length: 6 },
          (_, row) => `${scenario}-${stage}-${(index + 1) * 100 + row}`,
        ),
      ),
    );
    expect(rows.map((f) => f.identity)).toEqual(expectedIdentities);
    for (const f of rows)
      expect(f).toMatchObject({
        amount: f.expectedAmount,
        interval: f.expectedInterval,
        status: f.expectedStatus,
        subscription: f.expectedSubscription,
        tax: f.expectedTax,
      });
    expect(
      rows
        .filter((f) => f.owned)
        .map((f) => ({
          booking: f.booking,
          identity: f.identity,
          listing: f.listing,
        })),
    ).toEqual(
      allScenarios.flatMap((scenario, index) =>
        ["stored", "edited"].map((stage) => ({
          booking: (index + 1) * 100 + 5,
          identity: `${scenario}-${stage}-${(index + 1) * 100 + 5}`,
          listing: (index + 1) * 10 + 1,
        })),
      ),
    );
    expect(
      rows
        .filter((f) => f.scenario === "checkout-1" && f.stage === "edited")
        .map((f) => pick(f, EDITED_ROW_FIELDS)),
    ).toEqual([
      { ...ordinaryRow(14, 100, 11), amount: 333, subscription: "sub_other_1" },
      ordinaryRow(14, 101, 12),
      ordinaryRow(13, 102, 12),
      ordinaryRow(13, 103, 11),
      ordinaryRow(13, 104, 11),
      {
        ...ordinaryRow(13, 105, 11),
        amount: 1002,
        subscription: "sub_model_1",
      },
    ]);
    expect(
      rows
        .filter((f) => f.owned && Number(f.quantity) === 0)
        .map((f) => ({
          amount: f.amount,
          quantity: f.quantity,
          scenario: f.scenario,
          stage: f.stage,
          tax: f.tax,
        })),
    ).toEqual(
      [0, 3, 9007199254740000].flatMap((amount, index) =>
        ["stored", "edited"].map((stage) => ({
          amount,
          quantity: 0,
          scenario: `local-${index + 41}`,
          stage,
          tax: index === 1 ? 2 : 0,
        })),
      ),
    );
  });
});
