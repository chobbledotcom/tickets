import { Given, Then, When } from "@cucumber/cucumber";
import { requirePageText } from "#e2e/browser.ts";
import { catalogWords } from "#e2e/catalog-words.ts";
import { config } from "#e2e/config.ts";
import {
  payHosted,
  payStripeWithHeldReturn,
} from "#e2e/cucumber/steps/booking.ts";
import {
  attendeeTabOf,
  bookAsVisitor,
  hostedPaymentWhen,
  ownerOf,
  requireAllTexts,
  requireNoExactLink,
  requireZeroReturned,
} from "#e2e/cucumber/steps/pages.ts";
import {
  enableFeatureForOwner,
  publishListing,
} from "#e2e/cucumber/steps/setup.ts";
import { type LiveWorld, worldStep } from "#e2e/cucumber/support/world.ts";
import {
  requireNoRecognisedIncome,
  submitBooking,
  waitForHostedCheckout,
} from "#e2e/flow.ts";
import { step } from "#e2e/log.ts";
import { bookComplexOrder, verifyComplexOrder } from "#e2e/order-flow.ts";
import { observeStripeSubscription } from "#e2e/providers/stripe.ts";
import { ErrorCode, errorCodeLabel } from "#shared/logger/index.ts";

/** Monthly recurring charge (minor units) used by live subscription scenarios. */
const SUBSCRIPTION_RECURRING_MINOR = 250;

/** The detail the app writes when the pool of assignable sites runs dry,
 * shared with the reporting line in src/shared/site-assignment-failure.ts. */
const EMPTY_POOL_DETAIL = "the pool of assignable sites is empty";

hostedPaymentWhen(
  "a separate visitor pays for three units through Stripe Checkout",
  async (world) => {
    // The plan's months pricing is asserted while the visitor still has the
    // page: the checkout selector names months, and each count states what
    // it buys — three units of this three-month plan read "9 months". The
    // words come from the catalog, so a rename travels with the app.
    const buyer = world.resources.visitor;
    await buyer.goto(world.bookingPath);
    const body = await buyer.bodyText();
    const numberOfMonths = await catalogWords(
      "tickets",
      "public.ticket.number_of_months",
    );
    const threeUnitsBuy = await catalogWords(
      "tickets",
      "public.ticket.month_option",
      {
        count: 9,
      },
    );
    await requireAllTexts(
      buyer,
      body,
      [numberOfMonths, threeUnitsBuy],
      "plan-page-not-priced-in-months",
      "the plan's booking page months pricing",
    );
    world.recordPhase("plan-prices-in-months");
    await submitBooking(buyer, world.bookingPath, world.scenario.booker, "3");
    await waitForHostedCheckout(buyer);
    await payStripeWithHeldReturn(world);
  },
);

Given(
  "the owner has registered an assignable built site",
  worldStep(async (world) => {
    await world.prepareOwner();
    const owner = world.resources.owner;
    const site = {
      name: `E2E Pooled ${world.scenario.runId}`,
      url: `https://pooled-${world.scenario.runId}.example.test`,
    };
    /* jscpd:ignore-start -- sequential form fills matching unrelated flow helper */
    step(`Registering an assignable built site (${site.url})`);
    await owner.goto("/admin/built-sites/new");
    await owner.fillField("name", site.name);
    await owner.fillField("siteUrl", site.url);
    // The purchase's renewal pushes are Bunny API calls, and this case's app
    // server answers those from canned bodies, so any hosting id reaches a
    // canned answer.
    await owner.fillField("hostingId", "42");
    await owner.check("assignable");
    /* jscpd:ignore-end */
    await owner.clickButton(
      await catalogWords("built-sites", "built_sites.add.submit"),
    );
    world.record({ registeredSite: site });
    world.recordPhase("pooled-site-registered");
  }),
);

/** The owner's admin log page, opened fresh, as text. */
const ownerLogBody = async (world: LiveWorld): Promise<string> => {
  const owner = world.resources.owner;
  await owner.goto("/admin/log");
  return await owner.bodyText();
};

/** Ask the owner's log for one piece of text, recording evidence and naming
 * the failure when it must be there or must be absent. */
