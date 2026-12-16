// test-groups: run-alone
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { readRows } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { stateCell } from "#scripts/fp.ts";
import { pathExists } from "#scripts/not-found.ts";
import { faultedScenarioFacts } from "#scripts/verify-models/subscriptions/cancellation-support.ts";
import {
  MODEL_TIME,
  paidInvoice,
  providerSubscription,
  seedBooking,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";

describe("subscription model fixtures", () => {
  for (const interval of ["week", "month", "year"] as const) {
    it(`keeps the supplied ${interval} subscription facts`, () => {
      expect(
        providerSubscription({
          amount: 925,
          id: "sub_fixture",
          interval,
          listingId: 42,
          status: "canceled",
        }),
      ).toEqual({
        id: "sub_fixture",
        items: {
          data: [
            {
              price: { recurring: { interval }, unit_amount: 925 },
              quantity: 1,
            },
          ],
        },
        metadata: { listing_id: "42" },
        status: "canceled",
      });
    });
  }

  it("keeps the invoice defaults, model time, and supplied amount", () => {
    for (const amount of [undefined, 0, 925]) {
      expect(paidInvoice("in_fixture", amount)).toEqual({
        amount_paid: amount ?? 600,
        billing_reason: "subscription_cycle",
        currency: "gbp",
        id: "in_fixture",
        status_transitions: { paid_at: Date.parse(MODEL_TIME) / 1000 },
      });
    }
  });

  it("seeds ordinary and subscribed rows on the same attendee and listing", async () => {
    await withSubscriptionDb(async () => {
      await seedBooking({ attendeeId: 7, id: 11, listingId: 23, quantity: 2 });
      await seedBooking({
        attendeeId: 7,
        id: 12,
        listingId: 23,
        plan: {
          amount: 925,
          id: "sub_fixture",
          interval: "year",
          status: "canceled",
          tax: 125,
        },
        quantity: 0,
      });
      const rows = await readRows(
        from(tables.listing_attendees)
          .sortedBy("id")
          .pick(
            "id",
            "attendeeId",
            "listingId",
            "quantity",
            "recurringPrice",
            "recurringTax",
            "recurringInterval",
            "subscriptionId",
            "subscriptionStatus",
          ),
      );
      expect(rows).toEqual([
        {
          attendeeId: 7,
          id: 11,
          listingId: 23,
          quantity: 2,
          recurringInterval: "",
          recurringPrice: 0,
          recurringTax: 0,
          subscriptionId: "",
          subscriptionStatus: "",
        },
        {
          attendeeId: 7,
          id: 12,
          listingId: 23,
          quantity: 0,
          recurringInterval: "year",
          recurringPrice: 925,
          recurringTax: 125,
          subscriptionId: "sub_fixture",
          subscriptionStatus: "canceled",
        },
      ]);
    });
  });

  it("rejects a fault whose target scenario produced no clean facts", async () => {
    const produce = faultedScenarioFacts(
      "demo",
      [{ scenario: "first" }, { scenario: "second" }, { scenario: "third" }],
      { "wrong-owner-subscription-read": "second" },
      (sample, fault) =>
        Promise.resolve(
          sample.scenario === "second" && fault === "none"
            ? []
            : [{ fault, scenario: sample.scenario }],
        ),
    );

    await expect(produce("wrong-owner-subscription-read")).rejects.toThrow(
      "Missing clean demo fact for scenario: second",
    );
  });

  const trackTempDir = () => {
    const createdDir = stateCell<string | null>(null);
    const originalMakeTempDir = Deno.makeTempDir;
    const handle = stub(Deno, "makeTempDir", (async (
      options?: Deno.MakeTempOptions,
    ) => {
      const dir = await originalMakeTempDir(options);
      createdDir.write(dir);
      return dir;
    }) as typeof Deno.makeTempDir);
    return {
      createdDir,
      [Symbol.dispose]: () => handle[Symbol.dispose](),
    };
  };

  it("removes the temporary directory when writing the cached schema image fails", async () => {
    await withSubscriptionDb(() => Promise.resolve());
    using tracked = trackTempDir();
    using _writeFile = stub(Deno, "writeFile", () =>
      Promise.reject(new Error("disk full")),
    );

    try {
      await expect(withSubscriptionDb(() => Promise.resolve())).rejects.toThrow(
        "disk full",
      );
      const dir = tracked.createdDir.get();
      expect(dir).not.toBeNull();
      expect(await pathExists(dir!)).toBe(false);
    } finally {
      const dir = tracked.createdDir.get();
      if (dir !== null) {
        await Deno.remove(dir, { recursive: true }).catch(() => undefined);
      }
    }
  });

  it("preserves both work and directory-removal errors in an AggregateError", async () => {
    const originalRemove = Deno.remove;
    const workError = new Error("model work failed");
    const removeError = new Error("cleanup busy");
    const trackedDir = stateCell<string | null>(null);

    const thrown = await (async () => {
      using tracked = trackTempDir();
      using _remove = stub(Deno, "remove", ((
        path: string | URL,
        options?: Deno.RemoveOptions,
      ) => {
        const current = tracked.createdDir.get();
        trackedDir.write(current);
        return String(path) === current
          ? Promise.reject(removeError)
          : originalRemove(path, options);
      }) as typeof Deno.remove);

      return await withSubscriptionDb(() => Promise.reject(workError)).catch(
        (error: unknown) => error,
      );
    })();

    const dir = trackedDir.get();
    if (dir !== null) {
      await originalRemove(dir, { recursive: true }).catch(() => undefined);
    }

    expect(thrown).toBeInstanceOf(AggregateError);
    expect((thrown as AggregateError).errors).toEqual([workError, removeError]);
  });
});
