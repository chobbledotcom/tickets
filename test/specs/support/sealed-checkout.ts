/**
 * Real end-to-end card checkout support using the in-process fake Stripe
 * server: configures Stripe through the admin settings form, submits the
 * public ticket page with per-ticket answers, inspects the metadata sent to
 * Stripe, delivers signed webhook confirmations, and opens the return page.
 */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import {
  type FakeCheckout,
  type FakeStripe,
  startFakeStripe,
} from "#test/blackbox/bookings/fake-stripe.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  type BooksTwoTickets,
  ticketAnswerEntries,
} from "#test/specs/support/buyer-questions.ts";
import { listingNamed, putsOnSale } from "#test/specs/support/listings.ts";
import { minorUnits } from "#test/specs/support/money.ts";
import {
  type ActOnTheStory,
  requiredWorldValue,
  type TicketsWorld,
} from "#test/specs/support/world.ts";
import { enablePublicSite } from "#test-utils/settings.ts";

const SEALED_CHECKOUT_KEY = "active";

type SealedCheckoutState = {
  checkout?: FakeCheckout;
  fake: FakeStripe;
  returnHtml?: string;
};

const sealedState = (world: TicketsWorld): SealedCheckoutState =>
  world.things.require("sealedCheckout", SEALED_CHECKOUT_KEY);

const updateSealedState = (
  world: TicketsWorld,
  patch: Partial<SealedCheckoutState>,
): void => {
  world.things.remember("sealedCheckout", SEALED_CHECKOUT_KEY, {
    ...sealedState(world),
    ...patch,
  });
};

const onOpenedCheckout =
  (
    act: (
      world: TicketsWorld,
      state: SealedCheckoutState,
      checkout: FakeCheckout,
    ) => void | Promise<void>,
  ): ActOnTheStory =>
  async (world) => {
    const state = sealedState(world);
    const checkout = requiredWorldValue(
      state.checkout,
      "opened Stripe checkout session",
    );
    await act(world, state, checkout);
  };

/** Configure the site to take Stripe card payments against the fake Stripe
 * server and put a priced listing on sale. */
export const configureCardShopWithListing = async (
  world: TicketsWorld,
  listingName: string,
  price: string,
): Promise<void> => {
  const fake = await startFakeStripe();
  // single-assignment-ignore: cleanup registry appends undo task
  world.cleanup.add(() => fake.close());
  world.things.remember("sealedCheckout", SEALED_CHECKOUT_KEY, { fake });
  await enablePublicSite();
  const owner = createApp(inProcess);
  await owner.logIn();
  await owner.submit(
    "/admin/settings/payment",
    { paymentProvider: "stripe" },
    "/admin/settings/payment-provider",
  );
  const saved = await owner.submit(
    "/admin/settings/payment",
    { stripeSecretKey: "sk_test_blackbox" },
    "/admin/settings/stripe",
  );
  expect(saved.location).toContain("form=settings-stripe");
  await putsOnSale(world, listingName, {
    maxAttendees: 10,
    maxQuantity: 5,
    thankYouUrl: "",
    unitPrice: minorUnits(price),
  });
};

/** Submit the public booking page with per-ticket answers for a priced listing
 * and capture the Stripe checkout session opened for it. */
export const startPaidTicketCheckout: BooksTwoTickets = async (
  world,
  listingName,
  first,
  second,
) => {
  const state = sealedState(world);
  const listing = listingNamed(world, listingName);
  const sent = await createApp(inProcess).submit(
    `/ticket/${listing.slug}?q_${listing.id}=2`,
    {
      email: "buyer@example.com",
      name: "Casey Buyer",
      [`quantity${listing.id}`]: "2",
      ...ticketAnswerEntries(world, listing.id, [first, second]),
    },
    `/ticket/${listing.slug}`,
  );
  expect(sent.location).toMatch(/^https:\/\/checkout\.stripe\.test\//);
  updateSealedState(world, {
    checkout: requiredWorldValue(
      state.fake.checkouts.at(-1),
      "Stripe checkout opened by booking form",
    ),
  });
};

/** Assert that Stripe received only the sealed-order token metadata and zero
 * personal details or typed answers. */
export const expectProviderHoldsOnlyToken = onOpenedCheckout(
  (_world, _state, { metadata }) => {
    expect(Object.keys(metadata).toSorted()).toEqual([
      "_origin",
      "bundle",
      "listing",
      "price_proof",
    ]);
    const serialised = JSON.stringify(metadata);
    expect(serialised).not.toContain("Casey Buyer");
    expect(serialised).not.toContain("buyer@example.com");
  },
);

/** Deliver a signed Stripe `checkout.session.completed` webhook for the open
 * checkout session. */
export const deliverStripeConfirmation = onOpenedCheckout(
  async (_world, state, checkout) => {
    const { body, signature } = await state.fake.completedEvent(checkout);
    const response = await inProcess(
      new Request("http://localhost/payment/webhook", {
        body,
        headers: {
          "content-type": "application/json",
          host: "localhost",
          "stripe-signature": signature,
        },
        method: "POST",
      }),
    );
    expect(response.status).toBe(200);
  },
);

/** Open the buyer's payment return page for the open checkout session,
 * following the redirect to the buyer's ticket page when settled. */
export const openPaymentReturnPage = onOpenedCheckout(
  async (world, _state, checkout) => {
    const app = createApp(inProcess);
    const reply = await app.get(`/payment/success?session_id=${checkout.id}`);
    expect(reply.status).toBe(302);
    const destination = requiredWorldValue(
      reply.location,
      "payment return redirect location",
    );
    expect(destination).toMatch(/^\/payment\/success\?tokens=[A-Za-z0-9]+$/);
    const landed = await app.get(destination);
    expect(landed.status).toBe(200);
    updateSealedState(world, { returnHtml: landed.html });
  },
);

/** Assert that the buyer's return page confirmed their booking and offered
 * their ticket link. */
export const expectReturnPageConfirmed = (world: TicketsWorld): void => {
  const html = requiredWorldValue(
    sealedState(world).returnHtml,
    "payment return page HTML",
  );
  assertStringIncludes(html, "/t/");
};
