// test-groups: run-alone
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { readRows } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { pathExists } from "#scripts/not-found.ts";
import { refundReadback } from "#scripts/verify-models/fixtures/checkout.ts";
import {
  MODEL_TIME,
  paidInvoice,
  providerSubscription,
  seedBooking,
  withModelDb,
} from "#scripts/verify-models/fixtures/db.ts";
import { stateCell } from "#shared/fp-cells.ts";
import { withEnv } from "#test-utils/env.ts";

describe("subscription model fixtures", () => {
  it("distinguishes no retained plan from a plan with zero places before a refund", async () => {
    expect(await withModelDb(refundReadback)).toEqual({
      held: 0,
      paymentLegs: 0,
      places: -1,
      plans: 0,
      refundCash: 0,
      refundLegs: 0,
      returned: 0,
    });
  });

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
    await withModelDb(async () => {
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

  const withTrackedTempDir = async (
    run: (createdDir: () => string | null) => Promise<void>,
  ) => {
    const createdDir = stateCell<string | null>(null);
    const originalMakeTempDir = Deno.makeTempDir;
    const originalRemove = Deno.remove;
    try {
      using _makeTempDir = stub(Deno, "makeTempDir", (async (
        options?: Deno.MakeTempOptions,
      ) => {
        const dir = await originalMakeTempDir(options);
        createdDir.write(dir);
        return dir;
      }) as typeof Deno.makeTempDir);
      await run(() => createdDir.get());
    } finally {
      const dir = createdDir.get();
      if (dir !== null) {
        await originalRemove(dir, { recursive: true }).catch(() => undefined);
      }
    }
  };

  it("removes the temporary directory when writing the cached schema image fails", async () => {
    await withModelDb(() => Promise.resolve());
    await withTrackedTempDir(async (createdDir) => {
      using _writeFile = stub(Deno, "writeFile", () =>
        Promise.reject(new Error("disk full")),
      );
      await expect(withModelDb(() => Promise.resolve())).rejects.toThrow(
        "disk full",
      );
      const dir = createdDir();
      expect(dir).not.toBeNull();
      expect(await pathExists(dir!)).toBe(false);
    });
  });

  it("preserves both work and directory-removal errors in an AggregateError", async () => {
    const originalRemove = Deno.remove;
    const workError = new Error("model work failed");
    const removeError = new Error("cleanup busy");
    await withTrackedTempDir(async (createdDir) => {
      using _remove = stub(Deno, "remove", ((
        path: string | URL,
        options?: Deno.RemoveOptions,
      ) =>
        String(path) === createdDir()
          ? Promise.reject(removeError)
          : originalRemove(path, options)) as typeof Deno.remove);

      const thrown = await withModelDb(() => Promise.reject(workError)).catch(
        (error: unknown) => error,
      );

      expect(thrown).toBeInstanceOf(AggregateError);
      expect((thrown as AggregateError).errors).toEqual([
        workError,
        removeError,
      ]);
    });
  });

  it("propagates unexpected faults and keeps the process database URL", async () => {
    using _env = withEnv({ DB_URL: "file:/tmp/models-keep-db-url.db" });
    const fault = new Error("Unexpected boundary fault");
    await expect(withModelDb(() => Promise.reject(fault))).rejects.toBe(fault);
    await withModelDb(async () => {
      expect(Deno.env.get("DB_URL")).toBe("file:/tmp/models-keep-db-url.db");
    });
  });
});
