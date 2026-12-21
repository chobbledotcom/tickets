// test-groups: run-alone
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { executeBatch } from "#db/client.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { checkoutFacts } from "#scripts/verify-models/subscriptions/checkout.ts";
import {
  checkoutCases,
  observeCheckout,
} from "#scripts/verify-models/subscriptions/checkout-provider.ts";
import { observePlans } from "#scripts/verify-models/subscriptions/checkout-storage.ts";
import { withSubscriptionDb } from "#scripts/verify-models/subscriptions/environment.ts";
import { requireValue } from "#shared/required-value.ts";

const requestScenarios = Array.from(
  { length: 40 },
  (_, index) => `checkout-${index + 1}`,
);
const allScenarios = [...requestScenarios, "local-41", "local-42", "local-43"];

/** Runs one statement on the stored rows before the producer reads them. */
const storedWrite = (statement: SqlStatement) => ({
  stored: async () => {
    await executeBatch([statement]);
  },
});

/** Each fact's observed number must be one fixed amount above its expected
 * number, with one fact for each scenario in order. */
const expectExcess = <Fact extends { scenario: string }>(
  facts: readonly Fact[],
  excess: (fact: Fact) => number,
  scenarios: readonly string[],
  amount: number,
) =>
  expect(
    facts.map((fact) => ({ excess: excess(fact), scenario: fact.scenario })),
  ).toEqual(scenarios.map((scenario) => ({ excess: amount, scenario })));

