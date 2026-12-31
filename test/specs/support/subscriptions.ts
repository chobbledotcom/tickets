/**
 * How a customer buys a subscription ticket in a story. The Stripe client is
 * stubbed at its edge, so the site builds the real checkout. Stripe then
 * answers with exactly what the site asked for, as the real Stripe does when
 * it starts a subscription.
 */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { stub } from "@std/testing/mock";
import { queryAll } from "#db/client.ts";
import { settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { sumOf } from "#fp";
import { nowSeconds } from "#shared/now.ts";
import { requireValue } from "#shared/required-value.ts";
import type {
  StripeCheckoutLineItemParams,
  StripeCheckoutSessionCreateParams,
} from "#shared/stripe/client.ts";
import { stripeApi } from "#shared/stripe/index.ts";
import type { StripeSubscription } from "#shared/stripe/schemas.ts";
import {
  CUSTOMER,
  openAsNewcomer,
  rememberBrowser,
} from "#test/specs/support/browser.ts";
import { listingNamed } from "#test/specs/support/listings.ts";
import {
  oneListingOrder,
  THANK_YOU,
  visitorTriesToOrder,
} from "#test/specs/support/public-booking.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { stripeClient } from "#test-utils/stripe/fixtures.ts";
import {
  stripeCheckoutSession,
  stripePaidInvoice,
  stripeSubscription,
  subscriptionItems,
} from "#test-utils/stripe/payloads.ts";
import {
  type StartedSubscription,
  stubStripeRenewals,
  withSubscriptionStarted,
} from "#test-utils/stripe/subscription-checkout.ts";

const SESSION_ID = "cs_subscription_story";

/** The name the subscribing customer books under. */
const SUBSCRIBER = "Member";

/** Where the Subscriptions menu leads. */
export const SUBSCRIPTIONS_PAGE = "/admin/subscriptions";

/** Whether a page's menu links to the Subscriptions page. */
export const menuOffersSubscriptions = (html: string): boolean =>
  html.includes(`href="${SUBSCRIPTIONS_PAGE}"`);

/** The single item of `items`. A story that found none or several went
 * wrong. */
const onlyOne = <Item>(items: readonly Item[]): Item => {
  expect(items.length).toBe(1);
  return items[0]!;
};

/** The one table row on the Subscriptions page that names `who`. */
export const subscriberRow = (html: string, who: string): string =>
  onlyOne(
    [...html.matchAll(/<tr>[\s\S]*?<\/tr>/g)]
      .map(([row]) => row)
      .filter((row) => row.includes(`>${who}</a>`)),
  );

/** A checkout line Stripe charges again each period. */
type RecurringLine = {
  interval: "week" | "month" | "year";
  quantity: number;
  unitAmount: number;
};

const lineTotal = (line: StripeCheckoutLineItemParams): number =>
  line.price_data.unit_amount * line.quantity;

/** What the one-time lines of a checkout charge at once. */
export const chargedNow = (asked: StripeCheckoutSessionCreateParams): number =>
  sumOf(lineTotal)(
    asked.line_items.filter((line) => line.price_data.recurring === undefined),
  );

/** The lines of a checkout that Stripe charges again each period. */
export const chargedAgain = (
  asked: StripeCheckoutSessionCreateParams,
): RecurringLine[] =>
  asked.line_items.flatMap(({ price_data, quantity }) =>
    price_data.recurring === undefined
      ? []
      : [
          {
            interval: price_data.recurring.interval,
            quantity,
            unitAmount: price_data.unit_amount,
          },
        ],
  );

const requestSubscription = async (
  world: TicketsWorld,
  name: string,
  places: number,
) => {
  const client = await stripeClient();
  const choices = { email: "member@example.com", places, who: SUBSCRIBER };
  const sentBefore = nowSeconds();
  using create = stub(client.checkout.sessions, "create", () =>
    Promise.resolve(stripeCheckoutSession({ id: SESSION_ID })),
  );
  await visitorTriesToOrder(
    ...oneListingOrder(listingNamed(world, name), choices),
    choices,
  );
  expect(create.calls.length).toBe(1);
  return world.things.remember("checkout", CUSTOMER, {
    asked: create.calls[0]!.args[0],
    sentAfter: nowSeconds(),
    sentBefore,
  });
};

/** The customer presses Continue on the listing's own page, then pays. The
 * checkout the site sends to Stripe is kept as the customer's checkout. */
export const customerSubscribes = async (
  world: TicketsWorld,
  name: string,
  places: number,
): Promise<void> => {
  const { asked } = await requestSubscription(world, name, places);
  await paysForSubscription(world, asked);
};

/** The subscription Stripe starts from the recurring line it was sent. */
const subscriptionStartedBy = (
  asked: StripeCheckoutSessionCreateParams,
): StartedSubscription["subscription"] => {
  const { interval, quantity, unitAmount } = onlyOne(chargedAgain(asked));
  const started = requireValue(
    asked.subscription_data,
    "A subscription checkout sent no subscription data",
  );
  return {
    id: "sub_story",
    items: subscriptionItems(interval, unitAmount, quantity),
    metadata: { ...started.metadata },
  };
};

/** The customer pays on Stripe. Stripe answers that the one-time lines were
 * paid and that the recurring line started a subscription. */
const paysForSubscription = async (
  world: TicketsWorld,
  asked: StripeCheckoutSessionCreateParams,
): Promise<void> => {
  const started = {
    session: {
      amount_total: chargedNow(asked),
      id: SESSION_ID,
      metadata: { ...asked.metadata },
    },
    subscription: subscriptionStartedBy(asked),
  };
  await withSubscriptionStarted(started, async () => {
    const browser = await openAsNewcomer(
      `/payment/success?session_id=${SESSION_ID}`,
    );
    rememberBrowser(world, CUSTOMER, browser);
    world.attendeeName = SUBSCRIBER;
    assertStringIncludes(browser.pageText, THANK_YOU);
  });
};

/** The plan each booking on a listing keeps, read from its booking row. */
export const plansOnBookings = (world: TicketsWorld, name: string) =>
  queryAll<{
    recurring_interval: string;
    recurring_price: number;
    recurring_tax: number;
    subscription_id: string;
  }>(
    sql`SELECT booking.recurring_price, booking.recurring_tax,
            booking.recurring_interval, booking.subscription_id
       FROM listing_attendees AS booking
      WHERE booking.listing_id = ${listingNamed(world, name).id}`,
  );

/** Stripe reports `status` for the story's subscription, and one paid
 * renewal of `paid` on `day`. The stubs stay until the story ends. */
export const stripeRenews = (
  world: TicketsWorld,
  status: StripeSubscription["status"],
  paid: number,
  day: string,
): void => {
  const invoice = stripePaidInvoice({
    amount_paid: paid,
    currency: settings.currency.toLowerCase(),
    id: "in_story",
    status_transitions: { paid_at: Date.parse(day) / 1000 },
  });
  const stubs = stubStripeRenewals(status, [invoice]);
  world.cleanup.add(() => {
    for (const each of Object.values(stubs)) each.restore();
  });
};

/** The one booking on a listing, as the customer's id. */
export const subscriberOn = async (
  world: TicketsWorld,
  name: string,
): Promise<number> =>
  onlyOne(
    await queryAll<{ attendee_id: number }>(
      sql`SELECT booking.attendee_id FROM listing_attendees AS booking WHERE booking.listing_id = ${listingNamed(world, name).id}`,
    ),
  ).attendee_id;

/** Stripe ends the story's subscription when the site asks it to, and holds
 * no renewals. The stubs stay until the story ends. */
export const stripeCancelsWhenAsked = (world: TicketsWorld): void => {
  const stubs = [
    stub(stripeApi, "cancelSubscription", (id: string) =>
      Promise.resolve({
        resource: stripeSubscription({ id, status: "canceled" }),
        status: "found" as const,
      }),
    ),
    stub(stripeApi, "readPaidInvoices", () =>
      Promise.resolve({ resource: [], status: "found" as const }),
    ),
  ];
  world.cleanup.add(() => {
    for (const each of stubs) each.restore();
  });
};