const expectOnOwnerLog =
  (wanted: "recorded" | "absent") =>
  async (
    world: LiveWorld,
    text: string,
    dumpLabel: string,
    complaint: string,
  ): Promise<void> => {
    const body = await ownerLogBody(world);
    const present = body.includes(text);
    if ((wanted === "recorded") === present) return;
    await world.resources.owner.dumpPage(dumpLabel);
    throw new Error(`${complaint}; got:\n${body.slice(0, 600)}`);
  };

const expectIncidentRecorded = expectOnOwnerLog("recorded");
const expectIncidentAbsent = expectOnOwnerLog("absent");

Then(
  "the owner's log records the empty site pool",
  async function (this: LiveWorld): Promise<void> {
    // The sandbox stocks no assignable site, so the purchase can hand the
    // buyer nothing. The booking and its money stand, so the empty pool must
    // reach the operator as an incident that names it.
    await expectIncidentRecorded(
      this,
      EMPTY_POOL_DETAIL,
      "empty-pool-missing-from-log",
      "the owner's log must record the empty site pool — the buyer paid and " +
        "the booking stands, so without this entry nothing tells the operator " +
        "to stock sites and repair the buyer's booking by hand",
    );
  },
);

Then(
  "the owner's built-sites page shows the pooled site assigned with its credit",
  async function (this: LiveWorld): Promise<void> {
    // Three units of the three-month plan credit the site nine months, shown
    // as the read-only deadline. The renderer and the date arithmetic are
    // the app's own, so the same helpers state what the page must display;
    // the deadline was set when the webhook ran, so a day's rounding drift is
    // allowed on either side.
    const { addMonthsIso } = await import("#shared/dates/index.ts");
    const { formatDeadlineLabel } = await import(
      "#features/built-sites/renewal-helpers.ts"
    );
    const { DAY_MS } = await import("#shared/time-constants.ts");
    const deadline = Date.parse(addMonthsIso(new Date().toISOString(), 9));
    const creditLabels = [DAY_MS, 0, -DAY_MS].map((shift) =>
      formatDeadlineLabel(new Date(deadline + shift).toISOString()),
    );
    const owner = this.resources.owner;
    await owner.goto("/admin/built-sites");
    const body = await owner.bodyText();
    // The label names the assigned attendee by id, so assert only the words
    // before the id: they travel with a rename, the id does not matter.
    const assignedPrefix = (
      await catalogWords("built-sites", "built_sites.status_assigned", {
        id: 0,
      })
    ).split("#")[0]!;
    const shows =
      body.includes(this.pooledSite.name) &&
      body.includes(assignedPrefix) &&
      creditLabels.some((label) => body.includes(label));
    if (!shows) {
      await owner.dumpPage("pooled-site-missing-from-built-sites");
      throw new Error(
        "the built-sites page must show the pooled site assigned with its " +
          `credit (expected "${this.pooledSite.name}", "${assignedPrefix}", ` +
          `and one of ${JSON.stringify(creditLabels)}); got:\n${body.slice(
            0,
            600,
          )}`,
      );
    }
    this.recordPhase("pooled-site-assigned");
  },
);

Then(
  "the owner's log records no lost site assignment",
  async function (this: LiveWorld): Promise<void> {
    // With the pooled site handed out and its renewal pushes answered from
    // canned bodies, the assignment must complete without an incident. An
    // assignment that failed would land on the log as this step forbids.
    await expectIncidentAbsent(
      this,
      errorCodeLabel[ErrorCode.SITE_ASSIGNMENT],
      "pooled-plan-incident-on-log",
      "the pooled plan purchase must lose no site assignment, but the " +
        "owner's log carries the incident",
    );
  },
);

/** Enable Subscriptions and publish a monthly subscription listing. */
const publishSubscriptionListing = async (world: LiveWorld): Promise<void> => {
  await enableFeatureForOwner(world, "subscriptions");
  await publishListing(world, "subscription-listing-published", {
    name: world.scenario.listingName,
    priceMinor: config.unitPrice,
    recurring: { interval: "month", priceMinor: SUBSCRIPTION_RECURRING_MINOR },
  });
  world.record({ recurringPriceMinor: SUBSCRIPTION_RECURRING_MINOR });
};

Given(
  "the owner has published a monthly subscription listing",
  worldStep(publishSubscriptionListing),
);

