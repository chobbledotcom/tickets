/** The owner cancels a subscription from the Subscriptions page. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { type Stub, stub } from "@std/testing/mock";
import { eventGroup } from "#accounting/refs.ts";
import { selectByEventGroup } from "#accounting/rows.ts";
import { execute, queryBatch } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import type { ProviderRead } from "#payment/provider-read.ts";
import { CANCELLABLE_STATUSES } from "#payment/subscription-machine-spec.ts";
import type {
  StripePaidInvoice,
  StripeSubscription,
} from "#shared/stripe/schemas.ts";
import { stripeApi } from "#shared/stripe.ts";
import { wasActivityLogged } from "#test-utils/activity-log.ts";
import {
  expectFormError,
  expectRedirectWithFlash,
  expectRefusalHeaders,
} from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  bookingIdOf,
  bookOwnListing,
  MONTHLY,
  statusOf,
  subscribe,
  type TestBooking,
} from "#test-utils/db-helpers/subscriptions.ts";
import { withMocks } from "#test-utils/mocks.ts";
import {
  adminFormPost,
  createTestEditorSession,
  createTestManagerSession,
  postFormAs,
} from "#test-utils/session.ts";
import {
  stripePaidInvoice,
  stripeSubscription,
} from "#test-utils/stripe/payloads.ts";

type SubscriptionRead = ProviderRead<StripeSubscription>;

const found =
  (status: StripeSubscription["status"]) =>
  (id: string): Promise<SubscriptionRead> =>
    Promise.resolve({
      resource: stripeSubscription({ id, status }),
      status: "found",
    });

const refused = (): Promise<SubscriptionRead> =>
  Promise.resolve({ status: "missing" });

/** Stripe's answers to the cancel and to the read after a refused cancel.
 * Each paid invoice list holds one renewal. */
type StripeAnswers = {
  cancel: (id: string) => Promise<SubscriptionRead>;
  invoices?: () => Promise<ProviderRead<StripePaidInvoice[]>>;
  read?: (id: string) => Promise<SubscriptionRead>;
};

const oneRenewal = (): Promise<ProviderRead<StripePaidInvoice[]>> =>
  Promise.resolve({
    resource: [stripePaidInvoice({ id: "in_renewal" })],
    status: "found",
  });

type CancelMocks = {
  cancel: Stub;
  invoices: Stub;
  read: Stub;
};

const withStripe = (
  answers: StripeAnswers,
  body: (mocks: CancelMocks) => Promise<void>,
): Promise<void> =>
  withMocks(
    () => ({
      cancel: stub(stripeApi, "cancelSubscription", answers.cancel),
      invoices: stub(
        stripeApi,
        "readPaidInvoices",
        answers.invoices ?? oneRenewal,
      ),
      read: stub(stripeApi, "readSubscription", answers.read ?? refused),
    }),
    body,
  );

const renewalLegCount = async (): Promise<number> =>
  (
    await selectByEventGroup(
      queryBatch,
      await eventGroup(["renewal", "in_renewal"]),
    )
  ).length;

const cancelPath = async (booking: TestBooking): Promise<string> =>
  `/admin/subscriptions/${await bookingIdOf(booking)}/cancel`;

const ownerCancel = async (booking: TestBooking): Promise<Response> =>
  (await adminFormPost(await cancelPath(booking))).response;

const expectCancelled = expectRedirectWithFlash(
  "/admin/subscriptions",
  "Subscription cancelled.",
);

const expectNotCancelled = async (
  response: Response,
  status = 502,
): Promise<void> => {
  const html = await expectFormError(
    response,
    "Stripe did not cancel the subscription. Please try again.",
    status,
  );
  expect(html).toContain("<title>Subscriptions");
};

/** The subscription ids each call of `mock` asked Stripe about. */
const askedAbout = (mock: Stub): unknown[][] =>
  mock.calls.map((call) => call.args);

