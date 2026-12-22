// test-groups: run-alone

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { once, sortedNumbers, unique } from "#fp";
import { t } from "#i18n";
import { admissionFacts } from "#test/shared/evidence/fixtures/subscriptions/checkout-admission.ts";
import {
  type CheckoutCase,
  expectedCharge,
} from "#test/shared/evidence/fixtures/subscriptions/checkout-provider.ts";
import { checkoutFacts } from "#test/shared/evidence/fixtures/subscriptions/checkout-storage.ts";
import { liveStatus } from "#test/shared/evidence/fixtures/subscriptions/records-facts.ts";
import { roundedRatio } from "#test/shared/rounded-ratio.ts";

const clean = once(checkoutFacts);
const requestScenarios = Array.from(
  { length: 40 },
  (_, index) => `checkout-${index + 1}`,
);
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

const expectedAdmission = (provider: string, shape: string) => {
  const checkoutError =
    shape === "ordinary"
      ? null
      : provider !== "stripe"
        ? t("payment.error.subscription_needs_stripe")
        : ["multiple", "package", "addon"].includes(shape)
          ? t("payment.error.subscription_on_its_own")
          : null;
  const orderError =
    checkoutError === null && ["zero", "quantity-zero"].includes(shape)
      ? t("payment.error.subscription_free")
      : checkoutError;
  return { checkoutError, orderError, provider, shape };
};

/** The two seeds set the next row id. Only the last insert owns the plan. */
const expectedBookings = (example: CheckoutCase) => {
  const { index, policy, quantity, start } = example;
  const rate = policy.mode === "none" ? 0n : BigInt(policy.rateBasisPoints);
  const attendee = index * 10 + 3;
  const listing = index * 10 + 1;
  const ordinary = (
    offset: number,
    attendeeId: number,
    listingId: number,
    places: number,
  ) => ({
    attendeeId,
    id: index * 100 + offset,
    listingId,
    quantity: places,
    recurringInterval: "",
    recurringPrice: 0,
    recurringTax: 0,
    subscriptionId: "",
    subscriptionStatus: "",
  });
  return [
    {
      ...ordinary(0, attendee + 1, listing, 1),
      recurringInterval: "year",
      recurringPrice: 333,
      recurringTax: 55,
      subscriptionId: `sub_other_${index}`,
      subscriptionStatus: "canceled",
    },
    ordinary(1, attendee + 1, listing + 1, 0),
    ordinary(2, attendee, listing + 1, 1),
    ordinary(3, attendee, listing, 1),
    ordinary(4, attendee, listing, 1),
    {
      ...ordinary(5, attendee, listing, quantity),
      recurringInterval: start.interval,
      recurringPrice: start.amount,
      recurringTax: Number(
        roundedRatio(BigInt(start.amount) * rate, 10000n + rate),
      ),
      subscriptionId: start.id,
      subscriptionStatus: start.status,
    },
  ];
};

describe("subscription checkout", () => {
  it("both gates give the correct reason for each refusal", () => {
    expect(admissionFacts()).toEqual(
      providers.flatMap((provider) =>
        shapes.map((shape) => expectedAdmission(provider, shape)),
      ),
    );
  });

  it("each request separates first-payment lines, recurring quantity and its own invoice", async () => {
    const { requests } = await clean();
    expect(requests.map(({ example }) => example.scenario)).toEqual(
      requestScenarios,
    );
    for (const [offset, { example, request, start }] of requests.entries()) {
      const { interval, quantity, policy, next } = example;
      const index = offset + 1;
      expect(start).toEqual(example.start);
      expect(request).toEqual({
        initialQuantity: quantity,
        interval,
        invoiceRead: `in_first_${index}`,
        metadataListing: index * 10 + 1,
        mode: "subscription",
        oneTimeAmount: expectedCharge(1000 * quantity + 137, policy),
        oneTimeLines:
          policy.mode === "add_to_total" && policy.rateBasisPoints > 0 ? 3 : 2,
        ordinaryInitial: 137,
        paymentReference: `pi_first_${index}`,
        recurringAmount: example.start.amount,
        recurringLines: 1,
        recurringQuantity: 1,
        session: `cs_model_${index}`,
        sessionRead: `cs_model_${index}`,
        subscribedInitial: 1000 * quantity,
        subscriptionRead: `sub_model_${index}`,
        trialEnd: Date.parse(next) / 1000,
      });
    }
    expect(
      unique(requests.map(({ request }) => request.interval)).toSorted(),
    ).toEqual(["month", "week", "year"]);
    expect(requests[0]).toMatchObject({
      request: {
        oneTimeAmount: 2137,
        recurringAmount: 1002,
        subscribedInitial: 2000,
        trialEnd: Date.parse("2027-01-04T10:15:00Z") / 1000,
      },
      start: { id: "sub_model_1", listingId: 11 },
    });
    expect(
      sortedNumbers(requests.map(({ request }) => request.trialEnd)),
    ).toEqual(
      [
        "2024-02-29T10:15:00Z",
        "2025-02-28T10:15:00Z",
        "2026-02-28T10:15:00Z",
        "2027-01-04T10:15:00Z",
        "2027-01-31T10:15:00Z",
      ].map((date) => Date.parse(date) / 1000),
    );
    expect(
      unique(requests.map(({ example }) => example.policy.mode)).toSorted(),
    ).toEqual(["add_to_total", "calculate_from_total", "none"]);
    expect(requests.map(({ start }) => start.status)).toEqual(
      Array.from({ length: 5 }, () => Object.keys(liveStatus)).flat(),
    );
  });

  it("all six booking identities preserve their complete plans through later edits", async () => {
    const { plans } = await clean();
    expect(plans.map(({ example }) => example.scenario)).toEqual([
      ...requestScenarios,
      "local-41",
      "local-42",
      "local-43",
    ]);
    for (const { example, stored, edited } of plans) {
      const expected = expectedBookings(example);
      expect(stored).toEqual(expected);
      expect(edited).toEqual(expected);
    }
    expect(plans.slice(40).map(({ edited }) => edited.at(-1))).toEqual(
      [0, 3, 9007199254740000].map((amount, index) =>
        expect.objectContaining({
          quantity: 0,
          recurringPrice: amount,
          recurringTax: index === 1 ? 2 : 0,
          subscriptionId: `sub_local_${index + 41}`,
        }),
      ),
    );
  });
});