Given(
  "a separate visitor has begun paying for a monthly subscription listing",
  worldStep(async (world) => {
    await publishSubscriptionListing(world);
    await bookAsVisitor(world);
    await waitForHostedCheckout(world.resources.visitor);
    world.recordPhase("visitor-mid-subscription-checkout");
  }),
);

hostedPaymentWhen(
  "a separate visitor buys two units of the subscription through Stripe Checkout",
  async (world) => {
    world.record({ bookingPriceMinor: config.unitPrice * 2 });
    const buyer = world.resources.visitor;
    await submitBooking(buyer, world.bookingPath, world.scenario.booker, "2");
    await waitForHostedCheckout(buyer);
    await payStripeWithHeldReturn(world);
  },
);

const SUBSCRIPTION_STATUS_KEY = {
  canceled: "subscriptions.status.canceled",
  trialing: "subscriptions.status.trialing",
} as const;

type SubscriptionStatusKey = keyof typeof SUBSCRIPTION_STATUS_KEY;

type SubscriptionsView = {
  body: string;
  cancelBtn: string;
  statusLabel: string;
  subId: string;
};

/** Open `/admin/subscriptions` and read its body alongside the cancel button
 * and optional status label copy. */
const openSubscriptionsView = async (
  world: LiveWorld,
  statusKey?: SubscriptionStatusKey,
): Promise<SubscriptionsView> => {
  const owner = ownerOf(world);
  await owner.goto("/admin/subscriptions");
  return {
    body: await owner.bodyText(),
    cancelBtn: await catalogWords(
      "subscriptions",
      "subscriptions.cancel.button",
    ),
    statusLabel:
      statusKey === undefined
        ? ""
        : await catalogWords(
            "subscriptions",
            SUBSCRIPTION_STATUS_KEY[statusKey],
          ),
    subId: world.stripeSubscriptionId,
  };
};

/** Register a `Then` step that opens `/admin/subscriptions` and checks it. */
const subscriptionsViewThen = (
  text: string,
  statusKey: SubscriptionStatusKey,
  verify: (world: LiveWorld, view: SubscriptionsView) => Promise<void>,
): void => {
  Then(
    text,
    worldStep(async (world) => {
      await verify(world, await openSubscriptionsView(world, statusKey));
    }),
  );
};

/** Read this scenario's subscription directly from Stripe. */
const observeScenarioSubscription = (world: LiveWorld) =>
  observeStripeSubscription(
    world.paidProvider.secrets.secretKey,
    world.stripeSubscriptionId,
  );

subscriptionsViewThen(
  "the Subscriptions page shows the active trial subscription for two units",
  "trialing",
  async (world, { body, cancelBtn, statusLabel, subId }) => {
    const totalMinor = SUBSCRIPTION_RECURRING_MINOR * 2;
    const charge = await catalogWords(
      "subscriptions",
      "subscriptions.every.month",
      {
        amount:
          totalMinor % 100 === 0
            ? `$${totalMinor / 100}`
            : `$${(totalMinor / 100).toFixed(2)}`,
      },
    );
    await requireAllTexts(
      ownerOf(world),
      body,
      [world.scenario.booker.name, subId, statusLabel, charge, cancelBtn],
      "subscriptions-page-missing-trial",
      "Subscriptions page trial details",
    );
    world.recordPhase("subscriptions-page-trial-verified");
  },
);

Then(
  "Stripe shows the subscription trialing for two units",
  worldStep(async (world) => {
    const sub = await observeScenarioSubscription(world);
    const nowS = Math.floor(Date.now() / 1000);
    const expectedAmount = SUBSCRIPTION_RECURRING_MINOR * 2;
    if (
      sub.status !== "trialing" ||
      sub.interval !== "month" ||
      sub.recurringUnitAmount !== expectedAmount ||
      sub.trialEnd === null ||
      sub.trialEnd <= nowS
    ) {
      throw new Error(
        `expected trialing monthly subscription for ${expectedAmount} minor units with future trial_end, got ${JSON.stringify(sub)}`,
      );
    }
    world.recordPhase("stripe-subscription-trial-verified");
  }),
);