describeWithEnv("server (cancel a subscription)", { db: true }, () => {
  for (const start of CANCELLABLE_STATUSES) {
    it(`an owner cancels a subscription that is ${start}, and keeps its last payments`, async () => {
      const ada = await subscribe("Ada", { ...MONTHLY, status: start });
      await withStripe({ cancel: found("canceled") }, async (mocks) => {
        expectCancelled(await ownerCancel(ada));
        expect(askedAbout(mocks.cancel)).toEqual([["sub_ada"]]);
      });
      expect(await statusOf(ada)).toBe("canceled");
      expect(await renewalLegCount()).toBe(3);
      expect(await wasActivityLogged("Subscription sub_ada cancelled")).toBe(
        true,
      );
    });
  }

  const staffCookies = {
    editor: async () => (await createTestEditorSession()).cookie,
    manager: createTestManagerSession,
  };

  for (const [role, cookieOf] of Object.entries(staffCookies)) {
    it(`refuses cancellation by the ${role} without contacting Stripe`, async () => {
      const ada = await subscribe("Ada", MONTHLY);
      const path = await cancelPath(ada);
      const cookie = await cookieOf();
      await withStripe({ cancel: found("canceled") }, async (mocks) => {
        const response = await postFormAs(path, cookie);
        expectRefusalHeaders(response, 403);
        expect(mocks.cancel.calls).toEqual([]);
        expect(mocks.read.calls).toEqual([]);
        expect(mocks.invoices.calls).toEqual([]);
      });
      expect(await statusOf(ada)).toBe("trialing");
    });
  }

  it("refuses a subscription that already ended and asks Stripe nothing", async () => {
    const ada = await subscribe("Ada", { ...MONTHLY, status: "canceled" });
    await withStripe({ cancel: found("canceled") }, async (mocks) => {
      const html = await expectFormError(
        await ownerCancel(ada),
        "This subscription has already ended.",
        409,
      );
      expect(html).toContain("<title>Subscriptions");
      expect(mocks.cancel.calls).toEqual([]);
    });
  });

  /** Stripe refuses the cancel and reports `status`. The owner reads the
   * answer, and the row stores that status. */
  const refusedCancelStores = async (
    row: Awaited<ReturnType<typeof subscribe>>,
    status: Parameters<typeof found>[0],
    expectAnswer: (response: Response) => Response | Promise<void>,
  ): Promise<void> => {
    await withStripe({ cancel: refused, read: found(status) }, async () => {
      await expectAnswer(await ownerCancel(row));
    });
    expect(await statusOf(row)).toBe(status);
  };

  it("stores the end that Stripe reports when it refuses the cancel", async () => {
    const ada = await subscribe("Ada", MONTHLY);
    await withStripe(
      { cancel: refused, read: found("canceled") },
      async (mocks) => {
        expectCancelled(await ownerCancel(ada));
        expect(askedAbout(mocks.read)).toEqual([["sub_ada"]]);
      },
    );
    expect(await statusOf(ada)).toBe("canceled");
  });

  it("stores a live status that Stripe reports after it refuses the cancel", async () => {
    const ada = await subscribe("Ada", MONTHLY);
    await refusedCancelStores(ada, "past_due", expectNotCancelled);
    expect(await wasActivityLogged("Subscription sub_ada cancelled")).toBe(
      false,
    );
  });

  it("changes nothing and reads no invoices when Stripe cannot answer", async () => {
    const ada = await subscribe("Ada", MONTHLY);
    await withStripe({ cancel: refused }, async (mocks) => {
      await expectNotCancelled(await ownerCancel(ada));
      expect(askedAbout(mocks.invoices)).toEqual([]);
    });
    expect(await statusOf(ada)).toBe("trialing");
  });

  for (const [reason, status] of [
    ["network_error", 502],
    ["not_configured", 503],
    ["provider_error", 502],
    ["rate_limited", 429],
    ["timeout", 504],
  ] as const) {
    it(`reports ${status} when Stripe cannot confirm cancellation: ${reason}`, async () => {
      const ada = await subscribe("Ada", MONTHLY);
      const unavailable = (): Promise<SubscriptionRead> =>
        Promise.resolve({ reason, status: "unavailable" });
      await withStripe({ cancel: unavailable, read: unavailable }, async () => {
        await expectNotCancelled(await ownerCancel(ada), status);
      });
      expect(await statusOf(ada)).toBe("trialing");
    });
  }

  for (const status of ["active", "canceled"] as const) {
    it(`keeps a cancellation rate limit unless Stripe confirms an end: ${status}`, async () => {
      const ada = await subscribe("Ada", MONTHLY);
      await withStripe(
        {
          cancel: async () => ({
            reason: "rate_limited",
            status: "unavailable",
          }),
          read: found(status),
        },
        async () => {
          const response = await ownerCancel(ada);
          if (status === "active") await expectNotCancelled(response, 429);
          else expectCancelled(response);
        },
      );
      expect(await statusOf(ada)).toBe(status);
      expect(await renewalLegCount()).toBe(3);
    });
  }

  it("says that the page is behind when Stripe cancels and the invoice read fails", async () => {
    const ada = await subscribe("Ada", MONTHLY);
    using _error = stub(console, "error", () => {});
    await withStripe(
      {
        cancel: found("canceled"),
        invoices: () =>
          Promise.resolve({ reason: "timeout", status: "unavailable" }),
      },
      async () => {
        expectRedirectWithFlash(
          "/admin/subscriptions",
          "Stripe cancelled the subscription. This page will show it after the next check.",
        )(await ownerCancel(ada));
      },
    );
    expect(await statusOf(ada)).toBe("trialing");
    expect(await wasActivityLogged("Subscription sub_ada cancelled")).toBe(
      true,
    );

    await refusedCancelStores(ada, "canceled", expectCancelled);
  });

  it("keeps the cancel when the check writes a live status first", async () => {
    const ada = await subscribe("Ada", MONTHLY);
    await withStripe(
      {
        cancel: async (id) => {
          // The scheduled check stores "active" while Stripe answers.
          await execute(
            sql`UPDATE listing_attendees SET subscription_status = 'active' WHERE attendee_id = ${ada.attendeeId}`,
          );
          return found("canceled")(id);
        },
      },
      async () => {
        expectCancelled(await ownerCancel(ada));
      },
    );
    expect(await statusOf(ada)).toBe("canceled");
  });

  it("answers not found for a real booking that has no subscription", async () => {
    const plain = await bookOwnListing("Bob");
    await withStripe({ cancel: found("canceled") }, async (mocks) => {
      expectRefusalHeaders(await ownerCancel(plain), 404);
      expect(askedAbout(mocks.cancel)).toEqual([]);
    });
  });
});