describe("subscription checkout boundary faults", () => {
  it("exposes a lost VAT line, duplicate renewal and wrong invoice at the client", async () => {
    const sample = requireValue(checkoutCases()[1], "Missing VAT checkout");
    const { request } = await withSubscriptionDb(() =>
      observeCheckout(sample, {
        request: (params) => {
          const [club, ordinary] = params.line_items;
          const renewal = params.line_items.find(
            (line) => line.price_data.recurring,
          );
          if (!club || !ordinary || !renewal || !params.subscription_data)
            throw new Error("Incomplete subscription request");
          return {
            ...params,
            line_items: [
              { ...club, quantity: 2 },
              { ...ordinary, quantity: 2 },
              {
                ...renewal,
                price_data: {
                  ...renewal.price_data,
                  recurring: { interval: "year" },
                },
                quantity: 2,
              },
              renewal,
            ],
            subscription_data: {
              ...params.subscription_data,
              metadata: { listing_id: "999" },
            },
          };
        },
        session: (session) => ({ ...session, invoice: "in_later" }),
      }),
    );
    expect(request).toMatchObject({
      expectedInitial: 1364,
      expectedInterval: "week",
      expectedOneTimeLines: 3,
      expectedOrdinaryInitial: 137,
      expectedQuantity: 1,
      expectedSubscribedInitial: 1000,
      firstInvoice: "in_first_2",
      initialQuantity: 2,
      interval: "year",
      invoiceRead: "in_later",
      listing: 21,
      metadataListing: 999,
      oneTimeAmount: 2274,
      oneTimeLines: 2,
      ordinaryInitial: 274,
      recurringLines: 2,
      recurringQuantity: 2,
      subscribedInitial: 2000,
    });
  });

  it("exposes a rewrite of the frozen plan after the tax and listing edits", async () => {
    const sample = requireValue(checkoutCases()[0], "Missing first checkout");
    const plans = await withSubscriptionDb(() =>
      observePlans(
        sample,
        sample.start,
        storedWrite(
          sql`UPDATE listing_attendees SET subscription_id = 'sub_replaced',
              recurring_tax = 7, recurring_interval = 'year',
              subscription_status = 'paused' WHERE id = 105`,
        ),
      ),
    );
    expect(plans.filter((row) => row.owned)).toEqual([
      expect.objectContaining({
        interval: "week",
        stage: "stored",
        status: "active",
        subscription: "sub_model_1",
        tax: 0,
      }),
      expect.objectContaining({
        expectedInterval: "week",
        expectedStatus: "active",
        expectedSubscription: "sub_model_1",
        expectedTax: 0,
        interval: "year",
        stage: "edited",
        status: "paused",
        subscription: "sub_replaced",
        tax: 7,
      }),
    ]);
  });

  it("a changed recurring request amount reaches every extracted request", async () => {
    const facts = await checkoutFacts({
      request: (params) => ({
        ...params,
        line_items: params.line_items.map((line) =>
          line.price_data.recurring
            ? {
                ...line,
                price_data: {
                  ...line.price_data,
                  unit_amount: line.price_data.unit_amount + 1,
                },
              }
            : line,
        ),
      }),
    });
    expectExcess(
      facts.requests,
      (f) => f.recurringAmount - f.expectedAmount,
      requestScenarios,
      1,
    );
  });

  it("a changed supplied provider amount is stored on its true booking", async () => {
    const facts = await checkoutFacts({
      subscription: (resource) => ({
        ...resource,
        items: {
          data: [
            {
              ...resource.items.data[0],
              price: {
                ...resource.items.data[0].price,
                unit_amount: resource.items.data[0].price.unit_amount + 1,
              },
            },
          ],
        },
      }),
    });
    const owned = facts.plans.filter(
      (f) => f.owned && f.scenario.startsWith("checkout-"),
    );
    expectExcess(
      owned,
      (f) => f.amount - f.expectedAmount,
      requestScenarios.flatMap((scenario) => [scenario, scenario]),
      1,
    );
    expect(owned.map((f) => `${f.stage}-${f.booking}`)).toEqual(
      requestScenarios.flatMap((_, index) => [
        `stored-${(index + 1) * 100 + 5}`,
        `edited-${(index + 1) * 100 + 5}`,
      ]),
    );
  });

  it("a stored amount rewrite remains seven units wrong after the real edits", async () => {
    const facts = await checkoutFacts(
      storedWrite(
        sql`UPDATE listing_attendees SET recurring_price = recurring_price + 7 WHERE subscription_id <> ''`,
      ),
    );
    expectExcess(
      facts.plans.filter((f) => f.owned && f.stage === "edited"),
      (f) => f.amount - f.expectedAmount,
      allScenarios,
      7,
    );
  });

  it("plans written onto ordinary rows remain wrongly attributed", async () => {
    const facts = await checkoutFacts(
      storedWrite(
        sql`UPDATE listing_attendees SET subscription_id = 'sub_wrong_row' WHERE recurring_price = 0`,
      ),
    );
    expect(
      facts.plans
        .filter(
          (f) =>
            !f.owned && f.stage === "edited" && f.expectedSubscription === "",
        )
        .map((f) => ({
          expectedSubscription: f.expectedSubscription,
          identity: f.identity,
          subscription: f.subscription,
        })),
    ).toEqual(
      allScenarios.flatMap((scenario, index) =>
        [1, 2, 3, 4].map((row) => ({
          expectedSubscription: "",
          identity: `${scenario}-edited-${(index + 1) * 100 + row}`,
          subscription: "sub_wrong_row",
        })),
      ),
    );
  });

  it("an unbooked listing returned by the provider is an extraction error", async () => {
    await expect(
      checkoutFacts({
        subscription: (resource) => ({
          ...resource,
          metadata: { listing_id: "999999" },
        }),
      }),
    ).rejects.toBeInstanceOf(Error);
  });

  it("another invoice identity cannot substitute for the session invoice", async () => {
    await expect(
      checkoutFacts({
        invoice: (invoice) => ({
          ...invoice,
          id: "in_not_the_session_invoice",
        }),
      }),
    ).rejects.toBeInstanceOf(Error);
  });

  it("a wrong selected subscription records the actual read and rejects the mismatched reply", async () => {
    const reads: string[] = [];
    await expect(
      checkoutFacts({
        session: (session) => ({
          ...session,
          subscription: "sub_wrong_selected",
        }),
        subscriptionRead: (id) => reads.push(id),
      }),
    ).rejects.toThrow(
      /subscription sub_wrong_selected.*"reason":"mismatched_id"/,
    );
    expect(reads).toEqual(["sub_wrong_selected"]);
  });

  it("a wrong paid intent remains the observed first-payment reference", async () => {
    const facts = await checkoutFacts({
      invoice: (invoice) => ({
        ...invoice,
        payments: {
          data: invoice.payments.data.map((entry) =>
            entry.status === "paid" && entry.payment.type === "payment_intent"
              ? {
                  ...entry,
                  payment: {
                    ...entry.payment,
                    payment_intent: "pi_wrong_first_payment",
                  },
                }
              : entry,
          ),
        },
      }),
    });
    expect(
      facts.requests.map((f) => ({
        expected: f.expectedReference,
        observed: f.paymentReference,
        scenario: f.scenario,
      })),
    ).toEqual(
      requestScenarios.map((scenario, index) => ({
        expected: `pi_first_${index + 1}`,
        observed: "pi_wrong_first_payment",
        scenario,
      })),
    );
  });

  it("a one-second recurring timing fault survives extraction exactly", async () => {
    const facts = await checkoutFacts({
      request: (params) => {
        if (params.subscription_data === undefined)
          throw new Error("No recurring request to perturb");
        return {
          ...params,
          subscription_data: {
            ...params.subscription_data,
            trial_end: params.subscription_data.trial_end + 1,
          },
        };
      },
    });
    expectExcess(
      facts.requests,
      (f) => f.trialEnd - f.expectedTrialEnd,
      requestScenarios,
      1,
    );
  });

  it("a missing persisted subscribed row cannot become a default plan", async () => {
    await expect(
      checkoutFacts(
        storedWrite(
          sql`DELETE FROM listing_attendees WHERE subscription_id <> ''`,
        ),
      ),
    ).rejects.toBeInstanceOf(Error);
  });

  it("unexpected client boundary errors retain their identity", async () => {
    const fault = new Error("synthetic boundary fault");
    await expect(
      checkoutFacts({
        request: () => {
          throw fault;
        },
      }),
    ).rejects.toBe(fault);
  });
});
