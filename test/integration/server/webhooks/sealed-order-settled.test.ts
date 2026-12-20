/** Once a sealed order's session is settled, the order gives way to a receipt
 * with no personal details. A retryable outcome keeps the whole order, and a
 * replay repairs a receipt write that the first delivery lost.
 *
 * The shop is driven through its pages and the fake Stripe. Only the stored
 * row is read and rewritten directly, because no page shows what it holds. */

import { assertEquals } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  openCheckoutBundle,
  rewriteCheckoutBundle,
} from "#db/checkout-bundles.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  type CardShop,
  deliverPayment,
  returnPage,
  rosterOf,
  THANK_YOU_URL,
  useCardShop,
} from "#test/blackbox/bookings/card-shop.ts";
import {
  type AnswerLevel,
  attendeeIds,
} from "#test/blackbox/bookings/discos.ts";
import type { FakeCheckout } from "#test/blackbox/bookings/fake-stripe.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { bookWithTypedNotes } from "#test-utils/checkout-text.ts";
import { tableRowCount } from "#test-utils/db/migration-test-helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { configureTestEmail } from "#test-utils/email.ts";
import { withEnv } from "#test-utils/env.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";
import { installRecordingFetch } from "#test-utils/mocks.ts";
import {
  releasedPayment,
  reservedPayment,
} from "#test-utils/processed-payments.ts";
import { withRefundLedgerFault } from "#test-utils/refund-ledger-fault.ts";

const OWN_THANKS = "https://example.com/the-order-says-thanks";

const tokenOf = (checkout: FakeCheckout): string =>
  requireValue(checkout.metadata.bundle, `${checkout.id} holds no token`);

/** What the token of a checkout opens now. */
const stored = (checkout: FakeCheckout) =>
  openCheckoutBundle(tokenOf(checkout));

/** A stored row that opens to this record. */
const holding = (record: Record<string, string>) => ({
  record,
  status: "opened",
});

/** What the order and its receipt share: the origin and the lines. */
const linesOf = (shop: CardShop) => ({
  _origin: "localhost",
  items: JSON.stringify([{ e: shop.listing.id, p: 2000, q: 2 }]),
});

/** The whole order of the shop's standard checkout: two places at 1000. */
const orderOf = (shop: CardShop) => ({
  ...linesOf(shop),
  email: "buyer@example.com",
  name: "Sealed Buyer",
  tax_policy: JSON.stringify({ mode: "none" }),
});

/** Its receipt: the lines and the receipt mark, and nothing of the buyer. */
const receiptOf = (shop: CardShop) => ({ ...linesOf(shop), _receipt: "1" });

/** The listing stops taking bookings and Stripe turns refunds down, so a
 * paid callback can neither book nor return the money. */
const blockBookingAndRefund = async (shop: CardShop) => {
  await shop.api.put(`/api/admin/listings/${shop.listing.id}`, {
    active: false,
  });
  shop.fake.refuseRefunds();
};

/** One way a checkout's callbacks can go: the work before the callbacks,
 * the callbacks, and what is left. `refunded` lists the amount of each
 * refund. A null `booked` means that the case does not read the roster.
 * `failsLoudly` marks a case whose callback logs an error on purpose. */
type Outcome = {
  readonly before?: (shop: CardShop, checkout: FakeCheckout) => Promise<void>;
  readonly deliver: (
    shop: CardShop,
    checkout: FakeCheckout,
  ) => Promise<Response[]>;
  readonly statuses: readonly number[];
  readonly refunded: readonly number[];
  readonly keeps: "order" | "receipt";
  readonly booked: readonly [string, number][] | null;
  readonly failsLoudly?: true;
};

const BOOKED: [string, number][] = [["Sealed Buyer", 2]];

const once =
  (options?: Parameters<typeof deliverPayment>[2]) =>
  async (shop: CardShop, checkout: FakeCheckout) => [
    await deliverPayment(shop, checkout, options),
  ];

const OUTCOMES: [string, Outcome][] = [
  [
    "a checkout with no callback keeps the whole order",
    {
      booked: null,
      deliver: async () => [],
      keeps: "order",
      refunded: [],
      statuses: [],
    },
  ],
  [
    "a booked session keeps only a receipt with no personal details",
    {
      booked: BOOKED,
      deliver: once(),
      keeps: "receipt",
      refunded: [],
      statuses: [200],
    },
  ],
  [
    "a session that ends refunded keeps only a receipt",
    {
      booked: null,
      deliver: once({ charged: 1999 }),
      keeps: "receipt",
      refunded: [1999],
      statuses: [200],
    },
  ],
  [
    "a refund that Stripe turns down keeps the whole order for the retry",
    {
      before: blockBookingAndRefund,
      booked: [],
      deliver: once(),
      failsLoudly: true,
      keeps: "order",
      refunded: [2000],
      statuses: [503],
    },
  ],
  [
    // One callback holds the session and fails. The other is told to wait.
    "a second callback that arrives while the first is at work leaves the whole order",
    {
      before: blockBookingAndRefund,
      booked: null,
      deliver: async (shop, checkout) => {
        const refund = shop.fake.pauseNextRefund();
        const first = deliverPayment(shop, checkout);
        try {
          await refund.reached;
          const second = await deliverPayment(shop, checkout);
          refund.release();
          return [await first, second];
        } finally {
          refund.release();
        }
      },
      failsLoudly: true,
      keeps: "order",
      refunded: [2000],
      statuses: [409, 503],
    },
  ],
  [
    "a replay writes the receipt that the first delivery failed to write",
    {
      before: async (shop, checkout) => {
        await deliverPayment(shop, checkout);
        await rewriteCheckoutBundle(tokenOf(checkout), orderOf(shop));
      },
      booked: BOOKED,
      deliver: once(),
      keeps: "receipt",
      refunded: [],
      statuses: [200],
    },
  ],
];