/* jscpd:ignore-start -- Cucumber step shell matching unrelated step in setup.ts */
Then(
  "deleting the subscriber is blocked while the subscription is live",
  worldStep(async (world) => {
    await attendeeTabOf(world, "actions");
    await requireNoExactLink(
      ownerOf(world),
      await catalogWords("common", "common.delete"),
      "Delete link while subscription is live",
    );
    world.recordPhase("live-subscription-delete-blocked");
  }),
);
/* jscpd:ignore-end */

When(
  "the owner cancels the subscription on the Subscriptions page",
  worldStep(async (world) => {
    const { cancelBtn } = await openSubscriptionsView(world);
    const owner = ownerOf(world);
    await owner.clickButton(cancelBtn);
    await requirePageText(
      owner,
      await catalogWords("subscriptions", "subscriptions.success.cancelled"),
      "subscription-cancel-missing-flash",
      "Expected subscription cancellation confirmation flash; got:",
    );
    world.recordPhase("owner-cancelled-subscription");
  }),
);

subscriptionsViewThen(
  "the Subscriptions page shows the subscription cancelled",
  "canceled",
  async (world, { body, cancelBtn, statusLabel, subId }) => {
    await requireAllTexts(
      ownerOf(world),
      body,
      [subId, statusLabel],
      "subscriptions-page-not-cancelled",
      "Subscriptions page cancelled status",
    );
    if (body.includes(cancelBtn)) {
      await ownerOf(world).dumpPage("subscriptions-page-cancel-still-visible");
      throw new Error(
        `Cancel button "${cancelBtn}" must not appear once subscription is cancelled`,
      );
    }
    world.recordPhase("subscriptions-page-cancelled-verified");
  },
);

/** Require Stripe's own API to report the scenario's subscription as canceled. */
const requireStripeSubscriptionCancelled = async (
  world: LiveWorld,
): Promise<void> => {
  const sub = await observeScenarioSubscription(world);
  if (sub.status !== "canceled") {
    throw new Error(
      `expected Stripe subscription ${sub.id} to be canceled, got ${JSON.stringify(sub)}`,
    );
  }
};

Then(
  "Stripe shows the subscription cancelled",
  worldStep(requireStripeSubscriptionCancelled),
);

Then(
  "Stripe shows the subscription cancelled with no refund",
  worldStep(async (world) => {
    await requireStripeSubscriptionCancelled(world);
    await requireZeroReturned(world, "Stripe subscription cancellation");
    world.recordPhase("stripe-subscription-cancelled-no-refund");
  }),
);

When(
  "a separate visitor submits them together using {word}",
  // The hosted-payment allowance: this step also settles the provider's
  // checkout page, which alone can take minutes over a fresh tunnel.
  { timeout: config.hostedPaymentStepTimeoutMs },
  async function (this: LiveWorld, provider: string): Promise<void> {
    const paid = provider.toLowerCase() !== "free";
    if (paid && this.target !== provider.toLowerCase()) {
      throw new Error(
        `this scenario pays with ${provider} but the harness is running the ${this.target} target`,
      );
    }
    await bookComplexOrder(this.resources.visitor, this.orderIdentity, {
      paid,
      ...(paid ? { payHostedCheckout: () => payHosted(this) } : {}),
    });
    this.recordPhase("complex-order-booked");
  },
);

Then(
  "every requested booking path appears once",
  async function (this: LiveWorld): Promise<void> {
    await verifyComplexOrder(
      this.resources.owner,
      this.orderIdentity,
      this.builtOrderCatalog,
      { expectIncome: false },
    );
  },
);

Then(
  "each listing shows its exact expected income",
  async function (this: LiveWorld): Promise<void> {
    const owner = ownerOf(this);
    if (this.target === "free") {
      // A free order's exact expected income is zero — checked on every
      // listing, not skipped.
      for (const listingId of [
        this.builtOrderCatalog.memberAId,
        this.builtOrderCatalog.memberBId,
        this.builtOrderCatalog.plainId,
      ]) {
        await owner.goto(`/admin/listing/${listingId}`);
        await requireNoRecognisedIncome(owner);
      }
      return;
    }
    await verifyComplexOrder(
      owner,
      this.orderIdentity,
      this.builtOrderCatalog,
      { expectIncome: true },
    );
  },
);
