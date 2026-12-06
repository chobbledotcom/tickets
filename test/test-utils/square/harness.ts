import { afterAll, afterEach, beforeEach, describe } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { squareApi } from "#shared/square/api.ts";
import type { SquareClient } from "#shared/square/client.ts";
import { createTestDb, resetDb } from "#test-utils/db.ts";
import { reclaimLeakedFdsNow } from "#test-utils/reclaim-fds.ts";

/** Mock implementation function type (accepts unknown args, returns unknown) */
type MockFn = (...args: unknown[]) => unknown;

/** Create a mock Square SDK client with spyable methods */
/** A spy over one mocked Square call. */
type Spied = ReturnType<typeof spy<unknown, unknown[], unknown>>;

export const createMockClient = (
  impls: {
    checkoutCreate?: MockFn;
    ordersGet?: MockFn;
    paymentsGet?: MockFn;
    refundsRefundPayment?: MockFn;
    locationsList?: MockFn;
  } = {},
) => {
  // Spy a provided implementation, or a bare no-op spy that returns undefined.
  const asSpy = (impl?: MockFn) => (impl ? spy(impl) : spy());
  const [
    checkoutCreate,
    ordersGet,
    paymentsGet,
    refundsRefundPayment,
    locationsList,
  ] = [
    impls.checkoutCreate,
    impls.ordersGet,
    impls.paymentsGet,
    impls.refundsRefundPayment,
    impls.locationsList,
  ].map(asSpy) as [Spied, Spied, Spied, Spied, Spied];

  const asMethod = <Fn extends (...args: never[]) => unknown>(fn: Spied): Fn =>
    ((...args: Parameters<Fn>) => fn(...args)) as Fn;

  return {
    checkoutCreate,
    client: {
      checkout: {
        paymentLinks: {
          create:
            asMethod<SquareClient["checkout"]["paymentLinks"]["create"]>(
              checkoutCreate,
            ),
        },
      },
      locations: {
        list: asMethod<SquareClient["locations"]["list"]>(locationsList),
      },
      orders: { get: asMethod<SquareClient["orders"]["get"]>(ordersGet) },
      payments: {
        get: asMethod<SquareClient["payments"]["get"]>(paymentsGet),
      },
      refunds: {
        refundPayment:
          asMethod<SquareClient["refunds"]["refundPayment"]>(
            refundsRefundPayment,
          ),
      },
    } as SquareClient,
    locationsList,
    ordersGet,
    paymentsGet,
    refundsRefundPayment,
  };
};

/**
 * Wraps a group of Square tests with the shared database setup every Square
 * suite needs: a fresh client before each test and a clean database around it.
 */
export const describeSquare = (body: () => void): void => {
  describe("square", () => {
    beforeEach(async () => {
      squareApi.resetSquareClient();
      await createTestDb();
    });

    afterEach(() => {
      squareApi.resetSquareClient();
      resetDb();
    });

    // These small split files each run fewer than RECLAIM_FDS_EVERY DB setups,
    // so createTestDb's amortised GC never fires — hand back libsql's leaked
    // descriptors at suite teardown, exactly as describeWithEnv does.
    afterAll(() => reclaimLeakedFdsNow());

    body();
  });
};