/** A buyer books one place with a typed note and is sent to Stripe. */
const checkOutWithNote = async (
  shop: CardShop,
  levels?: readonly AnswerLevel[],
) => {
  const { sent, texts } = await bookWithTypedNotes(
    shop.owner,
    shop.listing,
    levels,
  );
  expect(sent.location).toMatch(/^https:\/\/checkout\.stripe\.test\//);
  const checkout = requireValue(shop.fake.checkouts.at(-1), "No checkout");
  return { checkout, texts };
};

/** A charge that Stripe sends with no currency is refunded. `order` changes
 * the sealed order before the callback. `receipt` is what the order gives
 * way to. `booked` is the roster and `page` the return page after a replay. */
type Rejected = {
  readonly order: Record<string, string>;
  readonly receipt: (shop: CardShop) => Record<string, string>;
  readonly booked: readonly [string, number][];
  readonly page: readonly [status: number, text: string];
};

const REJECTED: [string, Rejected][] = [
  [
    "a refunded malformed charge keeps only a receipt with no personal details, and a replay still answers",
    {
      booked: [["Sealed Buyer", 0]],
      order: {
        address: "1 High Street",
        phone: "+447700900123",
        special_instructions: "Ring the bell twice",
      },
      page: [400, "The payment could not be read, so it was refunded."],
      receipt: (shop) => ({
        _origin: "localhost",
        _receipt: "1",
        items: JSON.stringify([{ e: shop.listing.id, p: 1000, q: 1 }]),
      }),
    },
  ],
  [
    "a refunded malformed charge whose order does not read as a booking keeps a receipt with no lines, so a replay books no one",
    {
      booked: [],
      order: { tax_policy: "{" },
      page: [503, "We could not confirm your payment. Please contact support."],
      receipt: () => ({ _origin: "localhost", _receipt: "1" }),
    },
  ],
];

/** A refunded malformed charge whose first callback stores no booking yet.
 * `first` runs that callback, and `status` is its answer. `after` is what
 * happens before the next callback. The order must stay whole until a
 * callback stores the booking, because the booking reads the buyer from it. */
type Interruption = {
  readonly first: (
    malformed: () => Promise<Response>,
    sessionId: string,
  ) => Promise<Response>;
  readonly status: number;
  readonly after?: (sessionId: string) => Promise<void>;
};

const INTERRUPTED: [string, Interruption][] = [
  [
    // The holder fails before it stores the booking and gives the session
    // back.
    "a malformed charge keeps the whole order while another callback holds the session",
    {
      after: releasedPayment,
      first: async (malformed, sessionId) => {
        await reservedPayment(sessionId);
        return malformed();
      },
      status: 200,
    },
  ],
  [
    "a malformed charge whose money records failed keeps the whole order until a later callback finishes them",
    {
      first: (malformed) => withRefundLedgerFault(malformed),
      status: 503,
    },
  ],
];

describeWithEnv("a settled sealed checkout order", { db: true }, () => {
  const { checkedOut, open } = useCardShop();
  const errors = setupErrorSpy();

  it("keeps booking text inside the sealed order until settlement", async () => {
    const shop = await open();
    const { checkout, texts } = await checkOutWithNote(shop, [
      "booking",
      "listing",
      "quantity",
    ]);

    expect(await stored(checkout)).toMatchObject({
      record: { checkout_text_answers: JSON.stringify(texts) },
      status: "opened",
    });
    expect(Object.keys(checkout.metadata).toSorted()).toEqual([
      "_origin",
      "bundle",
      "listing",
      "price_proof",
    ]);
    expect(await tableRowCount("strings")).toBe(0);
    await configureTestEmail();
    const sentMail = installRecordingFetch((url) =>
      url.startsWith("https://api.resend.com/") ? new Response() : null,
    );
    try {
      expect((await deliverPayment(shop, checkout)).status).toBe(200);
      expect((await deliverPayment(shop, checkout)).status).toBe(200);
    } finally {
      sentMail.restore();
    }
    assertEquals(
      sentMail.calls.filter((call) =>
        call.url.startsWith("https://api.resend.com/"),
      ).length,
      1,
      errors.lastMessage(),
    );
    expectIncludesAll(String(sentMail.emailCall()?.body?.text), [
      "Booking note: Call my parent",
      "Listing note (Quiz Night): Ask for Ava",
      "Ticket note (Quiz Night, item 1): Leave a blue badge",
    ]);
    expect(await stored(checkout)).toEqual(
      holding({
        _origin: "localhost",
        _receipt: "1",
        items: JSON.stringify([{ e: shop.listing.id, p: 1000, q: 1 }]),
      }),
    );
    expect(await rosterOf(shop)).toEqual([["Sealed Buyer", 1]]);
    const [id] = await attendeeIds(shop.api, shop.listing);
    const detail = await shop.owner.get(`/admin/attendees/${id}`);
    expectIncludesAll(detail.html, [
      "Call my parent",
      "Ask for Ava",
      "Leave a blue badge",
    ]);
    expect(await tableRowCount("strings")).toBe(3);
  });

  for (const [name, rejected] of REJECTED) {
    it(name, async () => {
      const shop = await open();
      const { checkout } = await checkOutWithNote(shop);
      const held = await stored(checkout);
      if (held.status !== "opened") throw new Error("No full order");
      expect(held.record.checkout_text_answers).toContain("Call my parent");
      await rewriteCheckoutBundle(tokenOf(checkout), {
        ...held.record,
        ...rejected.order,
      });
      using _env = withEnv({ TEST_EXPECT_ERROR: "1" });
      const malformed = () =>
        deliverPayment(shop, checkout, { currency: null });

      expect((await malformed()).status).toBe(200);
      expect(await stored(checkout)).toEqual(holding(rejected.receipt(shop)));
      expect((await malformed()).status).toBe(200);
      const page = await returnPage(checkout);

      expect(page.status).toBe(rejected.page[0]);
      expect(page.html).toContain(rejected.page[1]);
      expect(shop.fake.refunds).toEqual([
        { amount: 1000, paymentIntent: checkout.paymentIntent },
      ]);
      expect(await rosterOf(shop)).toEqual(rejected.booked);
    });
  }

  for (const [name, interruption] of INTERRUPTED) {
    it(name, async () => {
      const { checkout, opened } = await checkedOut();
      using _env = withEnv({ TEST_EXPECT_ERROR: "1" });
      const malformed = () =>
        deliverPayment(opened, checkout, { currency: null });
      const first = await interruption.first(malformed, checkout.id);
      const afterFirst = await stored(checkout);
      await interruption.after?.(checkout.id);

      expect((await malformed()).status).toBe(200);

      expect(first.status).toBe(interruption.status);
      expect(first.headers.get("retry-after")).toBe(
        interruption.status === 503 ? "2" : null,
      );
      expect(afterFirst).toEqual(holding(orderOf(opened)));
      expect(await stored(checkout)).toEqual(holding(receiptOf(opened)));
      expect(await rosterOf(opened)).toEqual([["Sealed Buyer", 0]]);
      expect(opened.fake.refunds).toEqual([
        { amount: 2000, paymentIntent: checkout.paymentIntent },
      ]);
    });
  }

  for (const [name, outcome] of OUTCOMES) {
    it(name, async () => {
      const { checkout, opened } = await checkedOut();
      await outcome.before?.(opened, checkout);
      using _env = withEnv(
        outcome.failsLoudly ? { TEST_EXPECT_ERROR: "1" } : {},
      );

      const answers = await outcome.deliver(opened, checkout);

      expect(answers.map(({ status }) => status).toSorted()).toEqual(
        outcome.statuses,
      );
      expect(opened.fake.refunds).toEqual(
        outcome.refunded.map((amount) => ({
          amount,
          paymentIntent: checkout.paymentIntent,
        })),
      );
      const kept = outcome.keeps === "order" ? orderOf : receiptOf;
      expect(await stored(checkout)).toEqual(holding(kept(opened)));
      if (outcome.booked !== null) {
        expect(await rosterOf(opened)).toEqual(outcome.booked);
      }
    });
  }

  it("the receipt keeps the order's own thank-you link, and the return page offers it", async () => {
    const { checkout, opened } = await checkedOut();
    await rewriteCheckoutBundle(tokenOf(checkout), {
      ...orderOf(opened),
      thank_you_url: OWN_THANKS,
    });
    await deliverPayment(opened, checkout);

    const page = await returnPage(checkout);

    expect(await stored(checkout)).toEqual(
      holding({
        ...receiptOf(opened),
        thank_you_url: OWN_THANKS,
      }),
    );
    expect(page.status).toBe(200);
    expect(page.html).toContain(`href="${OWN_THANKS}"`);
    expect(page.html).not.toContain(THANK_YOU_URL);
  });

  it("the return page after the webhook booked still offers the listing's thank-you link", async () => {
    const { checkout, opened } = await checkedOut();
    await deliverPayment(opened, checkout);

    const sent = await returnPage(checkout);
    const page = await opened.owner.get(sent.location ?? "");

    expect(sent.status).toBe(302);
    expect(page.html).toContain(`href="${THANK_YOU_URL}"`);
  });
});
